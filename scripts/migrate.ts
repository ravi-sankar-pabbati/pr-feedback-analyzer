import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import { getDb } from "../src/server/db";

getDb(); // opens the database and applies pending migrations
console.log(`Migrations applied to ${process.env.DATABASE_PATH ?? "./data/app.db"}`);
