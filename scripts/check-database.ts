import assert from "node:assert/strict";
import { createDatabase } from "@meridian/db";
import { databaseUrl } from "@meridian/prisma-db";

const db = createDatabase(databaseUrl);
const rollback = new Error("Roll back test fixtures");

async function checkDatabase() {
    const markets = await db.market.findMany({ select: { id: true } });
    for (const id of ["BTCUSD", "ETHUSD", "SOLUSD"]) {
        assert(
            markets.some((market) => market.id === id),
            "Missing market " + id,
        );
    }

    await db.$transaction(async (tx) => {
        const user = await tx.user.create({
            data: { email: crypto.randomUUID() + "@example.invalid", passwordHash: "disabled" },
        });
        const account = await tx.account.create({ data: { userId: user.id } });
        const accountId = account.id;
        const available = "9007199254740993.000000000000000001";
        const balance = await tx.balance.create({ data: { accountId, available } });
        assert.equal(balance.available.toFixed(18), available);

        const order = await tx.order.create({
            data: {
                id: crypto.randomUUID(),
                accountId,
                marketId: "BTCUSD",
                clientOrderId: crypto.randomUUID(),
                type: "limit",
                side: "buy",
                price: "62500.50",
                quantity: "0.01",
                remainingQuantity: "0.01",
                leverage: 5,
                status: "open",
                createdAt: new Date(),
            },
        });

        // A rejected statement aborts the transaction until the savepoint is restored.
        async function expectRejection(write: () => Promise<unknown>, error: RegExp) {
            await tx.$executeRaw`SAVEPOINT invalid_write`;
            await assert.rejects(write, error);
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT invalid_write`;
            await tx.$executeRaw`RELEASE SAVEPOINT invalid_write`;
        }

        await expectRejection(
            () =>
                tx.balance.update({
                    where: { accountId },
                    data: { available: "-1" },
                }),
            /collateral_nonnegative/,
        );
        await expectRejection(
            () =>
                tx.order.create({
                    data: { ...order, id: crypto.randomUUID() },
                }),
            /Unique constraint/,
        );

        const event = {
            consumer: "db-check-" + accountId,
            eventId: crypto.randomUUID(),
            sequence: 1n,
        };
        await tx.processedEvent.create({ data: event });
        await expectRejection(
            () => tx.processedEvent.create({ data: { ...event, sequence: 2n } }),
            /Unique constraint/,
        );

        const position = {
            accountId,
            marketId: order.marketId,
            direction: "long",
            quantity: "0.01",
            margin: "125.001",
            entryPrice: "62500.50",
            openedAt: new Date(),
        } as const;
        const open = await tx.position.create({ data: position });
        await expectRejection(() => tx.position.create({ data: position }), /Unique constraint/);
        await tx.position.update({
            where: { id: open.id },
            data: { quantity: "0", margin: "0", closedAt: new Date() },
        });
        await tx.position.create({ data: position });

        const journal = await tx.ledgerTransaction.create({
            data: { idempotencyKey: crypto.randomUUID(), reason: "reservation" },
        });
        const transactionId = journal.id;
        await tx.ledgerEntry.create({
            data: { transactionId, accountId, line: 1, bucket: "available", amount: "-1" },
        });
        await expectRejection(async () => {
            await tx.ledgerEntry.create({
                data: { transactionId, accountId, line: 2, bucket: "reserved", amount: "2" },
            });
            await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        }, /Unbalanced ledger transaction/);
        await tx.ledgerEntry.create({
            data: { transactionId, accountId, line: 2, bucket: "reserved", amount: "1" },
        });
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await expectRejection(
            () =>
                tx.ledgerEntry.create({
                    data: { transactionId, accountId, line: 3, bucket: "reserved", amount: "1" },
                }),
            /exceeds declared entry count/,
        );
        await expectRejection(
            () => tx.ledgerEntry.deleteMany({ where: { transactionId } }),
            /immutable/,
        );
        throw rollback;
    });
}

try {
    await assert.rejects(checkDatabase, (error) => error === rollback);
    console.info("Database checks passed. Test rows rolled back.");
} finally {
    await db.$disconnect();
}
