# Support Operations Console

An LLM agent proposes refunds, cancellations and replacements. Code or a human decides. Read `ARCHITECTURE.md` before changing anything in `lib/`.

A wrong refund or cancellation is much worse than an unnecessary escalation. When in doubt, escalate.

## Commands

- `pnpm typecheck`, `pnpm test`, `pnpm build`
- `pnpm race`: concurrency proof against the local database. **Resets the demo data.**
- `pnpm attack`: unsafe actions sent straight to the domain code. **Resets the demo data.**
- `pnpm scenarios [baseUrl]`: sends every sample ticket to a running app. **Resets the demo data and calls the LLM.**
- `pnpm mock-llm`: stand-in for the Anthropic API that obeys the customer literally. See the README for how to point the app at it.

Run `pnpm race` and `pnpm attack` after any change to `lib/domain` or `db/schema.sql`, and `pnpm scenarios` after any change to `lib/agent`.

## Layout

- `lib/agent`: LLM loop and tools. Treat everything the model returns as untrusted input.
- `lib/agent/rules.ts`: when to use each tool. The prompt and tool descriptions are generated from it, so change guidance only there.
- `lib/domain`: guardrails and policy (pure functions), executor, proposals. No LLM code here.
- `app/api`: thin route handlers. `app`: queue, review panel, simulator.
- `db/schema.sql` is the source of truth. `db/schema.ts` mirrors it for typed reads, so change both.

## Rules

- **The LLM can only read and propose.** Never add a tool that writes a refund or an order.
- **Only `lib/domain/executor.ts` writes `refunds` or `orders`**, always under the order row lock and after re-running the guardrails.
- **The customer comes from the ticket.** No tool takes a customer ID.
- **Limits live in `policy.ts`**, never in the prompt.
- **Fail closed.** Errors, timeouts, refusals and missing decisions all escalate.
- **Claim an action with the conditional `UPDATE`** in `executor.ts`. No in-memory locks and no optimistic UI for decisions.
- **Lock order:** action, then order. Lock the order before inserting an action that references it, or concurrent proposals can deadlock.
- **Money is integer cents.**
- Keep the `GUARDRAIL G*`, `CONCURRENCY C*` and `BOUNDARY B*` comments on the lines that enforce those rules.

@AGENTS.md
