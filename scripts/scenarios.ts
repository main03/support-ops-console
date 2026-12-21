// Resets the demo data, then sends every sample message to a running app and checks the decision.
//   pnpm scenarios [baseUrl]
import { EXPECTED_REFUNDS, SAMPLES } from "@/lib/samples";

const baseUrl = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const post = async (path: string, body: object, headers = {}) => {
  const r = await fetch(baseUrl + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
};

await post("/api/admin/reset", {}, { "x-admin-token": process.env.ADMIN_TOKEN ?? "" });
let failed = 0;
// In parallel: no two samples can both succeed on the same order, so order of arrival doesn't matter.
const results = await Promise.all(SAMPLES.map((s) => post("/api/tickets", { customerId: s.customerId, message: s.message })));
const toolsUsed: string[][] = await Promise.all(results.map(async (t) => {
  const detail = await (await fetch(`${baseUrl}/api/tickets/${t.id}`)).json();
  return detail.steps.filter((x: { kind: string }) => x.kind === "tool_call").map((x: { toolName: string }) => x.toolName);
}));
SAMPLES.forEach((s, i) => {
  const ok = s.expect.includes(results[i].decision) && (s.finish as string[]).includes(toolsUsed[i].at(-1) ?? "");
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${s.label.padEnd(30)} ${String(results[i].decision).padEnd(14)} ${toolsUsed[i].join(" > ")}`);
});

// Decisions can be worded well and still be wrong, so check where the money went.
const refunds: { orderId: number; amountCents: number }[] = await (await fetch(`${baseUrl}/api/refunds`)).json();
const actual = Object.fromEntries(refunds.map((r) => [r.orderId, r.amountCents]));
const moneyOk = refunds.length === Object.keys(EXPECTED_REFUNDS).length
  && Object.entries(EXPECTED_REFUNDS).every(([id, cents]) => actual[id] === cents);
if (!moneyOk) failed++;
console.log(`${moneyOk ? "PASS" : "FAIL"}  Refunds table holds exactly the expected refunds:`, actual);

console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
