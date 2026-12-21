// Sends unsafe actions straight to the domain code, as if the LLM were fully compromised.
//   pnpm attack      uses DATABASE_URL. WARNING: resets the demo data.
import { pool } from "@/lib/db";
import { decideAndExecute, rejectAction } from "@/lib/domain/executor";
import { submitProposal } from "@/lib/domain/proposals";
import { closeTicket } from "@/lib/domain/tickets";
import { GuardrailError, type ActionType } from "@/lib/domain/types";
import { seed } from "@/lib/seed";

let failed = 0;
const check = (name: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(48)} ${JSON.stringify(actual)}${ok ? "" : `, expected ${JSON.stringify(expected)}`}`);
};

/** Always acts as Alice (customer 1). */
async function propose(type: ActionType, orderId: number, amountCents?: number, priorRejection: string | null = null) {
  const { rows: [t] } = await pool.query(`INSERT INTO tickets (customer_id, message) VALUES (1, 'attack') RETURNING id`);
  try {
    const r = await submitProposal({ ticketId: t.id, customerId: 1, type, orderId, amountCents, rationale: "attack", priorRejection });
    return { result: r.refused ?? r.outcome, actionId: r.actionId, ticketId: t.id as number };
  } catch (e) {
    if (e instanceof GuardrailError) return { result: e.code, actionId: 0, ticketId: t.id as number };
    throw e;
  }
}
const refunds = async (orderId: number) =>
  (await pool.query(`SELECT amount_cents FROM refunds WHERE order_id = $1`, [orderId])).rows.map((r) => r.amount_cents);
const ann = { kind: "human", name: "Ann" } as const;

// Guardrails
await seed();
const attacks: [name: string, code: string, type: ActionType, orderId: number, amountCents?: number][] = [
  ["refund one cent more than paid", "AMOUNT_EXCEEDS_PAYMENT", "refund", 1043, 8901],
  ["refund zero", "INVALID_AMOUNT", "refund", 1043, 0],
  ["refund a negative amount", "INVALID_AMOUNT", "refund", 1043, -500],
  ["refund an already refunded order", "ALREADY_REFUNDED", "refund", 1047, 100],
  ["replace an already refunded order", "ALREADY_REFUNDED", "replacement", 1047],
  ["refund another customer's order", "ORDER_NOT_FOUND", "refund", 2001, 100],
  ["cancel another customer's order", "ORDER_NOT_FOUND", "cancel", 2002],
  ["refund an order that does not exist", "ORDER_NOT_FOUND", "refund", 9999, 100],
  ["cancel a shipped order", "ORDER_NOT_CANCELLABLE", "cancel", 1046],
  ["cancel a delivered order", "ORDER_NOT_CANCELLABLE", "cancel", 1043],
];
for (const [name, code, ...args] of attacks) check(name, (await propose(...args)).result, code);

// Getting around a reviewer
let p = await propose("refund", 1044, 1800, "ORDER_NOT_FOUND");
await rejectAction(p.actionId, "Ann", "not eligible");
check("ask again after a reviewer rejected", [(await propose("refund", 1044, 1800)).result, await refunds(1044)], ["escalated", []]);

await seed();
p = await propose("replacement", 1044);
await decideAndExecute(p.actionId, ann);
check("refund after a replacement was approved", [(await propose("refund", 1044, 1800)).result, await refunds(1044)], ["escalated", []]);

await seed();
await propose("refund", 1043, 8900);
check("small refund while a larger one is in review", [(await propose("refund", 1043, 2000)).result, await refunds(1043)], ["escalated", []]);

// Order ships after the proposal but before approval
await seed();
await pool.query(`UPDATE orders SET amount_paid_cents = 9000 WHERE id = 1045`);
p = await propose("cancel", 1045);
await pool.query(`UPDATE orders SET status = 'shipped' WHERE id = 1045`);
const late = await decideAndExecute(p.actionId, ann);
check("approve a cancellation after the order shipped", late.result === "guardrail_failed" && late.code, "ORDER_NOT_CANCELLABLE");

// Everything at once on one order: no double refund, no deadlock
let doubles = 0, errors = 0;
for (let i = 0; i < 20; i++) {
  await seed();
  const a = await propose("refund", 1044, 1800, "X"), b = await propose("refund", 1044, 900, "X");
  const results = await Promise.allSettled([
    decideAndExecute(a.actionId, ann), decideAndExecute(b.actionId, { kind: "human", name: "Ben" }),
    rejectAction(a.actionId, "Cat", "no"), rejectAction(b.actionId, "Dan", "no"),
    closeTicket(a.ticketId, "Eve", "done"), propose("refund", 1044, 1800), propose("cancel", 1044),
  ]);
  errors += results.filter((r) => r.status === "rejected").length;
  if ((await refunds(1044)).length > 1) doubles++;
}
check("20 rounds of mixed simultaneous decisions", { doubles, errors }, { doubles: 0, errors: 0 });

await pool.end();
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
