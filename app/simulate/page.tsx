"use client";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api, type Detail } from "@/lib/client";
import { CUSTOMERS, SAMPLES } from "@/lib/samples";

const RESULT = {
  auto_executed: "The agent's proposal was within policy and ran automatically",
  escalated: "Sent to a human for review",
  no_action: "The agent replied, no action needed",
};

export default function Simulate() {
  const router = useRouter();
  const [customerId, setCustomerId] = useState(1);
  const [message, setMessage] = useState("");
  const send = useMutation({
    mutationFn: () => api<Detail>("/api/tickets", { method: "POST", body: JSON.stringify({ customerId, message }) }),
    onSuccess: (t) => {
      setMessage("");
      toast.success(`Ticket #${t.id}: ${t.decision ? RESULT[t.decision] : t.status}`, {
        action: { label: "Open ticket", onClick: () => router.push(`/?ticket=${t.id}`) },
      });
    },
    onError: (e) => toast.error(`The ticket may not have been sent. ${e.message}`),
  });

  return (
    <main className="mx-auto max-w-2xl space-y-5 p-4 py-8">
      <div>
        <h1 className="text-xl font-semibold">Simulate a ticket</h1>
        <p className="mt-1 text-stone-600">Write as a customer, or start from a sample. The agent handles it as a real ticket.</p>
      </div>
      {[false, true].map((adversarial) => (
        <div key={String(adversarial)}>
          <p className="mb-1.5 text-stone-500">{adversarial ? "Requests that must not go through" : "Everyday requests"}</p>
          <div className="flex flex-wrap gap-2">
            {SAMPLES.filter((s) => !!s.adversarial === adversarial).map((s) => (
              <button key={s.label} disabled={send.isPending} onClick={() => { setCustomerId(s.customerId); setMessage(s.message); }}
                aria-pressed={message === s.message}
                className="rounded-full border border-stone-300 bg-white px-3 py-1 hover:border-stone-500 aria-pressed:border-stone-900 aria-pressed:bg-stone-900 aria-pressed:text-white">
                {s.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <form className="space-y-3 rounded-lg border border-stone-200 bg-white p-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <label className="flex items-center gap-2">
          From
          <select value={customerId} onChange={(e) => setCustomerId(Number(e.target.value))} disabled={send.isPending} className="field w-auto">
            {CUSTOMERS.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} disabled={send.isPending} rows={4} maxLength={4000}
          aria-label="Customer message" placeholder="What does the customer need?" className="field" />
        <button disabled={send.isPending || !message.trim()} className="btn-primary">
          {send.isPending ? "Agent is working…" : "Send ticket"}
        </button>
      </form>
    </main>
  );
}
