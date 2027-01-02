import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";

export async function saveFills(tx: Prisma.TransactionClient, events: EngineEvent[]) {
    const data = events
        .filter((event) => event.type === "trade.executed")
        .map(({ data }) => ({ ...data, executedAt: new Date(data.executedAt) }));
    if (data.length) await tx.fill.createMany({ data });
}
