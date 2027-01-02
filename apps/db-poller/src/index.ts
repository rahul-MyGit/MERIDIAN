import { loadConfig } from "@meridian/config";
import { createDatabase } from "@meridian/db";
import { databaseUrl } from "@meridian/prisma-db";
import { ExchangeStreams } from "@meridian/redis";
import { consume } from "./consumer";
import { persist } from "./worker";

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

const paper = loadConfig().NODE_ENV !== "production";
const db = createDatabase(databaseUrl);
const streams = new ExchangeStreams();
try {
    await consume(streams, controller.signal, (rows) => persist(db, streams, rows, paper));
} finally {
    streams.close();
    await db.$disconnect();
}
