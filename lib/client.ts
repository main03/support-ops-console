import type { TicketDetail } from "@/app/api/tickets/[id]/route";

/** What a type looks like after JSON: Dates become strings. */
type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;
export type Detail = Json<TicketDetail>;
export type Row = Pick<Detail, "id" | "message" | "status" | "decision" | "escalationReason" | "createdAt"> & {
  customer: string; actionType: "refund" | "cancel" | "replacement" | null; orderId: number | null; amountCents: number | null;
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string,
    public action?: { status: string; decidedBy: string | null; decidedAt: string | null }) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? `Request failed (${r.status})`, body?.action);
  return body;
}

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** Short age for the queue: "now", "4m", "2h", "3d". */
export function ago(iso: string) {
  const min = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
  return min < 1 ? "now" : min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`;
}
export const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
