"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ago, api, usd, type Row } from "@/lib/client";
import { ReviewPanel } from "./review-panel";

const TABS = { review: "Needs review", auto: "Auto-executed", all: "All" } as const;
type View = keyof typeof TABS;

const useTickets = (view: View) => useQuery({
  queryKey: ["tickets", view],
  queryFn: () => api<Row[]>(`/api/tickets?view=${view}`),
  refetchInterval: 3000,
  placeholderData: keepPreviousData,
});

function badge(t: Row): [label: string, color: string] {
  if (t.status === "processing") return ["Processing", "text-blue-700"];
  if (t.decision === "auto_executed") return ["Auto-executed", "text-green-700"];
  if (t.decision === "no_action") return ["No action", "text-stone-500"];
  if (t.status === "awaiting_review") return ["Escalated", "text-amber-700"];
  return [`Escalated, ${t.status}`, "text-stone-500"]; // approved, rejected, failed or closed by a human
}

const headline = (t: Row) =>
  t.actionType
    ? `${t.actionType[0].toUpperCase()}${t.actionType.slice(1)}${t.amountCents === null ? "" : ` ${usd(t.amountCents)}`} · #${t.orderId}`
    : t.message;

function Console() {
  const [view, setView] = useState<View>("review");
  const [search, setSearch] = useState("");
  const router = useRouter();
  const selected = Number(useSearchParams().get("ticket")) || null; // in the URL, so reload and sharing work
  const select = (id: number) => router.replace(`/?ticket=${id}`, { scroll: false });

  const { data, error } = useTickets(view);
  const review = useTickets("review").data;
  const q = search.trim().toLowerCase();
  const rows = data?.filter((t) => !q || `#${t.id} ${t.customer} ${t.message} #${t.orderId}`.toLowerCase().includes(q));
  const next = review?.find((t) => t.id !== selected);

  return (
    <main className="grid gap-4 p-4 grid-cols-1 md:h-[calc(100dvh-3rem)] md:grid-cols-[21rem_minmax(0,1fr)]">
      <section aria-label="Tickets" className="flex min-h-0 flex-col rounded-lg border border-stone-200 bg-white max-md:max-h-[45dvh]">
        <div className="flex gap-4 border-b border-stone-200 px-3">
          {(Object.keys(TABS) as View[]).map((t) => (
            <button key={t} onClick={() => setView(t)} aria-pressed={view === t}
              className="border-b-2 border-transparent py-2.5 text-stone-600 hover:text-stone-900 aria-pressed:border-stone-900 aria-pressed:font-medium aria-pressed:text-stone-900">
              {TABS[t]}{t === "review" && !!review?.length && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs text-amber-900">{review.length}</span>}
            </button>
          ))}
        </div>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tickets"
          placeholder="Search customer, order or message" className="border-b border-stone-200 px-3 py-2" />
        {error && <p className="bg-red-50 p-3 text-red-800">Can&apos;t load tickets: {error.message}</p>}
        <ul className="min-h-0 flex-1 divide-y divide-stone-100 overflow-y-auto">
          {rows?.map((t) => {
            const [label, color] = badge(t);
            return (
              <li key={t.id}>
                <button onClick={() => select(t.id)} aria-current={selected === t.id}
                  className="w-full border-l-3 border-transparent px-3 py-2.5 text-left hover:bg-stone-50 aria-[current=true]:border-stone-900 aria-[current=true]:bg-stone-100">
                  <span className="flex gap-2">
                    <span className="truncate font-medium">{headline(t)}</span>
                    <span className="ml-auto shrink-0 text-stone-500">{ago(t.createdAt)}</span>
                  </span>
                  <span className="block truncate text-stone-600">{t.actionType ? `${t.customer}: ${t.message}` : t.customer}</span>
                  <span className="block truncate text-xs" title={t.escalationReason ?? undefined}>
                    <span className={`font-semibold ${color}`}>{label}</span>
                    {t.escalationReason && <span className="text-stone-500"> · {t.escalationReason}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {rows?.length === 0 && (
          <p className="flex-1 p-6 text-center text-stone-600">
            {q ? "No tickets match your search." : view === "review" ? "All caught up. Nothing needs review." : "No tickets yet."}
          </p>
        )}
      </section>
      {selected
        ? <ReviewPanel key={selected} id={selected} onNext={next && (() => select(next.id))} />
        : (
          <div className="grid place-content-center gap-3 rounded-lg border border-dashed border-stone-300 p-8 text-center text-stone-600">
            {next ? <>
              <p>{review!.length} {review!.length === 1 ? "ticket needs" : "tickets need"} your review.</p>
              <button onClick={() => select(review!.at(-1)!.id)} className="btn-primary">Start with the oldest</button>
            </> : <p>Select a ticket to see what the agent decided and why.</p>}
          </div>
        )}
    </main>
  );
}

export default function Page() {
  return <Suspense><Console /></Suspense>; // useSearchParams needs a boundary for static rendering
}
