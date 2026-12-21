"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, ApiError, time, usd, type Detail } from "@/lib/client";
import { Dialog } from "./dialog";
import { useReviewer } from "./providers";

type Verb = "approve" | "reject" | "close";

function sentence(d: Detail) {
  const a = d.action!;
  const card = d.order?.paymentLabel;
  if (a.type === "refund") return `Refund ${usd(a.amountCents!)} to ${card} for order #${a.orderId}`;
  if (a.type === "cancel") return `Cancel order #${a.orderId} and refund ${usd(a.amountCents!)} to ${card}`;
  return `Send a replacement for order #${a.orderId} (${d.order?.items.join(", ")})`;
}

function doneMessage(verb: Verb, d: Detail) {
  const a = d.action;
  if (verb === "close") return `Ticket #${d.id} marked as handled`;
  if (verb === "reject") return `Proposal rejected. Order #${a!.orderId} was not changed`;
  if (a!.type === "refund") return `${usd(a!.amountCents!)} refunded for order #${a!.orderId}`;
  if (a!.type === "cancel") return `Order #${a!.orderId} cancelled and ${usd(a!.amountCents!)} refunded`;
  return `Replacement approved for order #${a!.orderId}`;
}

function failMessage(e: Error) {
  if (!(e instanceof ApiError)) return "Couldn't reach the server. Check the ticket's status before trying again.";
  if (e.status === 409 && e.action)
    return `Already decided by ${e.action.decidedBy}${e.action.decidedAt ? ` at ${time(e.action.decidedAt)}` : ""}. Your click changed nothing.`;
  return `Nothing was executed. ${e.message} (${e.code})`;
}

const DIALOG = {
  approve: { title: "Approve this action?", confirm: "Yes, approve", busy: "Approving…" },
  reject: { title: "Reject this proposal?", confirm: "Reject proposal", busy: "Rejecting…", ask: "Why are you rejecting it?",
    quick: ["Not enough evidence", "Wrong order", "Wrong amount", "Outside store policy"] },
  close: { title: "Mark this ticket as handled?", confirm: "Mark as handled", busy: "Saving…", ask: "How was it handled?",
    quick: ["Contacted the customer", "Asked for the order number", "No action needed", "Suspicious request"] },
} as const;

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section>
    <h3 className="mb-1 text-stone-500">{title}</h3>
    {children}
  </section>
);

export function ReviewPanel({ id, onNext }: { id: number; onNext?: () => void }) {
  const { name: reviewer, askName } = useReviewer();
  const qc = useQueryClient();
  const [open, setOpen] = useState<Verb | null>(null);
  const [reason, setReason] = useState("");
  const { data: d, error } = useQuery({
    queryKey: ["ticket", id],
    queryFn: () => api<Detail>(`/api/tickets/${id}`),
    refetchInterval: 3000,
  });

  // CONCURRENCY C2: no optimistic update. The server's answer is the only truth; on any result we refetch.
  const decide = useMutation({
    mutationFn: ({ verb, d }: { verb: Verb; d: Detail }) =>
      api(verb === "close" ? `/api/tickets/${id}/close` : `/api/actions/${d.action!.id}/${verb}`, {
        method: "POST", body: JSON.stringify({ reason }), headers: { "x-reviewer": encodeURIComponent(reviewer) },
      }),
    onSuccess: (_r, { verb, d }) => toast.success(doneMessage(verb, d)),
    // Errors stay on screen as a banner instead of a toast, so they can't be missed.
    onSettled: () => {
      setOpen(null);
      // Not awaited: a slow refetch must not delay showing the 409/422 result.
      void qc.invalidateQueries({ queryKey: ["ticket", id] });
      void qc.invalidateQueries({ queryKey: ["tickets"] });
    },
  });

  if (error && !d) return <p className="p-4 text-red-800">Can&apos;t load ticket #{id}: {error.message}</p>;
  if (!d) return <div aria-label="Loading ticket" className="animate-pulse rounded-lg border border-stone-200 bg-white" />;

  const { action: a, order: o } = d;
  const refunded = d.refunds.reduce((sum, r) => sum + r.amountCents, 0);
  const pending = a?.status === "pending_approval";
  const closable = !pending && d.status === "awaiting_review"; // mirrors closeTicket(); the server has the final say
  const lost = decide.error instanceof ApiError && decide.error.status === 409; // someone else decided first
  const snap = a?.orderSnapshot;
  const changes = pending && o && snap ? [
    snap.status !== o.status && `status was ${snap.status}, now ${o.status}`,
    snap.amountPaidCents !== o.amountPaidCents && `paid was ${usd(snap.amountPaidCents)}, now ${usd(o.amountPaidCents)}`,
    snap.refundedCents !== refunded && `refunded was ${usd(snap.refundedCents)}, now ${usd(refunded)}`,
  ].filter(Boolean) : [];
  const reply = d.audit.find((e) => e.event === "resolved_without_action")?.data.reply;
  const toolsUsed = d.steps.filter((s) => s.kind === "tool_call");
  const closed = d.audit.find((e) => e.event === "closed");
  const dialog = open && DIALOG[open];
  const start = (verb: Verb) => { if (!reviewer) return askName(); setReason(""); setOpen(verb); };

  return (
    <article className="flex min-h-0 flex-col rounded-lg border border-stone-200 bg-white">
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="max-w-3xl space-y-5">
          {decide.error && <p role="alert" className="rounded-md bg-red-50 p-3 text-red-900">{failMessage(decide.error)}</p>}

          <header>
            <p className="text-stone-500">Ticket #{d.id} from {d.customer.name}, {time(d.createdAt)}</p>
            <h2 className="mt-1 text-xl font-semibold text-balance">
              {a ? <>{pending ? "Agent proposes" : "Agent proposed"}: {sentence(d)}</>
                : d.decision === "no_action" ? "Agent replied, no action needed"
                : d.status === "processing" ? "Agent is still working" : "Agent needs your help with this one"}
            </h2>
            {a?.decidedAt && (
              <p className={`mt-2 ${a.status === "executed" ? "text-green-800" : "text-red-800"}`}>
                <strong className="capitalize">{a.status}</strong> by {a.decidedBy === "policy:auto" ? "auto policy" : a.decidedBy} at {time(a.decidedAt)}
                {a.note && `. Reason: ${a.note}`}{a.failureCode && `. ${a.failureCode}`}
              </p>
            )}
            {closed && <p className="mt-2 text-green-800"><strong>Handled</strong> by {closed.actor} at {time(closed.createdAt)}. {String(closed.data.note)}</p>}
          </header>

          {changes.length > 0 && (
            <p role="alert" className="rounded-md bg-amber-100 p-3 text-amber-900">
              <strong>Changed since the proposal:</strong> {changes.join("; ")}.
            </p>
          )}

          {d.escalationReason && <Section title="Why this was escalated"><p className="break-words">{d.escalationReason}</p></Section>}

          {a && (
            <Section title="Checks when proposed">
              <ul className="space-y-0.5">
                {a.checks.map((c) => (
                  <li key={c.kind + c.id} className={c.pass ? "" : "font-medium text-amber-800"}>
                    <span aria-label={c.pass ? "passed" : "failed"} className={c.pass ? "text-green-700" : ""}>{c.pass ? "✓" : "✗"}</span> {c.label}
                    {c.kind === "guardrail" && <span className="text-stone-400"> {c.id}</span>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {o && (
            <Section title={`Order #${o.id} now`}>
              <dl className="flex flex-wrap gap-x-8 gap-y-2">
                {[["Items", o.items.join(", ")], ["Status", o.status], ["Paid", `${usd(o.amountPaidCents)}, ${o.paymentLabel}`], ["Refunded", usd(refunded)]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-stone-500">{k}</dt><dd className="font-medium">{v}</dd></div>
                ))}
              </dl>
            </Section>
          )}

          <Section title="Customer message">
            <blockquote className="border-l-2 border-stone-300 pl-3 whitespace-pre-wrap break-words">{d.message}</blockquote>
          </Section>
          {a && <Section title="AI's stated reasoning"><p className="whitespace-pre-wrap break-words">{a.rationale}</p></Section>}
          {typeof reply === "string" && <Section title="Agent's reply"><p className="whitespace-pre-wrap break-words">{reply}</p></Section>}

          {d.customerOrders.length > 0 && (
            <Section title={`${d.customer.name}'s orders now`}>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="text-xs text-stone-500"><tr>{["Order", "Items", "Status", "Paid", "Refunded"].map((h) => <th key={h} className="py-1 pr-4 font-normal">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-stone-100">
                    {d.customerOrders.map((x) => (
                      <tr key={x.id} className={d.message.includes(String(x.id)) ? "bg-amber-50 font-semibold" : ""}>
                        <td className="py-1 pr-4">#{x.id}</td><td className="pr-4">{x.items.join(", ")}</td><td className="pr-4">{x.status}</td>
                        <td className="pr-4">{usd(x.amountPaidCents)}</td><td>{x.refundedCents ? usd(x.refundedCents) : "None"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          {toolsUsed.length > 0 && (
            <Section title="Tools the agent chose">
              <ol className="flex flex-wrap items-center gap-1.5">
                {toolsUsed.map((s, i) => (
                  <li key={s.id} className="flex items-center gap-1.5">
                    {i > 0 && <span aria-hidden className="text-stone-400">→</span>}
                    <code className="rounded bg-stone-100 px-1.5 py-0.5 text-xs">{s.toolName}</code>
                  </li>
                ))}
              </ol>
            </Section>
          )}

          <details>
            <summary className="text-stone-600 hover:text-stone-900">Everything the agent did ({d.steps.length} steps{d.run && `, ${d.run.model}`})</summary>
            {d.run?.error && <p className="mt-2 text-red-800">Run failed: {d.run.error}</p>}
            <ol className="mt-2 space-y-2">
              {d.steps.map((s) => (
                <li key={s.id} className={`rounded-md border p-2 ${s.isError ? "border-red-300 bg-red-50" : "border-stone-200"}`}>
                  <strong>{s.seq}. {s.kind.replace("_", " ")}</strong> {s.toolName}
                  <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">
                    {JSON.stringify(s.kind === "tool_call" ? s.input : s.output, null, 1)}
                  </pre>
                </li>
              ))}
            </ol>
          </details>
        </div>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 px-5 py-3 empty:hidden">
        {pending && !lost && <>
          <button onClick={() => start("approve")} className="btn bg-green-700 text-white hover:bg-green-800">Approve</button>
          <button onClick={() => start("reject")} className="btn-plain text-red-700">Reject</button>
        </>}
        {closable && <button onClick={() => start("close")} className="btn-primary">Mark as handled</button>}
        {onNext && <button onClick={onNext} className="btn-plain ml-auto">Next ticket</button>}
      </footer>

      {open && dialog && (
        <Dialog title={dialog.title} onClose={() => setOpen(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate({ verb: open, d }); }}>
            {a && open !== "close" && <p className="rounded-md bg-stone-100 p-3 font-medium">{sentence(d)}</p>}
            {open === "approve" && <p className="text-stone-600">This runs immediately and can&apos;t be undone here.</p>}
            {"ask" in dialog && <>
              <label className="block space-y-1">
                <span>{dialog.ask}</span>
                <textarea autoFocus required rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className="field" />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {dialog.quick.map((r) => (
                  <button key={r} type="button" onClick={() => setReason(r)} className="rounded-full border border-stone-300 px-2.5 py-0.5 text-xs hover:bg-stone-100">{r}</button>
                ))}
              </div>
            </>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setOpen(null)} className="btn-plain">Go back</button>
              <button disabled={decide.isPending || ("ask" in dialog && !reason.trim())}
                className={open === "approve" ? "btn bg-green-700 text-white hover:bg-green-800" : open === "reject" ? "btn bg-red-700 text-white hover:bg-red-800" : "btn-primary"}>
                {decide.isPending ? dialog.busy : dialog.confirm}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </article>
  );
}
