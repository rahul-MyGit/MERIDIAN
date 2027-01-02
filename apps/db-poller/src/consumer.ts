import { retry } from "./retry";
import type { ExchangeStreams } from "@meridian/redis";

export const group = "postgres";
export type RecordBatch = Awaited<ReturnType<ExchangeStreams["readRaw"]>>;

// One stable consumer drains unacknowledged records before reading new ones.
export async function consume(
    streams: ExchangeStreams,
    signal: AbortSignal,
    persist: (rows: RecordBatch) => Promise<void>,
) {
    await retry(() => streams.createGroup(group), signal);
    while (!signal.aborted) {
        await retry(async () => {
            const pending = await streams.readRaw(group, "writer", true);
            const rows = pending.length ? pending : await streams.readRaw(group, "writer", false);
            if (rows.length) await persist(rows);
        }, signal);
    }
}
