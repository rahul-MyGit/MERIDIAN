import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";
import type { PositionLookup } from "./positions";

export async function saveFunding(
    tx: Prisma.TransactionClient,
    events: EngineEvent[],
    position: PositionLookup,
) {
    const payments: Prisma.FundingPaymentCreateManyInput[] = [];
    for (const event of events) {
        if (event.type === "funding.settled") {
            const { marketId, settlementTime, rate, markPrice } = event.data;
            await tx.fundingSettlement.create({
                data: { marketId, settlementTime: new Date(settlementTime), rate, markPrice },
            });
        }
        if (event.type === "funding.payment") {
            const { accountId, marketId, settlementTime, amount, transactionId } = event.data;
            payments.push({
                positionId: position(accountId, marketId),
                marketId,
                settlementTime: new Date(settlementTime),
                amount,
                transactionId,
            });
        }
    }
    if (payments.length) await tx.fundingPayment.createMany({ data: payments });
}
