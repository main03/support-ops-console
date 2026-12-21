import { pool } from "@/lib/db";
import { seed } from "@/lib/seed";

await seed();
console.log("Seeded.");
await pool.end();
