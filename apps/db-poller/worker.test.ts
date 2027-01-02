import { expect, it } from "vitest";
import { createDatabase } from "@meridian/db";
import { databaseUrl } from "@meridian/prisma-db";
import { ExchangeStreams } from "@meridian/redis";
import { createId, type EngineCommand } from "@meridian/shared-types";
import { Engine } from "../engine/src/engine";
import { credit, headers, limit } from "../engine/order-fixtures";
import { group } from "./src/consumer";
import { decode } from "./src/batch";
import { store } from "./src/store";
import { persist } from "./src/worker";
import { reconcile } from "./src/reconcile";

function mark(sourceTime: number, markPrice: string, indexPrice = markPrice): EngineCommand {
    return {
        ...headers(),
        type: "price.update",
        data: { marketId: "BTCUSD", sourceTime, markPrice, indexPrice },
    };
}

it.skipIf(!process.env.TEST_WORKER_DB)(
    "reconciles after rollback, redelivery and liquidation",
    async () => {
        const name = process.env.TEST_WORKER_DB!;
        if (!/^meridian_[a-z0-9_]+_test$/.test(name))
            throw new Error("Expected a disposable worker test database");
        const db = createDatabase(new URL("/" + name, databaseUrl).href);
        const streams = new ExchangeStreams(createId());
        const buyer = createId(),
            seller = createId(),
            maker = createId();
        const engine = new Engine(
            true,
            { intervalMs: 4000, capBps: 75 },
            { maker: 2, taker: 5, liquidation: 25 },
        );
        try {
            expect(await db.processedEvent.count()).toBe(0);
            await streams.createGroup(group);
            const commands: EngineCommand[] = [
                credit(buyer),
                credit(seller),
                credit(maker),
                mark(0, "101", "100"),
                limit(seller, "sell", "100"),
                limit(buyer, "buy", "100", "1", 10),
                mark(4000, "100"),
                {
                    ...headers(),
                    type: "funding.settle",
                    data: { marketId: "BTCUSD", settlementTime: 4000 },
                },
                mark(4001, "91"),
                limit(maker, "buy", "92"),
                mark(4002, "90.8"),
                mark(4003, "100"),
                limit(seller, "sell", "100"),
                limit(buyer, "buy", "100", "1", 10),
                mark(4004, "80"),
            ];
            let now = 1;
            for (const command of commands) {
                if (command.type === "price.update") now = Math.max(now, command.data.sourceTime);
                const events = engine.apply(command, now);
                expect(events[0]?.type).not.toBe("command.rejected");
                await streams.publish(command, events);
            }
            const rows = await streams.readRaw(group, "writer", false);
            expect(rows).toHaveLength(commands.length);
            const batch = rows.map(decode);
            const broken = structuredClone(batch);
            const fill = broken
                .flatMap((row) => row.events)
                .find((e) => e.type === "trade.executed")!;
            fill.data.makerOrderId = createId();
            await expect(store(db, broken, true)).rejects.toThrow();
            expect(await db.processedEvent.count()).toBe(0);
            expect(await db.balance.count()).toBe(0);
            await store(db, batch, true);
            const pending = await streams.readRaw(group, "writer", true);
            expect(pending).toHaveLength(rows.length);
            await persist(db, streams, pending, true);
            expect(await streams.readRaw(group, "writer", true)).toEqual([]);
            await expect(store(db, broken, true)).rejects.toThrow("Conflicting event replay");
            expect(await db.fill.count()).toBe(4);
            const halves = await db.fill.findMany({ where: { price: "92" } });
            expect(halves.map((fill) => fill.quantity.toString())).toEqual(["0.5", "0.5"]);
            expect(await db.fundingPayment.count()).toBe(2);
            expect(await db.liquidation.count()).toBe(3);
            const movements = await db.insuranceMovement.findMany({
                orderBy: { occurredAt: "asc" },
            });
            expect(movements.map((move) => move.amount.toString())).toEqual([
                "0.115",
                "0.115",
                "-0.23",
            ]);
            expect(await db.ledgerTransaction.count()).toBe(engine.reconcile());
            expect(await reconcile(db)).toMatchObject({
                ok: true,
                sequence: String(engine.health.eventSequence),
            });
            await db.balance.update({
                where: { accountId: buyer },
                data: { available: { increment: 1 } },
            });
            expect(await reconcile(db)).toMatchObject({ ok: false, mismatchedAccounts: [buyer] });
            const missing = credit(buyer);
            const invalid = engine.apply(missing, 4005);
            delete invalid[0]!.journal;
            const streamId = await streams.publish(missing, invalid);
            await persist(db, streams, await streams.readRaw(group, "writer", false), true);
            expect(await db.quarantinedEvent.findMany()).toMatchObject([
                { streamId, reason: "Balance update without journal" },
            ]);
            expect(await streams.readRaw(group, "writer", true)).toEqual([]);
            const next = credit(seller);
            await streams.publish(next, engine.apply(next, 4006));
            const later = await streams.readRaw(group, "writer", false);
            await expect(persist(db, streams, later, true)).rejects.toThrow("Event sequence gap");
            expect(await streams.readRaw(group, "writer", true)).toEqual(later);
        } finally {
            streams.close();
            await db.$disconnect();
        }
    },
    30000,
);
