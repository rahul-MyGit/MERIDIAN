import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";

// Retain IDs through the end of a command so a liquidation can reference
// the position even after its closing update.
export async function savePositions(tx: Prisma.TransactionClient, events: EngineEvent[]) {
    const ids = new Map<string, string>();
    for (const event of events) {
        if (event.type !== "position.updated") continue;
        const { accountId, marketId, ...values } = event.data;
        const key = accountId + "/" + marketId;
        const time = new Date(event.occurredAt);
        const open = await tx.position.findFirst({
            where: { accountId, marketId, closedAt: null },
            select: { id: true },
        });
        const closed = values.quantity === "0";
        if (!open && closed) throw new Error("Closing unknown position");
        const id = open?.id ?? event.eventId;
        if (open)
            await tx.position.update({
                where: { id },
                data: { ...values, closedAt: closed ? time : null },
            });
        else
            await tx.position.create({
                data: { id, accountId, marketId, ...values, openedAt: time },
            });
        ids.set(key, id);
    }
    return (accountId: string, marketId: string) => {
        const id = ids.get(accountId + "/" + marketId);
        if (!id) throw new Error("Missing position update");
        return id;
    };
}

export type PositionLookup = Awaited<ReturnType<typeof savePositions>>;
