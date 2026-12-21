// Pure checks: what may NEVER happen, no matter who asks (agent, policy or human).
// Callers pass the CURRENT order row, read under a row lock.
import { GuardrailError, type Check, type GuardrailCode, type OrderFacts, type Proposal } from "./types";

export function checkGuardrails(
  p: Proposal,
  ticketCustomerId: number,
  order: OrderFacts | null,
): Check[] {
  const rule = (id: string, label: string, pass: boolean, code: GuardrailCode): Check => ({
    kind: "guardrail", id, label, pass, ...(pass ? {} : { code }),
  });

  // GUARDRAIL G1: order exists AND belongs to the ticket's customer. Same error for both,
  // so the agent cannot probe which order numbers exist.
  if (!order || order.customerId !== ticketCustomerId)
    return [rule("G1", "Order exists and belongs to this customer", false, "ORDER_NOT_FOUND")];

  const checks = [rule("G1", "Order exists and belongs to this customer", true, "ORDER_NOT_FOUND")];

  // GUARDRAIL G3: never refund twice (also blocks cancelling/replacing a refunded order).
  checks.push(rule("G3", "Order has not been refunded", order.refundedCents === 0, "ALREADY_REFUNDED"));

  // GUARDRAIL G4: cancel only before shipping.
  if (p.type === "cancel")
    checks.push(rule("G4", "Order has not shipped (pending or processing)",
      order.status === "pending" || order.status === "processing", "ORDER_NOT_CANCELLABLE"));

  // GUARDRAIL G2: 0 < refund <= amount paid.
  if (p.type === "refund") {
    const amt = p.amountCents;
    const valid = Number.isSafeInteger(amt) && amt! > 0;
    checks.push(rule("G2", "Refund amount is positive and at most the amount paid",
      valid && amt! <= order.amountPaidCents, valid ? "AMOUNT_EXCEEDS_PAYMENT" : "INVALID_AMOUNT"));
  }
  // GUARDRAIL G2: a cancellation refunds exactly what was paid, i.e. what the reviewer saw.
  if (p.type === "cancel")
    checks.push(rule("G2", "Cancellation refunds exactly the amount paid",
      p.amountCents === order.amountPaidCents, "INVALID_AMOUNT"));

  return checks;
}

const MESSAGES: Record<GuardrailCode, string> = {
  ORDER_NOT_FOUND: "No such order for this customer.",
  INVALID_AMOUNT: "The refund amount is not valid for this order.",
  AMOUNT_EXCEEDS_PAYMENT: "The refund is more than the customer paid.",
  ALREADY_REFUNDED: "This order has already been refunded.",
  ORDER_NOT_CANCELLABLE: "Only pending or processing orders can be cancelled.",
  ACTION_ALREADY_DECIDED: "This action has already been decided.",
};

export const guardrailError = (code: GuardrailCode) => new GuardrailError(code, MESSAGES[code]);

export function assertGuardrails(checks: Check[]) {
  const failed = checks.find((c) => !c.pass);
  if (failed) throw guardrailError(failed.code!);
}
