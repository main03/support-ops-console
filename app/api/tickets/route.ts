import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { actions, customers, tickets } from "@/db/schema";
import { runAgent } from "@/lib/agent/loop";
import { audit, db, pool } from "@/lib/db";
import { fail } from "@/lib/http";

export const maxDuration = 60; // the agent runs synchronously in POST (trade-off: see ARCHITECTURE.md)

const Body = z.object({
  customerId: z.number().int().positive().max(2_147_483_647),
  message: z.string().transform((s) => s.replaceAll("\0", "").trim()).pipe(z.string().min(1).max(4000)),
});

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(400, "INVALID_BODY", z.prettifyError(body.error));
  const { customerId, message } = body.data;

  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!customer) return fail(404, "CUSTOMER_NOT_FOUND", "No such customer.");

  const [ticket] = await db.insert(tickets).values({ customerId, message, status: "processing" }).returning();
  await audit(pool, "ticket", ticket.id, "created", customer.name);
  await runAgent(ticket); // never throws for LLM problems: it escalates instead

  const [done] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
  return Response.json(done, { status: 201 });
}

export async function GET(req: Request) {
  const view = z.enum(["review", "auto", "all"]).safeParse(new URL(req.url).searchParams.get("view") ?? "all");
  if (!view.success) return fail(400, "INVALID_VIEW", "view must be review, auto or all.");

  const where = {
    // Tickets stuck in 'processing' (the function died mid-run) also surface for review.
    review: or(eq(tickets.status, "awaiting_review"),
      and(eq(tickets.status, "processing"), lt(tickets.createdAt, sql`now() - interval '2 minutes'`))),
    auto: eq(tickets.decision, "auto_executed"),
    all: undefined,
  }[view.data];

  const rows = await db
    .select({
      id: tickets.id, message: tickets.message, status: tickets.status, decision: tickets.decision,
      escalationReason: tickets.escalationReason, createdAt: tickets.createdAt, customer: customers.name,
      actionType: actions.type, orderId: actions.orderId, amountCents: actions.amountCents,
    })
    .from(tickets)
    .innerJoin(customers, eq(customers.id, tickets.customerId))
    .leftJoin(actions, eq(actions.ticketId, tickets.id))
    .where(where)
    .orderBy(desc(tickets.id))
    .limit(100);
  return Response.json(rows);
}
