// Drizzle mirror of schema.sql, used for reads. Constraints live in schema.sql.
import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ActionType, Check, OrderSnapshot, OrderStatus } from "@/lib/domain/types";

const id = () => integer("id").primaryKey().generatedAlwaysAsIdentity();
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const customers = pgTable("customers", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});

export const orders = pgTable("orders", {
  id: integer("id").primaryKey(),
  customerId: integer("customer_id").notNull(),
  status: text("status").$type<OrderStatus>().notNull(),
  amountPaidCents: integer("amount_paid_cents").notNull(),
  paymentLabel: text("payment_label").notNull(),
  items: jsonb("items").$type<string[]>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const tickets = pgTable("tickets", {
  id: id(),
  customerId: integer("customer_id").notNull(),
  message: text("message").notNull(),
  status: text("status")
    .$type<"processing" | "auto_resolved" | "awaiting_review" | "approved" | "rejected" | "failed" | "closed">()
    .notNull(),
  decision: text("decision").$type<"auto_executed" | "escalated" | "no_action">(),
  escalationReason: text("escalation_reason"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const actions = pgTable("actions", {
  id: id(),
  ticketId: integer("ticket_id").notNull(),
  type: text("type").$type<ActionType>().notNull(),
  orderId: integer("order_id").notNull(),
  amountCents: integer("amount_cents"),
  rationale: text("rationale").notNull(),
  checks: jsonb("checks").$type<Check[]>().notNull(),
  orderSnapshot: jsonb("order_snapshot").$type<OrderSnapshot>().notNull(),
  status: text("status").$type<"pending_approval" | "executed" | "rejected" | "failed">().notNull(),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  note: text("note"),
  failureCode: text("failure_code"),
  version: integer("version").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const refunds = pgTable("refunds", {
  id: id(),
  orderId: integer("order_id").notNull(),
  amountCents: integer("amount_cents").notNull(),
  actionId: integer("action_id"),
  executedBy: text("executed_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const agentRuns = pgTable("agent_runs", {
  id: id(),
  ticketId: integer("ticket_id").notNull(),
  model: text("model").notNull(),
  status: text("status").$type<"running" | "completed" | "failed">().notNull(),
  stopReason: text("stop_reason"),
  error: text("error"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
});

export const agentSteps = pgTable("agent_steps", {
  id: id(),
  runId: integer("run_id").notNull(),
  seq: integer("seq").notNull(),
  kind: text("kind").$type<StepKind>().notNull(),
  toolName: text("tool_name"),
  input: jsonb("input"),
  output: jsonb("output"),
  isError: boolean("is_error").notNull(),
});
export type StepKind = "llm" | "tool_call" | "tool_result" | "guardrail" | "policy";

export const auditEvents = pgTable("audit_events", {
  id: id(),
  entity: text("entity").notNull(),
  entityId: integer("entity_id").notNull(),
  event: text("event").notNull(),
  actor: text("actor").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});
