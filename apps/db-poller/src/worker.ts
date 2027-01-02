import type { ExchangeStreams } from "@meridian/redis";
import { batches } from "./batch";
import { group, type RecordBatch } from "./consumer";
import { store, type Database } from "./store";

export async function persist(
    db: Database,
    streams: ExchangeStreams,
    rows: RecordBatch,
    paper: boolean,
) {
    for (const batch of batches(rows)) {
        await store(db, batch, paper);
        for (const { id } of batch) await streams.acknowledge(group, id);
    }
}
