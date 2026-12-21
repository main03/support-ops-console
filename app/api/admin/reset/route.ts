import { fail } from "@/lib/http";
import { seed } from "@/lib/seed";

export async function POST(req: Request) {
  const token = process.env.ADMIN_TOKEN; // unset token = endpoint disabled
  if (!token || req.headers.get("x-admin-token") !== token) return fail(403, "FORBIDDEN", "Bad admin token.");
  await seed();
  return Response.json({ status: "reset" });
}
