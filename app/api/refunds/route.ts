import { desc } from "drizzle-orm";
import { connection } from "next/server";
import { refunds } from "@/db/schema";
import { db } from "@/lib/db";

/** The raw refunds table, so concurrency tests can be checked without database access. */
export async function GET() {
  await connection(); // always read live data
  return Response.json(await db.select().from(refunds).orderBy(desc(refunds.id)).limit(100));
}
