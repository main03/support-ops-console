import { readFileSync } from "node:fs";
import { pool } from "@/lib/db";

await pool.query(readFileSync("db/schema.sql", "utf8"));
console.log("Migrated.");
await pool.end();
