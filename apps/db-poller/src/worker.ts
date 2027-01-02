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
        if (!Array.isArray(batch)) {
            const { row, reason } = batch;
            const key = { consumer: group, streamId: row.id };
            await db.quarantinedEvent.upsert({
                where: { consumer_streamId: key },
                create: { ...key, reason, raw: JSON.stringify(row.fields) },
                update: {},
            });
            await streams.acknowledge(group, row.id);
            continue;
        }
        await store(db, batch, paper);
        for (const { id } of batch) await streams.acknowledge(group, id);
    }
}
