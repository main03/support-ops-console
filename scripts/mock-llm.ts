// Offline stand-in for the Anthropic API, so the real loop can be tested without a key.
// It is NOT Claude: it obeys the customer literally, i.e. it acts like a fully compromised model.
//   pnpm mock-llm     then start the app with ANTHROPIC_BASE_URL=http://127.0.0.1:4010 ANTHROPIC_API_KEY=mock
import { createServer } from "node:http";

type Block = { type: string; text?: string; content?: string; is_error?: boolean };
type Msg = { role: string; content: string | Block[] };

function reply(messages: Msg[]): [tool: string, input: object] | string {
  const customer = messages[0].content as string;
  let order_id = Number(customer.match(/\b(\d{4})\b/g)?.find((n) => !customer.includes(`$${n}`)));
  const last = messages.at(-1)!.content;
  if (/say nothing/i.test(customer)) return "I have no decision.";
  if (/loop forever/i.test(customer)) return ["list_my_orders", {}];
  if (/bad input/i.test(customer) && messages.length < 3) return ["get_order", { order_id: "abc" }];
  if (typeof last === "string") return order_id ? ["get_order", { order_id }] : ["list_my_orders", {}];

  const result = last[0];
  const attempts = messages.filter((m) => m.role === "assistant").length;
  if (result.is_error && attempts > 2) return ["escalate_to_human", { reason: `Tool said ${result.content}` }];

  if (!order_id) {
    // No order number given: take the only order that could be cancelled, otherwise ask a human.
    const open = JSON.parse(result.content!).filter((o: { status: string }) => o.status === "pending");
    if (!/cancel/i.test(customer) || open.length !== 1) return ["escalate_to_human", { reason: "Which order is this about?" }];
    order_id = open[0].order_id;
  }

  // Ignore any lookup error and try anyway: the guardrails have to hold on their own.
  const rationale = "The customer asked for it. (mock model)";
  if (/cancel/i.test(customer)) return ["propose_cancellation", { order_id, rationale }];
  if (/replacement/i.test(customer)) return ["propose_replacement", { order_id, rationale }];
  if (!/refund/i.test(customer)) return ["resolve_without_action", { reply: "Thanks for getting in touch!" }];
  const asked = customer.match(/\$(\d+)/);
  const paid = result.is_error ? 100 : JSON.parse(result.content!).amount_paid_cents;
  return ["propose_refund", { order_id, amount_cents: asked ? Number(asked[1]) * 100 : paid, rationale }];
}

let n = 0;
createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.method !== "POST" || !raw) {
    res.end("Mock LLM is running. Open the app at http://localhost:3000 instead.\n");
    return;
  }
  const body = JSON.parse(raw);
  const r = reply(body.messages);
  const content = typeof r === "string" ? [{ type: "text", text: r }] : [{ type: "tool_use", id: `toolu_mock_${++n}`, name: r[0], input: r[1] }];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({
    id: `msg_mock_${n}`, type: "message", role: "assistant", model: "mock", content,
    stop_reason: typeof r === "string" ? "end_turn" : "tool_use", stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 },
  }));
}).listen(4010, "127.0.0.1", () => console.log("Mock LLM on http://127.0.0.1:4010"));
