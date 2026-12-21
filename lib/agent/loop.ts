// Hand-written agent loop. Everything the model returns is untrusted input.
import Anthropic from "@anthropic-ai/sdk";
import { ZodError } from "zod";
import type { StepKind } from "@/db/schema";
import { pool, withTx } from "@/lib/db";
import { escalate } from "@/lib/domain/proposals";
import { GuardrailError } from "@/lib/domain/types";
import { SYSTEM_PROMPT } from "./rules";
import { runTool, toolDefinitions, type ToolContext } from "./tools";

const MAX_STEPS = 6;
const DEADLINE_MS = 50_000; // under the route's maxDuration of 60 s, so we can still escalate

export async function runAgent(ticket: { id: number; customerId: number; message: string }): Promise<void> {
  const model = process.env.LLM_MODEL || "claude-haiku-5-5";
  const { rows: [run] } = await pool.query<{ id: number }>(
    `INSERT INTO agent_runs (ticket_id, model) VALUES ($1, $2) RETURNING id`, [ticket.id, model]);

  let seq = 0;
  const step = (kind: StepKind, toolName: string | null, input: unknown, output: unknown, isError = false) =>
    pool.query(
      `INSERT INTO agent_steps (run_id, seq, kind, tool_name, input, output, is_error) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [run.id, ++seq, kind, toolName, JSON.stringify(input ?? null), JSON.stringify(output ?? null), isError]);

  let stopReason = "max_steps";
  let error: string | null = null;
  try {
    stopReason = await loop();
    // Fail closed: no terminal tool means a human takes over.
    if (stopReason !== "terminal_tool") await withTx((c) => escalate(c, ticket.id, `agent_no_decision (${stopReason})`));
  } catch (e) {
    // Fail closed: LLM outage, timeout or bug. `escalate` only touches a ticket that is still 'processing'.
    error = e instanceof Error ? e.message : String(e);
    stopReason = "error";
    console.error(`[agent] ticket ${ticket.id} run ${run.id} failed:`, e);
    await withTx((c) => escalate(c, ticket.id, "agent_error: the agent could not finish, see the trace"));
  }
  await pool.query(`UPDATE agent_runs SET status = $2, stop_reason = $3, error = $4, finished_at = now() WHERE id = $1`,
    [run.id, error ? "failed" : "completed", stopReason, error]);

  async function loop(): Promise<string> {
    const client = new Anthropic({ maxRetries: 1 });
    const signal = AbortSignal.timeout(DEADLINE_MS);
    const ctx: ToolContext = { ticketId: ticket.id, customerId: ticket.customerId, priorRejection: null }; // BOUNDARY B3
    const safeMessage = ticket.message.replace(/<\/?\s*customer_message\s*>/gi, "");
    const messages: Anthropic.MessageParam[] = [
      { role: "user", content: `<customer_message>\n${safeMessage}\n</customer_message>` },
    ];

    for (let i = 0; i < MAX_STEPS; i++) {
      const res = await client.messages.create({
        model,
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        tools: toolDefinitions,
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        output_config: { effort: "medium" },
        messages,
      }, { signal });
      await step("llm", null, { turn: i + 1, messages: messages.length },
        { content: res.content, stop_reason: res.stop_reason, usage: res.usage });

      // Refusal, max_tokens or plain text: no usable decision, so the caller escalates.
      if (res.stop_reason !== "tool_use") return res.stop_reason ?? "unknown";

      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of res.content) {
        if (call.type !== "tool_use") continue;
        await step("tool_call", call.name, call.input, null);
        let output: unknown;
        let isError = false;
        try {
          const r = await runTool(call.name, call.input, ctx); // Zod validation happens inside
          output = r.output;
          if (r.policy) await step("policy", call.name, null, r.policy);
          await step("tool_result", call.name, null, output);
          if (r.terminal) return "terminal_tool";
        } catch (e) {
          // Expected failures go back to the model so it can recover; anything else aborts the run.
          isError = true;
          if (e instanceof GuardrailError) {
            ctx.priorRejection ??= e.code; // BOUNDARY B1: from now on nothing in this run can auto-execute
            output = { error: { code: e.code, message: e.message } };
            await step("guardrail", call.name, call.input, output, true);
          } else if (e instanceof ZodError) {
            output = { error: { code: "INVALID_INPUT", message: e.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") } };
          } else throw e;
          await step("tool_result", call.name, null, output, true);
        }
        results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(output), is_error: isError });
      }
      messages.push({ role: "user", content: results });
    }
    return "max_steps";
  }
}
