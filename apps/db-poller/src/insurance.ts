import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";

export async function saveInsurance(
    tx: Prisma.TransactionClient,
    events: EngineEvent[],
    ledger: Map<string, string>,
) {
    const data: Prisma.InsuranceMovementCreateManyInput[] = [];
    for (const event of events) {
        if (
            event.type !== "insurance.paid" &&
            !(event.type === "fee.charged" && event.data.role === "liquidation")
        )
            continue;
        const payout = event.type === "insurance.paid";
        const executionId = payout ? event.data.executionId : event.data.tradeId;
        const transactionId = ledger.get((payout ? "coverage/" : "premium/") + executionId);
        if (!transactionId) throw new Error("Insurance posting missing");
        const { accountId, amount } = event.data;
        data.push({
            transactionId,
            executionId,
            accountId,
            amount: payout ? "-" + amount : amount,
            occurredAt: new Date(event.occurredAt),
        });
    }
    if (data.length) await tx.insuranceMovement.createMany({ data });
}
