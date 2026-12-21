// Turns an agent proposal into an `actions` row. Writes NO refunds and changes NO orders (see executor.ts).
import { audit, withTx } from "@/lib/db";
import { decideAndExecute, lockOrder } from "./executor";
import { assertGuardrails, checkGuardrails } from "./guardrails";
import { decide, limitsFromEnv } from "./policy";
import type { Check, GuardrailCode, Proposal } from "./types";

export type ProposalInput = {
  ticketId: number;
  customerId: number; // BOUNDARY B3: from the ticket, never from the model
  type: Proposal["type"];
  orderId: number;
  amountCents?: number; // refunds only
  rationale: string;
  /** Code of an earlier guardrail rejection in this agent run, if any. */
  priorRejection: string | null;
};

/** Throws GuardrailError if the proposal breaks a guardrail; the agent sees the code. */
export async function submitProposal(p: ProposalInput) {
  const created = await withTx(async (c) => {
    // The agent may only act on a ticket it still owns (a human may have closed a stuck one).
    const owned = await c.query(`SELECT 1 FROM tickets WHERE id = $1 AND status = 'processing' FOR UPDATE`, [p.ticketId]);
    if (!owned.rowCount) throw new Error("Ticket is no longer being processed by the agent");

    const order = await lockOrder(c, p.orderId);
    const proposal: Proposal = {
      type: p.type,
      orderId: p.orderId,
      amountCents:
        p.type === "refund" ? (p.amountCents ?? null)
        : p.type === "cancel" ? (order?.amountPaidCents ?? null) // server-derived, never the model's number
        : null,
    };

    const checks: Check[] = checkGuardrails(proposal, p.customerId, order);
    assertGuardrails(checks); // GUARDRAIL G1 G2 G3 G4 at proposal time (early feedback for the agent)

    const policy = decide(proposal, order!, limitsFromEnv()); // BOUNDARY B1
    checks.push(...policy.checks);
    let { auto, reason } = policy;
    if (p.priorRejection) {
      // BOUNDARY B1: a run that hit any guardrail never auto-executes.
      auto = false;
      reason = [`Guardrail ${p.priorRejection} was hit earlier in this run`, reason].filter(Boolean).join(". ");
      checks.push({ kind: "policy", id: "clean_run", label: "No guardrail was hit during the agent run", pass: false });
    }

    const { status, amountPaidCents, refundedCents } = order!;
    const { rows: [action] } = await c.query<{ id: number }>(
      `INSERT INTO actions (ticket_id, type, order_id, amount_cents, rationale, checks, order_snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [p.ticketId, proposal.type, proposal.orderId, proposal.amountCents, p.rationale,
        JSON.stringify(checks), JSON.stringify({ status, amountPaidCents, refundedCents })]);
    await audit(c, "action", action.id, "proposed", "agent", { type: proposal.type, amountCents: proposal.amountCents });
    if (!auto) await escalate(c, p.ticketId, reason!);
    return { actionId: action.id, auto, reason, checks };
  });

  const escalated = { ...created, outcome: "escalated" as const, refused: undefined as GuardrailCode | undefined };
  if (!created.auto) return escalated;

  // If this throws or the process dies, the action stays pending_approval and a human picks it up.
  const run = await decideAndExecute(created.actionId, { kind: "auto" }); // BOUNDARY B2
  if (run.result === "guardrail_failed") return { ...escalated, refused: run.code };
  return run.result === "executed" ? { ...escalated, outcome: "auto_executed" as const } : escalated;
}

/** Send a ticket to a human. Only touches tickets the agent still owns. */
export async function escalate(c: Parameters<typeof audit>[0], ticketId: number, reason: string) {
  const { rowCount } = await c.query(
    `UPDATE tickets SET status = 'awaiting_review', decision = 'escalated', escalation_reason = $2, updated_at = now()
      WHERE id = $1 AND status = 'processing'`, [ticketId, reason]);
  if (rowCount) await audit(c, "ticket", ticketId, "escalated", "system", { reason });
}
