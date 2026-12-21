export type ActionType = "refund" | "cancel" | "replacement";
export type OrderStatus = "pending" | "processing" | "shipped" | "delivered" | "cancelled";

/** Order facts as read under the row lock. refundedCents = 0 means no refund exists. */
export type OrderFacts = {
  id: number;
  customerId: number;
  status: OrderStatus;
  amountPaidCents: number;
  refundedCents: number;
  /** A reviewer rejected something on this order, approved a replacement for it, or has a proposal for it in review. */
  humanInvolved: boolean;
};
export type OrderSnapshot = Pick<OrderFacts, "status" | "amountPaidCents" | "refundedCents">;

/** What the LLM asked for. amountCents is null for replacements; full paid amount for cancels. */
export type Proposal = { type: ActionType; orderId: number; amountCents: number | null };

export type GuardrailCode =
  | "ORDER_NOT_FOUND"
  | "INVALID_AMOUNT"
  | "AMOUNT_EXCEEDS_PAYMENT"
  | "ALREADY_REFUNDED"
  | "ORDER_NOT_CANCELLABLE"
  | "ACTION_ALREADY_DECIDED";

export type Check = {
  kind: "guardrail" | "policy";
  id: string;
  label: string;
  pass: boolean;
  code?: GuardrailCode;
};

export class GuardrailError extends Error {
  constructor(public code: GuardrailCode, message: string) {
    super(message);
  }
}
