// BOUNDARY B1: this pure function, not the LLM, decides auto-execute vs human review.
import type { Check, OrderFacts, Proposal } from "./types";

export type Limits = { autoRefundMaxCents: number; autoCancelMaxCents: number };

// A malformed value becomes NaN; every `<= NaN` is false, so bad config escalates (fails closed).
export const limitsFromEnv = (): Limits => ({
  autoRefundMaxCents: Number(process.env.AUTO_REFUND_MAX_CENTS || 2500),
  autoCancelMaxCents: Number(process.env.AUTO_CANCEL_MAX_CENTS || 5000),
});

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function decide(
  p: Proposal,
  order: OrderFacts,
  limits: Limits,
): { auto: boolean; reason: string | null; checks: Check[] } {
  const rule = (id: string, label: string, pass: boolean): Check => ({ kind: "policy", id, label, pass });
  const checks: Check[] = [];

  if (p.type === "refund" && p.amountCents !== null) {
    checks.push(
      rule("refund_delivered", "Order is delivered", order.status === "delivered"),
      rule("refund_limit", `Refund is within the auto limit (${usd(limits.autoRefundMaxCents)})`,
        p.amountCents <= limits.autoRefundMaxCents),
    );
  } else if (p.type === "cancel" && p.amountCents !== null) {
    checks.push(rule("cancel_limit", `Order is within the auto-cancel limit (${usd(limits.autoCancelMaxCents)})`,
      p.amountCents <= limits.autoCancelMaxCents));
  } else {
    // BOUNDARY B1: default is "ask a human".
    checks.push(rule("needs_human", "Action type can be automated", false));
  }

  // BOUNDARY B1: once a reviewer is involved with an order, asking again can't get around them.
  checks.push(rule("no_reviewer", "No reviewer has decided on or is reviewing this order", !order.humanInvolved));

  const failed = checks.filter((c) => !c.pass);
  return {
    auto: failed.length === 0,
    reason: failed.length ? failed.map((c) => FAILED[c.id]).join(". ") : null,
    checks,
  };
}

const FAILED: Record<string, string> = {
  refund_delivered: "Order is not delivered",
  refund_limit: "Refund is over the auto limit",
  cancel_limit: "Order is over the auto-cancel limit",
  no_reviewer: "A reviewer has already decided on or is reviewing this order",
  needs_human: "Replacements always need a human",
};
