import type { Prisma } from "@meridian/db";
import type { EngineEvent, Transfer } from "@meridian/shared-types";

const protocol = new Map([
    ["demo-treasury", "00000000-0000-0000-0000-000000000001"],
    ["pnl-clearing", "00000000-0000-0000-0000-000000000002"],
    ["funding-clearing", "00000000-0000-0000-0000-000000000003"],
    ["maker-fees", "00000000-0000-0000-0000-000000000004"],
    ["taker-fees", "00000000-0000-0000-0000-000000000005"],
    ["insurance", "00000000-0000-0000-0000-000000000006"],
]);

function posting(
    endpoint: Transfer["debit"],
    amount: string,
    line: number,
    transactionId: string,
    createdAt: Date,
): Prisma.LedgerEntryCreateManyInput {
    const { accountId, bucket } = endpoint;
    return {
        transactionId,
        line,
        accountId: protocol.get(accountId) ?? accountId,
        bucket: bucket === "positionMargin" ? "position_margin" : bucket,
        amount,
        createdAt,
    };
}

export async function saveLedger(tx: Prisma.TransactionClient, events: EngineEvent[]) {
    const transactions: Prisma.LedgerTransactionCreateManyInput[] = [];
    const entries: Prisma.LedgerEntryCreateManyInput[] = [];
    const ids = new Map<string, string>();
    for (const event of events) {
        const createdAt = new Date(event.occurredAt);
        for (const { key, transactionId: id, amount, debit, credit } of event.journal ?? []) {
            ids.set(key, id);
            transactions.push({ id, createdAt, idempotencyKey: key, reason: key.split("/")[0]! });
            entries.push(
                posting(debit, "-" + amount, 1, id, createdAt),
                posting(credit, amount, 2, id, createdAt),
            );
        }
    }
    if (transactions.length) {
        await tx.ledgerTransaction.createMany({ data: transactions });
        await tx.ledgerEntry.createMany({ data: entries });
    }
    return ids;
}
