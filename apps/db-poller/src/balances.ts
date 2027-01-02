import type { Prisma } from "@meridian/db";
import type { EngineEvent } from "@meridian/shared-types";

export async function saveBalances(
    tx: Prisma.TransactionClient,
    events: EngineEvent[],
    paper: boolean,
) {
    const balances = new Map<string, Extract<EngineEvent, { type: "balance.updated" }>["data"]>();
    for (const event of events) {
        if (event.type === "balance.updated") balances.set(event.data.accountId, event.data);
    }
    if (paper && balances.size) {
        await tx.account.createMany({
            data: Array.from(balances.keys(), (id) => ({ id, kind: "paper" as const })),
            skipDuplicates: true,
        });
    }
    for (const [accountId, data] of balances) {
        await tx.balance.upsert({ where: { accountId }, create: data, update: data });
    }
}
