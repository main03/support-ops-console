import { closeTicket } from "@/lib/domain/tickets";
import { fail, parseId, readReason, reviewerOf } from "@/lib/http";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (!id) return fail(404, "TICKET_NOT_FOUND", "No such ticket.");
  const name = reviewerOf(req);
  if (!name) return fail(400, "REVIEWER_REQUIRED", "Set your reviewer name first.");
  const note = await readReason(req);
  if (!note) return fail(400, "REASON_REQUIRED", "Say how this was handled.");
  return (await closeTicket(id, name, note))
    ? Response.json({ status: "closed" })
    : fail(409, "TICKET_NOT_CLOSABLE", "This ticket is already closed, or has a proposal to approve or reject.");
}
