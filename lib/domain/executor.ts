// BOUNDARY B2: the ONLY module that writes refunds or changes orders.
// The auto path and human approval both go through decideAndExecute().
import type { PoolClient } from "pg";
import { audit, withTx } from "@/lib/db";
import { assertGuardrails, checkGuardrails, guardrailError } from "./guardrails";
import { decide, limitsFromEnv } from "./policy";
import { GuardrailError, type ActionType, type GuardrailCode, type OrderFacts, type OrderStatus } from "./types";

type ActionRow = {
  id: number; ticket_id: number; type: ActionType; order_id: number;
  amount_cents: number | null; status: string; decided_by: string | null; decided_at: Date | null;
};

export type Actor = { kind: "auto" } | { kind: "human"; name: string };
export type Outcome =
  | { result: "executed" }
  | { result: "not_found" }
  | { result: "already_decided"; decidedBy: string | null; decidedAt: Date | null; status: string }
  | { result: "guardrail_failed"; code: GuardrailCode; message: string };

const actorName = (a: Actor) => (a.kind === "auto" ? "policy:auto" : a.name);

/** Lock the order row, then read its refund and review history. Must run inside a transaction. */
export async function lockOrder(c: PoolClient, orderId: number): Promise<OrderFacts | null> {
  // CONCURRENCY C1: every writer for this order queues here until the holder commits.
  const { rows } = await c.query<{ id: number; customer_id: number; status: OrderStatus; amount_paid_cents: number }>(
    `SELECT id, customer_id, status, amount_paid_cents FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
  if (!rows[0]) return null;
  // CONCURRENCY C1: deliberately a SEPARATE statement. Under READ COMMITTED it gets a fresh snapshot
  // after the lock is granted, so it sees a refund committed by the transaction we waited for.
  const refund = await c.query<{ cents: number }>(
    `SELECT coalesce(sum(amount_cents), 0)::int AS cents FROM refunds WHERE order_id = $1`, [orderId]);
  const history = await c.query<{ involved: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM actions a JOIN tickets t ON t.id = a.ticket_id
        WHERE a.order_id = $1 AND (a.status = 'rejected'
           OR (a.status = 'executed' AND a.type = 'replacement')
           OR (a.status = 'pending_approval' AND t.status = 'awaiting_review'))) AS involved`, [orderId]);
  const o = rows[0];
  return {
    id: o.id, customerId: o.customer_id, status: o.status,
    amountPaidCents: o.amount_paid_cents, refundedCents: refund.rows[0].cents, humanInvolved: history.rows[0].involved,
  };
}

/** CONCURRENCY C2 / GUARDRAIL G5: atomically claim an undecided action. Null means someone else won. */
async function claim(c: PoolClient, actionId: number, by: string): Promise<ActionRow | null> {
  const { rows } = await c.query<ActionRow>(
    `UPDATE actions SET decided_by = $2, decided_at = now(), version = version + 1
      WHERE id = $1 AND status = 'pending_approval' AND decided_at IS NULL
      RETURNING *`, // CONCURRENCY C2: conditional update, so exactly one caller gets a row
    [actionId, by]);
  return rows[0] ?? null;
}

async function alreadyDecided(c: PoolClient, actionId: number): Promise<Outcome> {
  const { rows } = await c.query<ActionRow>(`SELECT * FROM actions WHERE id = $1`, [actionId]);
  if (!rows[0]) return { result: "not_found" };
  return {
    result: "already_decided",
    decidedBy: rows[0].decided_by, decidedAt: rows[0].decided_at, status: rows[0].status,
  };
}

/** Runs in the caller's transaction, after the claim. Throws GuardrailError if anything is off. */
async function executeAction(c: PoolClient, action: ActionRow, actor: Actor) {
  const order = await lockOrder(c, action.order_id); // CONCURRENCY C1
  const { rows: [ticket] } = await c.query<{ customer_id: number }>(
    `SELECT customer_id FROM tickets WHERE id = $1`, [action.ticket_id]);
  const proposal = { type: action.type, orderId: action.order_id, amountCents: action.amount_cents };

  // GUARDRAIL G1 G2 G3 G4: the execution-time check on the locked row. This is the one that counts.
  assertGuardrails(checkGuardrails(proposal, ticket.customer_id, order));
  // BOUNDARY B1: the auto path must still satisfy policy on the locked row, not just at proposal time.
  if (actor.kind === "auto" && !decide(proposal, order!, limitsFromEnv()).auto)
    throw new Error("Order changed: no longer eligible for auto-execution");

  const by = actorName(actor);
  if (action.type !== "replacement" && action.amount_cents! > 0) {
    try {
      await c.query(
        `INSERT INTO refunds (order_id, amount_cents, action_id, executed_by) VALUES ($1,$2,$3,$4)`,
        [action.order_id, action.amount_cents, action.id, by]);
    } catch (e) {
      // CONCURRENCY C1: UNIQUE(order_id) backstop, in case a writer ever skips the lock.
      if ((e as { code?: string }).code === "23505") throw guardrailError("ALREADY_REFUNDED");
      throw e;
    }
    await audit(c, "order", action.order_id, "refunded", by,
      { actionId: action.id, amountCents: action.amount_cents });
  }
  if (action.type === "cancel") {
    await c.query(`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1`, [action.order_id]);
    await audit(c, "order", action.order_id, "cancelled", by, { actionId: action.id });
  }

  await c.query(`UPDATE actions SET status = 'executed' WHERE id = $1`, [action.id]);
  await c.query(`UPDATE tickets SET status = $2, decision = $3, updated_at = now() WHERE id = $1`,
    actor.kind === "auto"
      ? [action.ticket_id, "auto_resolved", "auto_executed"]
      : [action.ticket_id, "approved", "escalated"]);
  await audit(c, "action", action.id, "executed", by);
}

/** Claim + execute in ONE transaction: a crash at any point leaves the action undecided and no money moved. */
export function decideAndExecute(actionId: number, actor: Actor): Promise<Outcome> {
  return withTx(async (c) => {
    const action = await claim(c, actionId, actorName(actor)); // CONCURRENCY C2
    if (!action) return alreadyDecided(c, actionId);

    await c.query("SAVEPOINT exec");
    try {
      await executeAction(c, action, actor);
      return { result: "executed" };
    } catch (e) {
      if (!(e instanceof GuardrailError)) throw e; // unexpected: roll everything back, including the claim
      // Undo any partial writes but keep the claim, and record why it failed.
      await c.query("ROLLBACK TO SAVEPOINT exec");
      await c.query(`UPDATE actions SET status = 'failed', failure_code = $2 WHERE id = $1`, [actionId, e.code]);
      await c.query(
        `UPDATE tickets SET status = $2, decision = 'escalated', escalation_reason = $3, updated_at = now() WHERE id = $1`,
        [action.ticket_id, actor.kind === "auto" ? "awaiting_review" : "failed", `Guardrail refused execution: ${e.code}`]);
      await audit(c, "action", actionId, "execution_refused", actorName(actor), { code: e.code });
      return { result: "guardrail_failed", code: e.code, message: e.message };
    }
  });
}

export function rejectAction(actionId: number, reviewer: string, reason: string): Promise<Outcome | { result: "rejected" }> {
  return withTx(async (c) => {
    const action = await claim(c, actionId, reviewer); // CONCURRENCY C2: same claim as approve
    if (!action) return alreadyDecided(c, actionId);
    await c.query(`UPDATE actions SET status = 'rejected', note = $2 WHERE id = $1`, [actionId, reason]);
    await c.query(`UPDATE tickets SET status = 'rejected', decision = 'escalated', updated_at = now() WHERE id = $1`,
      [action.ticket_id]);
    await audit(c, "action", actionId, "rejected", reviewer, { reason });
    return { result: "rejected" };
  });
}
