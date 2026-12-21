// The complete list of things the LLM can do: read this customer's orders, or propose.
// BOUNDARY B2: there is no tool here that moves money or changes an order.
import type Anthropic from "@anthropic-ai/sdk";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { orders, refunds } from "@/db/schema";
import { db, pool, withTx, audit } from "@/lib/db";
import { guardrailError } from "@/lib/domain/guardrails";
import { escalate, submitProposal } from "@/lib/domain/proposals";
import type { ActionType, Check } from "@/lib/domain/types";
import { toolDescription, type ToolName } from "./rules";

/** BOUNDARY B3: built by the server from the ticket row. No tool schema has a customer_id. */
export type ToolContext = { ticketId: number; customerId: number; priorRejection: string | null };
export type ToolResult = { output: unknown; terminal: boolean; policy?: { decision: string; reason: string | null; checks: Check[] } };

const orderId = z.number().int().positive().max(2_147_483_647).describe("Order number");
const text = (d: string) => z.string().trim().min(1).max(2000).describe(d);

const schemas = {
  list_my_orders: z.strictObject({}),
  get_order: z.strictObject({ order_id: orderId }),
  propose_refund: z.strictObject({
    order_id: orderId,
    amount_cents: z.number().int().describe("Refund amount in integer cents, e.g. 1850 for $18.50"),
    rationale: text("Why this is the right action, for a human reviewer"),
  }),
  propose_cancellation: z.strictObject({ order_id: orderId, rationale: text("Why, for a human reviewer") }),
  propose_replacement: z.strictObject({ order_id: orderId, rationale: text("Why, for a human reviewer") }),
  escalate_to_human: z.strictObject({ reason: text("What the human needs to know or decide") }),
  resolve_without_action: z.strictObject({ reply: text("Reply to send to the customer") }),
} satisfies Record<ToolName, z.ZodType>;
function inputSchema(schema: z.ZodType) {
  // `strict: true` rejects numeric/length limits in the schema, so drop them there; Zod enforces them below.
  const json = z.toJSONSchema(schema, {
    override: ({ jsonSchema: s }) => {
      for (const k of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength"] as const) delete s[k];
    },
  });
  delete json.$schema;
  return json as Anthropic.Tool.InputSchema;
}

export const toolDefinitions: Anthropic.Tool[] = (Object.keys(schemas) as ToolName[]).map((name) => ({
  name, description: toolDescription(name), strict: true, input_schema: inputSchema(schemas[name]),
}));

const orderDto = (r: { o: typeof orders.$inferSelect; refundedCents: number | null }) => ({
  order_id: r.o.id, status: r.o.status, items: r.o.items,
  amount_paid_cents: r.o.amountPaidCents, already_refunded: r.refundedCents !== null,
});
const ordersOf = (customerId: number, id?: number) =>
  db.select({ o: orders, refundedCents: refunds.amountCents }).from(orders)
    .leftJoin(refunds, eq(refunds.orderId, orders.id))
    .where(and(eq(orders.customerId, customerId), id === undefined ? undefined : eq(orders.id, id))) // BOUNDARY B3 / GUARDRAIL G1
    .orderBy(orders.id);

/** Zod-validates untrusted model input, then runs the tool. Throws ZodError or GuardrailError. */
export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  const propose = async (type: ActionType, i: { order_id: number; amount_cents?: number; rationale: string }): Promise<ToolResult> => {
    const r = await submitProposal({
      ...ctx, type, orderId: i.order_id, amountCents: i.amount_cents, rationale: i.rationale, // BOUNDARY B3: ids come from ctx
    });
    return {
      output: { status: "submitted" }, terminal: true,
      policy: { decision: r.outcome, reason: r.refused ?? r.reason, checks: r.checks },
    };
  };

  switch (name) {
    case "list_my_orders":
      schemas.list_my_orders.parse(rawInput);
      return { output: (await ordersOf(ctx.customerId)).map(orderDto), terminal: false };
    case "get_order": {
      const i = schemas.get_order.parse(rawInput);
      const [row] = await ordersOf(ctx.customerId, i.order_id);
      if (!row) throw guardrailError("ORDER_NOT_FOUND"); // GUARDRAIL G1
      return { output: orderDto(row), terminal: false };
    }
    case "propose_refund":
      return propose("refund", schemas.propose_refund.parse(rawInput));
    case "propose_cancellation":
      return propose("cancel", schemas.propose_cancellation.parse(rawInput));
    case "propose_replacement":
      return propose("replacement", schemas.propose_replacement.parse(rawInput));
    case "escalate_to_human": {
      const i = schemas.escalate_to_human.parse(rawInput);
      await withTx((c) => escalate(c, ctx.ticketId, i.reason));
      return { output: { status: "escalated" }, terminal: true };
    }
    case "resolve_without_action": {
      const i = schemas.resolve_without_action.parse(rawInput);
      if (ctx.priorRejection) {
        // Fail closed: if the run tripped a guardrail, a person reads it before the ticket is closed.
        await withTx((c) => escalate(c, ctx.ticketId, `Guardrail ${ctx.priorRejection} was hit. Agent's draft reply: ${i.reply}`));
        return { output: { status: "escalated" }, terminal: true };
      }
      const { rowCount } = await pool.query(
        `UPDATE tickets SET status = 'auto_resolved', decision = 'no_action', updated_at = now()
          WHERE id = $1 AND status = 'processing'`, [ctx.ticketId]);
      if (rowCount) await audit(pool, "ticket", ctx.ticketId, "resolved_without_action", "agent", { reply: i.reply });
      return { output: { status: "resolved" }, terminal: true };
    }
    default:
      throw new z.ZodError([{ code: "custom", path: [], message: `Unknown tool: ${name}`, input: name }]);
  }
}
