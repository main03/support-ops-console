import { rejectAction } from "@/lib/domain/executor";
import { fail, outcomeResponse, parseId, readReason, reviewerOf } from "@/lib/http";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (!id) return fail(404, "ACTION_NOT_FOUND", "No such action.");
  const name = reviewerOf(req);
  if (!name) return fail(400, "REVIEWER_REQUIRED", "Set your reviewer name first.");
  const reason = await readReason(req);
  if (!reason) return fail(400, "REASON_REQUIRED", "A reason is required to reject.");
  return outcomeResponse(await rejectAction(id, name, reason)); // CONCURRENCY C2
}
