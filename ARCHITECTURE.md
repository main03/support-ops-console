# Architecture

```
ticket → agent loop (LLM, untrusted) → submitProposal → policy ─ auto ──→ executor → refunds / orders
                                         guardrails            └ human → review → executor
```

## The agent boundary

| Action | Runs automatically when | Otherwise |
|---|---|---|
| Refund | order delivered, never refunded, amount ≤ paid and ≤ $25 | human approves |
| Cancellation | not shipped, never refunded, paid ≤ $50 | human approves |
| Replacement | never | human approves |
| Reply with no action | no guardrail was hit during the run | human reads it first |

Nothing runs automatically on an order where a reviewer has rejected a proposal, approved a replacement or still has a proposal to decide. Otherwise a customer could get around a "no" by asking again.

Anything a guardrail forbids is refused for everyone, reviewers included. The dollar limits are environment variables. They are low because a wrong refund costs more than an extra review.

The boundary is code, not prompt:

- **B1.** `policy.ts`, a pure function, decides auto or human. The model never sees the limits and cannot influence the decision except through the proposal itself.
- **B2.** `executor.ts` is the only application code that inserts refunds or changes orders. The auto path and human approval call the same function, so they get the same checks. (The seed script also writes both tables, to build demo data.)
- **B3.** The customer comes from the ticket row. No tool accepts a customer ID, so the model cannot ask for another customer's data.

The guardrails run twice. The run at proposal time gives the agent a useful error. The run at execution time, on the locked row, is the one that provides safety.

## Tool design

`lib/agent/rules.ts` holds the rules for choosing a tool: when to use each one and when not to. The system prompt and tool descriptions are built from it. The model still picks the tools and their order; the rules guide it, and `lib/domain` provides the safety.

Tools match intentions (`propose_refund`), not tables. There is no generic update or query tool. Results carry only the fields the agent needs. "Does not exist" and "belongs to someone else" return the same error, so the agent cannot probe order numbers. Every input is validated with Zod, even though the API is also asked for schema-valid calls. A cancellation's amount comes from the order, not from the model.

## What happens when things go wrong

| Failure | Result |
|---|---|
| Hallucinated order ID | `ORDER_NOT_FOUND` goes back to the model, which can correct itself. The run can no longer auto-execute. |
| Refund above the amount paid | `AMOUNT_EXCEEDS_PAYMENT`, same handling |
| Another customer's order | `ORDER_NOT_FOUND`, same handling |
| Prompt injection | The message is wrapped as data, but safety does not depend on that: a fully obedient model still has only these tools and faces the same guardrails and policy |
| LLM error, timeout, refusal, no decision, 6 steps used | Escalated with a reason |
| Process dies mid-run | The ticket shows up for review after 2 minutes. A proposal already saved stays `pending_approval`; claim and execution commit together or not at all. |
| Order changes between proposal and approval | The panel warns the reviewer, and the executor rechecks: 422 with the guardrail code |

## Concurrency

**C1: one refund per order.** The executor locks the order, then reads its refunds, then writes:

```sql
SELECT ... FROM orders WHERE id = $1 FOR UPDATE;
SELECT coalesce(sum(amount_cents), 0) FROM refunds WHERE order_id = $1;
```

These are two statements on purpose. Under READ COMMITTED, the second gets a fresh snapshot after the lock is granted, so it sees a refund committed by the transaction we waited for. `UNIQUE (order_id)` on `refunds` backs this up even if some future code forgets the lock.

**C2: one decision per action.** Approve, reject and auto-execution all claim the action the same way:

```sql
UPDATE actions SET decided_by = $2, decided_at = now(), version = version + 1
WHERE id = $1 AND status = 'pending_approval' AND decided_at IS NULL RETURNING *;
```

Zero rows means someone else won: 409, with who and when. The claim and the execution share one transaction. Locks are always taken action first, then order. Creating a proposal locks the order before inserting the action, because the foreign key check takes a weaker lock on the order that two transactions could otherwise both hold while waiting to upgrade.

## Build vs buy

| Area | Now | In production |
|---|---|---|
| Running the agent | inside the request | a queue and worker (SQS, pg-boss or Temporal), with retries |
| Agent framework | hand-written loop | the same, or the Agent SDK / LangGraph once there are many agents or long-lived state |
| Observability | trace and audit tables, `console.error` | OpenTelemetry, Langfuse for LLM traces, Sentry for errors, structured logs |
| Infrastructure | Vercel + Neon | separate worker, authentication and roles |
| Payments | a row in `refunds` | a payment provider, with `action_id` as the idempotency key |

The loop is about 100 lines on the official Anthropic SDK. A framework would hide the part that matters here, which is what happens between a tool call and its execution. Everything else uses established tools: Postgres for locking, Drizzle, Zod and TanStack Query.

## Decisions and rejected alternatives

1. **Propose/execute split**, not a refund tool with checks inside. With a refund tool, every prompt or tool change is a change to money-moving code. Here, the model has no path to the executor that skips policy.
2. **Row lock plus unique constraint**, not an in-process mutex (useless across serverless instances) or `SERIALIZABLE` (correct, but every caller needs retry logic, and contention is limited to one order anyway).
3. **Polling plus a conditional update**, not websockets or edit locks. Edit locks need timeouts and go stale. Websockets make the screen fresher but would not remove the race, so the database check is needed regardless.

## Known limitations

- **No authentication.** Reviewer names are self-declared, so the audit trail is only as trustworthy as the user. `POST /api/tickets` is public and spends LLM credit; put access protection or a rate limit in front of it.
- One refund per order, so no multiple partial refunds.
- A reviewer can approve or reject a proposal but not edit it, for example to refund a smaller amount.
- Approving a replacement records the decision only. There is no fulfilment. A later refund of that order always goes to a human.
- The agent runs inside the request, so a slow model means a slow response (cut off at 50 seconds).
- Closing an escalation that has no proposal is not linked to an order, so it does not block a later automatic refund.
- A customer could collect several small auto-refunds across different orders.
- Replies written by the agent are stored and shown, but not sent to anyone.
- Lists show the latest 100 tickets. Updates arrive by polling every 3 seconds.
