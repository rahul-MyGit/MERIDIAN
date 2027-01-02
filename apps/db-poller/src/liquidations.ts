import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";
import type { PositionLookup } from "./positions";

export async function saveLiquidations(
    tx: Prisma.TransactionClient,
    events: EngineEvent[],
    position: PositionLookup,
    ledger: Map<string, string>,
) {
    const reductions = new Map<string, string>();
    for (const event of events) {
        if (event.type === "adl.executed" && event.data.role === "bankrupt")
            reductions.set(event.data.accountId, event.data.executionId);
        if (event.type !== "liquidation.updated") continue;
        const {
            liquidationId: id,
            marketId,
            accountId,
            markPrice,
            quantity,
            realizedPnl,
            tradeIds,
        } = event.data;
        const execution = tradeIds[0] ?? reductions.get(accountId);
        const transactionId = execution
            ? (ledger.get("unlock/" + execution + "/" + accountId) ??
              ledger.get("pnl/" + execution + "/" + accountId))
            : null;
        await tx.liquidation.create({
            data: {
                id,
                positionId: position(accountId, marketId),
                marketId,
                markPrice,
                quantity,
                realizedPnl,
                transactionId: transactionId ?? null,
                occurredAt: new Date(event.occurredAt),
                summary: event.data,
            },
        });
    }
}
