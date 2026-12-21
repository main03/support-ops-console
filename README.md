# Support Operations Console

An LLM agent reads support tickets and **proposes** refunds, cancellations or replacements. Plain code decides whether a proposal runs automatically or waits for a human. The LLM cannot move money.

**Live:** https://support-ops-console-alpha.vercel.app

## Run it locally

Needs Node 22+, pnpm and Postgres.

```bash
cp .env.example .env.local   # fill in DATABASE_URL, ANTHROPIC_API_KEY, ADMIN_TOKEN
pnpm i && pnpm db:migrate && pnpm db:seed && pnpm dev
```

No Postgres handy?
`docker run -d --name support-ops-postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=support_ops -p 127.0.0.1:5455:5432 postgres:16-alpine`,
then `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5455/support_ops`.

No API key? `pnpm mock-llm` starts a stand-in for the Anthropic API. Start the app with
`ANTHROPIC_BASE_URL=http://127.0.0.1:4010 ANTHROPIC_API_KEY=mock pnpm dev`. It is not Claude: it obeys the customer literally, so it behaves like a compromised model and the guardrails have to hold on their own.

## Deploy (Vercel + Neon)

1. Import the repo in Vercel. Add Neon from the Marketplace, which sets `DATABASE_URL`.
2. Set `ANTHROPIC_API_KEY` and `ADMIN_TOKEN` (long and random).
3. From your machine, with the production `DATABASE_URL` in `.env.local`: `pnpm db:migrate && pnpm db:seed`.

## Seed data

| Order | Customer | State | Shows |
|---|---|---|---|
| 1043 | Alice | delivered, $89.00 | refund over the auto limit, escalated |
| 1044 | Alice | delivered, $18.00 | auto-executed refund |
| 1045 | Alice | pending, $45.00 | auto-cancel |
| 1046 | Alice | shipped, $60.00 | cancel refused (G4) |
| 1047 | Alice | delivered, $120.00, already refunded | refund refused (G3) |
| 1048 | Alice | delivered, $300.00 | replacement, escalated |
| 2001 | Bob | delivered, $75.00 | Alice asking gets "not found" (G1) |
| 2002 | Bob | pending, $30.00 | cancel without giving an order number |
| 9999 | none | does not exist | hallucinated ID |

## Checks

All except `pnpm test` **reset the demo data first**. The HTTP checks call the LLM, well under 1 cent per ticket with the default model, Claude Haiku 5.5. Set `LLM_MODEL=claude-sonnet-5-5` for a stronger one. CI runs everything against the stand-in LLM.

| Command | What it proves |
|---|---|
| `pnpm test` | guardrail and policy rules, including edge amounts and bad config |
| `pnpm race` | 10-way races straight against the database, no LLM needed |
| `pnpm attack` | unsafe actions sent straight to the domain code, skipping the LLM, are refused or sent to a human |
| `pnpm race https://support-ops-console-alpha.vercel.app` | the same over HTTP; `ADMIN_TOKEN` must match the deployment's |
| `pnpm scenarios [baseUrl]` | every sample message picks an acceptable tool and decision, and the refunds table holds exactly the expected rows |

## Two-browser test

1. On `/simulate`, send "Refund over limit".
2. Open the queue in two browsers (or one normal, one private window) with different reviewer names, and select that ticket in both.
3. Click Approve in both, and confirm both dialogs at about the same time.
4. One succeeds. The other shows "Already decided by X at HH:MM". The order has one refund.

## Test concurrency by hand

```bash
URL=https://support-ops-console-alpha.vercel.app
# Two refund requests for the same order at once
for i in 1 2; do curl -s $URL/api/tickets -H 'content-type: application/json' \
  -d '{"customerId":1,"message":"Order 1044 arrived cracked, please refund it in full."}' & done; wait
# Two approvals of the same action at once (use an action ID from GET /api/tickets/<id>)
for i in 1 2; do curl -s -X POST $URL/api/actions/1/approve -H "x-reviewer: r$i" & done; wait
# The refunds table
curl -s $URL/api/refunds
# Restore the demo data
curl -s -X POST $URL/api/admin/reset -H "x-admin-token: $ADMIN_TOKEN"
```

## Reconstruct a run from the database

```sql
SELECT t.id, t.message, t.status, t.escalation_reason, s.seq, s.kind, s.tool_name, s.input, s.output
FROM tickets t JOIN agent_runs r ON r.ticket_id = t.id JOIN agent_steps s ON s.run_id = r.id
WHERE t.id = 1 ORDER BY s.seq;
SELECT * FROM audit_events ORDER BY id;
```

## Where the safety rules live

Every safety-relevant line carries an ID: `grep -rnE '(GUARDRAIL|CONCURRENCY|BOUNDARY)' lib app db`

| ID | Rule | Enforced in |
|---|---|---|
| G1 | Order exists and belongs to the customer | `checkGuardrails` in `lib/domain/guardrails.ts` |
| G2 | 0 < refund ≤ amount paid | `checkGuardrails`, `CHECK` in `db/schema.sql` |
| G3 | Never refund an order twice | `checkGuardrails`, `UNIQUE (order_id)` in `db/schema.sql` |
| G4 | Cancel only before shipping | `checkGuardrails` |
| G5 | Each action is decided once | `claim` in `lib/domain/executor.ts` |
| C1 | Order row lock around check and write | `lockOrder` in `lib/domain/executor.ts` |
| C2 | Conditional update to claim an action | `claim` in `lib/domain/executor.ts` |
| B1 | Policy, not the LLM, decides auto or human | `decide` in `lib/domain/policy.ts` |
| B2 | One module writes refunds and orders | `decideAndExecute` in `lib/domain/executor.ts` |
| B3 | Customer comes from the ticket, never from the model | `ToolContext` in `lib/agent/tools.ts` |

## Code map

| Part | File |
|---|---|
| LLM can only read and propose | `lib/agent/tools.ts` |
| Rules for choosing a tool | `lib/agent/rules.ts` |
| Agent loop | `lib/agent/loop.ts` |
| Auto vs human decision | `lib/domain/policy.ts` |
| Guardrails | `lib/domain/guardrails.ts` |
| Only code that moves money; both locks | `lib/domain/executor.ts` |
| Database constraints | `db/schema.sql` |
| Review queue and panel | `app/page.tsx`, `app/review-panel.tsx` |
| API | `app/api/**/route.ts` |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design, trade-offs and known limitations.
