import { decideAndExecute } from "@/lib/domain/executor";
import { fail, outcomeResponse, parseId, reviewerOf } from "@/lib/http";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (!id) return fail(404, "ACTION_NOT_FOUND", "No such action.");
  const name = reviewerOf(req);
  if (!name) return fail(400, "REVIEWER_REQUIRED", "Set your reviewer name first.");
  return outcomeResponse(await decideAndExecute(id, { kind: "human", name })); // BOUNDARY B2, CONCURRENCY C2
}
