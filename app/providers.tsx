"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { Toaster } from "sonner";
import { Dialog } from "./dialog";

const Reviewer = createContext({ name: "", askName: () => {} });
export const useReviewer = () => useContext(Reviewer);

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient());
  const [name, setName] = useState("");
  const [editing, setEditing] = useState(false);
  const path = usePathname();
  useEffect(() => setName(localStorage.getItem("reviewer") ?? ""), []);

  const link = (href: string, label: string) => (
    <Link href={href} aria-current={path === href ? "page" : undefined}
      className="border-b-2 border-transparent py-3 text-stone-600 hover:text-stone-900 aria-[current]:border-stone-900 aria-[current]:font-medium aria-[current]:text-stone-900">
      {label}
    </Link>
  );

  return (
    <QueryClientProvider client={client}>
      <Reviewer value={{ name, askName: () => setEditing(true) }}>
        <header className="flex flex-wrap items-center gap-x-6 border-b border-stone-200 bg-white px-4">
          <strong className="py-3">Support Ops</strong>
          <nav className="flex gap-5">{link("/", "Queue")}{link("/simulate", "Simulate a ticket")}</nav>
          <button onClick={() => setEditing(true)} className="ml-auto py-3 text-stone-600 hover:text-stone-900">
            {name ? <>Reviewing as <strong className="text-stone-900">{name}</strong></> : "Set your name"}
          </button>
        </header>
        {children}
        {editing && (
          <Dialog title="Who is reviewing?" onClose={() => setEditing(false)}>
            <form className="space-y-3" onSubmit={(e) => {
              e.preventDefault();
              const next = String(new FormData(e.currentTarget).get("name")).trim();
              if (!next) return;
              localStorage.setItem("reviewer", next);
              setName(next);
              setEditing(false);
            }}>
              <p className="text-stone-600">
                Your name is saved with every decision you make. If a colleague opens the same ticket, they see who decided it.
              </p>
              <input name="name" autoFocus required maxLength={80} defaultValue={name} aria-label="Your name" placeholder="Your name" className="field" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditing(false)} className="btn-plain">Cancel</button>
                <button className="btn-primary">Save</button>
              </div>
            </form>
          </Dialog>
        )}
        <Toaster position="top-center" richColors closeButton duration={6000} />
      </Reviewer>
    </QueryClientProvider>
  );
}
