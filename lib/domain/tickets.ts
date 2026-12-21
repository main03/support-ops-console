import { audit, withTx } from "@/lib/db";

/** Close an escalation that has nothing to approve. Moves no money. Returns false if it isn't closable (any more). */
export const closeTicket = (id: number, reviewer: string, note: string) =>
  withTx(async (c) => {
    // CONCURRENCY C2: same conditional-update pattern as approve/reject. A pending proposal must be
    // approved or rejected instead, so it can't be closed around.
    const { rowCount } = await c.query(
      `UPDATE tickets t SET status = 'closed', decision = 'escalated', updated_at = now()
        WHERE id = $1
          AND (status = 'awaiting_review' OR (status = 'processing' AND created_at < now() - interval '2 minutes'))
          AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.ticket_id = t.id AND a.status = 'pending_approval')`, [id]);
    if (rowCount) await audit(c, "ticket", id, "closed", reviewer, { note });
    return !!rowCount;
  });
