import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGuardrails } from "./guardrails";
import { decide } from "./policy";
import type { OrderFacts, Proposal } from "./types";

const order = (o: Partial<OrderFacts> = {}): OrderFacts =>
  ({ id: 1, customerId: 1, status: "delivered", amountPaidCents: 2000, refundedCents: 0, humanInvolved: false, ...o });
const refund = (amountCents: number): Proposal => ({ type: "refund", orderId: 1, amountCents });
const cancel = (amountCents: number): Proposal => ({ type: "cancel", orderId: 1, amountCents });
const code = (p: Proposal, o: OrderFacts | null, customer = 1) => checkGuardrails(p, customer, o).find((c) => !c.pass)?.code;

test("guardrails", () => {
  assert.equal(code(refund(2000), order()), undefined);
  assert.equal(code(refund(2000), null), "ORDER_NOT_FOUND");
  assert.equal(code(refund(2000), order(), 2), "ORDER_NOT_FOUND");
  assert.equal(code(refund(2001), order()), "AMOUNT_EXCEEDS_PAYMENT");
  for (const bad of [0, -1, 1.5, NaN]) assert.equal(code(refund(bad), order()), "INVALID_AMOUNT");
  assert.equal(code(refund(1), order({ refundedCents: 1 })), "ALREADY_REFUNDED");
  assert.equal(code(cancel(2000), order({ status: "processing" })), undefined);
  assert.equal(code(cancel(2000), order({ status: "shipped" })), "ORDER_NOT_CANCELLABLE");
  assert.equal(code(cancel(1000), order({ status: "pending" })), "INVALID_AMOUNT");
});

test("policy", () => {
  const limits = { autoRefundMaxCents: 2500, autoCancelMaxCents: 5000 };
  assert.equal(decide(refund(2500), order(), limits).auto, true);
  assert.equal(decide(refund(2501), order(), limits).auto, false);
  assert.equal(decide(refund(100), order({ status: "shipped" }), limits).auto, false);
  assert.equal(decide(refund(100), order({ humanInvolved: true }), limits).auto, false);
  assert.equal(decide(cancel(5000), order(), limits).auto, true);
  assert.equal(decide(cancel(5001), order(), limits).auto, false);
  assert.equal(decide({ type: "replacement", orderId: 1, amountCents: null }, order(), limits).auto, false);
  assert.equal(decide(refund(1), order(), { ...limits, autoRefundMaxCents: NaN }).auto, false, "bad config fails closed");
});
