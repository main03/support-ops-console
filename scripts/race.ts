// Concurrency proof.
//   pnpm race                 direct against DATABASE_URL (no LLM needed)
//   pnpm race <baseUrl>       over HTTP against a running app (needs ADMIN_TOKEN and a working LLM)
// WARNING: both modes RESET the demo data first.
const N = 10;
const baseUrl = process.argv[2]?.replace(/\/$/, "");
let ok = true;

function report(name: string, outcomes: string[], refunds: unknown[]) {
  const tally: Record<string, number> = {};
  for (const o of outcomes) tally[o] = (tally[o] ?? 0) + 1;
  const pass = refunds.length === 1;
  ok &&= pass;
  console.log(`\n${name}\n  outcomes:`, tally, "\n  refund rows:", refunds, `\n  ${pass ? "PASS" : "FAIL"}: ${refunds.length} refund(s), expected exactly 1`);
}
const times = <T>(fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: N }, (_, i) => fn(i)));

async function direct() {
  const { pool } = await import("@/lib/db");
  const { seed } = await import("@/lib/seed");
  const { submitProposal } = await import("@/lib/domain/proposals");
  const { decideAndExecute } = await import("@/lib/domain/executor");
  const { GuardrailError } = await import("@/lib/domain/types");

  const propose = async (orderId: number, amountCents: number, priorRejection: string | null = null) => {
    const { rows: [t] } = await pool.query(`INSERT INTO tickets (customer_id, message) VALUES (1, 'race') RETURNING id`);
    return submitProposal({ ticketId: t.id, customerId: 1, type: "refund", orderId, amountCents, rationale: "race", priorRejection });
  };
  const refunds = async (id: number) =>
    (await pool.query(`SELECT id, order_id, amount_cents, action_id, executed_by FROM refunds WHERE order_id = $1`, [id])).rows;
  const approve = async (actionId: number, i: number) => {
    const r = await decideAndExecute(actionId, { kind: "human", name: `reviewer-${i}` });
    return r.result === "guardrail_failed" ? r.code : r.result;
  };

  await seed();
  const { actionId } = await propose(1043, 8900);
  report(`[C2] ${N} reviewers approve the same action (order 1043)`, await times((i) => approve(actionId, i)), await refunds(1043));

  await seed();
  const ids = await times(async () => (await propose(1043, 8900)).actionId);
  report(`[C1] ${N} different approved actions for one order (1043)`, await times((i) => approve(ids[i], i)), await refunds(1043));

  await seed();
  const auto = await times(() => propose(1044, 1800).then((r) => r.refused ?? r.outcome, (e) => {
    if (e instanceof GuardrailError) return e.code;
    throw e;
  }));
  report(`[C1] ${N} parallel auto-refund proposals for one order (1044)`, auto, await refunds(1044));
  await pool.end();
}

async function http() {
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(baseUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: await r.json() };
  };
  const reset = async () => {
    const r = await call("/api/admin/reset", {}, { "x-admin-token": process.env.ADMIN_TOKEN ?? "" });
    if (r.status !== 200) throw new Error(`Reset failed (${r.status}). Is ADMIN_TOKEN right?`);
  };
  const refundTicket = (order: number) =>
    call("/api/tickets", { customerId: 1, message: `Order ${order} arrived broken. Please refund it in full.` });

  await reset();
  const t = await refundTicket(1043);
  const actionId = (await call(`/api/tickets/${t.body.id}`)).body.action?.id;
  if (!actionId) throw new Error(`No action proposed for ticket ${t.body.id}: ${JSON.stringify(t.body)}`);
  const approvals = await times((i) => call(`/api/actions/${actionId}/approve`, {}, { "x-reviewer": `reviewer-${i}` }));
  report(`[C2] ${N} parallel approvals of action ${actionId}`, approvals.map((r) => `HTTP ${r.status}`),
    (await call(`/api/tickets/${t.body.id}`)).body.refunds);

  await reset();
  const tickets = await times(() => refundTicket(1044));
  // Read the refund rows from a ticket that produced an action on 1044.
  const details = await Promise.all(tickets.filter((r) => r.body.id).map((r) => call(`/api/tickets/${r.body.id}`)));
  report(`[C1] ${N} parallel refund tickets for order 1044`, tickets.map((r) => r.body.decision ?? `HTTP ${r.status}`),
    details.find((d) => d.body.order?.id === 1044)?.body.refunds ?? []);
}

await (baseUrl ? http() : direct());
process.exit(ok ? 0 : 1);
export {};
