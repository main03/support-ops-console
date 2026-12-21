import { and, asc, eq, or } from "drizzle-orm";
import { actions, agentRuns, agentSteps, auditEvents, customers, orders, refunds, tickets } from "@/db/schema";
import { db } from "@/lib/db";
import { fail, parseId } from "@/lib/http";

export type TicketDetail = NonNullable<Awaited<ReturnType<typeof load>>>;

async function load(id: number) {
  const [ticket] = await db.select().from(tickets).where(eq(tickets.id, id));
  if (!ticket) return null;
  const [[customer], [action], [run]] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, ticket.customerId)),
    db.select().from(actions).where(eq(actions.ticketId, id)),
    db.select().from(agentRuns).where(eq(agentRuns.ticketId, id)),
  ]);
  const [[order], refundRows, customerOrders, steps, audit] = await Promise.all([
    action ? db.select().from(orders).where(eq(orders.id, action.orderId)) : [],
    action ? db.select().from(refunds).where(eq(refunds.orderId, action.orderId)) : [],
    // No proposal means no single order to show, so the reviewer gets all of this customer's orders.
    action ? [] : db.select({
      id: orders.id, status: orders.status, items: orders.items,
      amountPaidCents: orders.amountPaidCents, refundedCents: refunds.amountCents,
    }).from(orders).leftJoin(refunds, eq(refunds.orderId, orders.id)).where(eq(orders.customerId, ticket.customerId)).orderBy(asc(orders.id)),
    run ? db.select().from(agentSteps).where(eq(agentSteps.runId, run.id)).orderBy(asc(agentSteps.seq)) : [],
    db.select().from(auditEvents).where(or(
      and(eq(auditEvents.entity, "ticket"), eq(auditEvents.entityId, id)),
      action && and(eq(auditEvents.entity, "action"), eq(auditEvents.entityId, action.id)),
      action && and(eq(auditEvents.entity, "order"), eq(auditEvents.entityId, action.orderId)),
    )).orderBy(asc(auditEvents.id)),
  ]);
  return { ...ticket, customer, action: action ?? null, order: order ?? null, refunds: refundRows, customerOrders, run: run ?? null, steps, audit };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  const ticket = id && (await load(id));
  return ticket ? Response.json(ticket) : fail(404, "TICKET_NOT_FOUND", "No such ticket.");
}
