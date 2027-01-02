import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";

export async function saveOrders(tx: Prisma.TransactionClient, events: EngineEvent[]) {
    // A taker order can follow its fills and reservation in the same command.
    for (const event of events) {
        if (event.type !== "order.updated") continue;
        const { orderId: id, createdAt, ...order } = event.data;
        const { remainingQuantity, status } = order;
        await tx.order.upsert({
            where: { id },
            create: { ...order, id, createdAt: new Date(createdAt) },
            update: { remainingQuantity, status },
        });
    }
    for (const event of events) {
        if (event.type !== "reservation.updated") continue;
        const { reservationId: id, orderId, amount, remaining, status } = event.data;
        await tx.marginReservation.upsert({
            where: { id },
            create: { id, orderId, amount, remaining, status },
            update: { remaining, status },
        });
    }
}
