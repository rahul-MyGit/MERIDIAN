import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@meridian/db";
import { group as consumer } from "./consumer";
import type { Batch } from "./batch";

// Receipts and writes share the transaction. Serialize restarts that overlap
// so two writers cannot apply different pages in reverse order.
export async function claim(tx: Prisma.TransactionClient, batch: Batch[]) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(17001)`;
    const latest = await tx.processedEvent.findFirst({
        where: { consumer },
        orderBy: { sequence: "desc" },
        select: { sequence: true },
    });
    let next = Number(latest?.sequence ?? 0) + 1;
    const fresh: Batch[] = [];
    for (const row of batch) {
        if (row.events[0]!.sequence < next) {
            const saved = await tx.processedEvent.findMany({
                where: { consumer, eventId: { in: row.events.map((e) => e.eventId) } },
                orderBy: { sequence: "asc" },
                select: { payload: true },
            });
            if (
                !isDeepStrictEqual(
                    saved.map((item) => item.payload),
                    row.events,
                )
            )
                throw new Error("Conflicting event replay");
            continue;
        }
        if (row.events[0]!.sequence !== next) throw new Error("Event sequence gap at " + next);
        await tx.processedEvent.createMany({
            data: row.events.map((payload) => ({
                consumer,
                eventId: payload.eventId,
                sequence: payload.sequence,
                payload,
            })),
        });
        next += row.events.length;
        fresh.push(row);
    }
    return fresh;
}
