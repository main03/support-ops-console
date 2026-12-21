import { z } from "zod";
import type { Outcome } from "@/lib/domain/executor";

export const fail = (status: number, code: string, message: string, extra: object = {}) =>
  Response.json({ error: { code, message }, ...extra }, { status });

export const parseId = (raw: string) => {
  const r = z.coerce.number().int().positive().max(2_147_483_647).safeParse(raw);
  return r.success ? r.data : null;
};

const Reason = z.object({ reason: z.string().transform((s) => s.replaceAll("\0", "").trim()).pipe(z.string().min(1).max(1000)) });
export async function readReason(req: Request): Promise<string | null> {
  const body = Reason.safeParse(await req.json().catch(() => null));
  return body.success ? body.data.reason : null;
}

/** x-reviewer is URI-encoded by the UI because headers can't carry non-Latin names. */
export function reviewerOf(req: Request): string | null {
  const raw = req.headers.get("x-reviewer")?.trim() ?? "";
  let name = raw;
  try { name = decodeURIComponent(raw).trim(); } catch { /* not encoded: use as is */ }
  return name && name.length <= 80 && !name.includes("\0") ? name : null;
}

export function outcomeResponse(o: Outcome | { result: "rejected" }) {
  switch (o.result) {
    case "executed":
    case "rejected":
      return Response.json({ status: o.result });
    case "not_found":
      return fail(404, "ACTION_NOT_FOUND", "No such action.");
    case "already_decided": // CONCURRENCY C2 / GUARDRAIL G5: the loser gets a 409 with who won
      return fail(409, "ACTION_ALREADY_DECIDED", `Already decided by ${o.decidedBy}.`,
        { action: { status: o.status, decidedBy: o.decidedBy, decidedAt: o.decidedAt } });
    case "guardrail_failed":
      return fail(422, o.code, o.message);
  }
}
