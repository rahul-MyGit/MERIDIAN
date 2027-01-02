import { noFees } from "./order-fixtures";
import { expect, it } from "vitest";
import { createId, type EngineCommand, type EngineEvent } from "@meridian/shared-types";
import { ExchangeStreams } from "@meridian/redis";
import { Engine } from "./src/engine";
import { EngineRunner } from "./src/runner";
import { headers, credit, limit } from "./order-fixtures";

const buyer = createId();
const seller = createId();
const maker = createId();

function mark(price: string, time: number): EngineCommand {
    return {
        ...headers(),
        type: "price.update",
        data: { marketId: "BTCUSD", markPrice: price, indexPrice: price, sourceTime: time },
    };
}

function opening() {
    return [
        credit(buyer),
        credit(seller),
        credit(maker),
        mark("100", 1),
        limit(seller, "sell", "100", "1", 10),
        limit(buyer, "buy", "100", "1", 10),
    ];
}

function setup() {
    const engine = new Engine(true, undefined, { ...noFees, liquidation: 25 });
    for (const command of opening()) engine.apply(command, 1);
    return engine;
}

function outcomes(events: EngineEvent[]) {
    return events
        .filter((event) => event.type === "liquidation.updated")
        .map((event) => event.data);
}

it.each([
    ["buy", "90.45", buyer, "-9", "0.2275", "91", "long", "990.7725"],
    ["sell", "109.46", seller, "-9", "0.2725", "109", "short", "990.7275"],
] as const)(
    "closes against a resting %s on a fractional mark and replays once",
    (side, price, id, pnl, fee, rest, direction, balance) => {
        const engine = setup();
        engine.apply(limit(maker, side, rest), 2);
        const command = mark(price, 3);
        const events = engine.apply(command, 3);
        expect(outcomes(events)).toMatchObject([
            {
                accountId: id,
                direction,
                status: "closed",
                quantity: "1",
                remainingQuantity: "0",
                realizedPnl: pnl,
                estimatedFee: fee,
                collectedFee: fee,
            },
        ]);
        const fills = events.filter((event) => event.type === "trade.executed");
        expect(outcomes(events)[0]?.tradeIds).toEqual(fills.map((fill) => fill.data.tradeId));
        expect(
            events.filter((event) => event.type === "ticker.updated").at(-1)?.data.lastPrice,
        ).toBe(rest);
        expect(engine.apply(command, 4)).toEqual(events);
        expect(engine.feeBalances().insurance).toBe(fee);
        expect(engine.balance(id)).toMatchObject({ available: balance, positionMargin: "0" });
        expect(engine.position(id, "BTCUSD")).toBeUndefined();
        expect(outcomes(engine.apply(mark(price, 5), 5))).toEqual([]);
        engine.reconcile();
    },
);

it("cancels only affected orders, leaves a thin fill pending and retries at a fresh mark", () => {
    const engine = setup();
    const eth = limit(buyer, "buy", "100");
    eth.data.marketId = "ETHUSD";
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "ETHUSD", markPrice: "100", indexPrice: "100", sourceTime: 2 },
        },
        2,
    );
    engine.apply(eth, 2);
    engine.apply(limit(buyer, "buy", "96"), 2);
    engine.apply(limit(maker, "buy", "91", "0.2"), 2);
    const events = engine.apply(mark("90.4", 3), 3);
    expect(events.find((event) => event.type === "order.updated")?.data).toMatchObject({
        status: "cancelled",
        accountId: buyer,
    });
    expect(outcomes(events)).toMatchObject([
        { status: "pending", quantity: "0.2", remainingQuantity: "0.8", realizedPnl: "-1.8" },
    ]);
    expect(engine.balance(buyer).reserved).toBe("100");
    expect(engine.depth("ETHUSD").bids).toHaveLength(1);
    expect(outcomes(engine.apply(mark("90", 4), 4))).toMatchObject([
        { status: "pending", quantity: "0", estimatedFee: "0" },
    ]);
    engine.apply(limit(maker, "buy", "90", "0.8"), 5);
    expect(outcomes(engine.apply(mark("90", 6), 6))).toMatchObject([
        { status: "closed", quantity: "0.8" },
    ]);
    engine.reconcile();
});

it("stops after a partial reduction restores maintenance in a lower tier", () => {
    const engine = new Engine(true, undefined, { ...noFees, liquidation: 25 });
    for (const id of [buyer, seller, maker]) engine.apply(credit(id, "200000"), 1);
    engine.apply(mark("1000", 1), 1);
    engine.apply(limit(seller, "sell", "1000", "100", 10), 2);
    engine.apply(limit(buyer, "buy", "1000", "100", 10), 2);
    engine.apply(limit(maker, "buy", "910", "100"), 3);
    const updates = engine.apply(mark("906", 4), 4);
    expect(outcomes(updates)).toMatchObject([
        { status: "reduced", quantity: "50", remainingQuantity: "50", realizedPnl: "-4500" },
    ]);
    expect(engine.risk(buyer, "BTCUSD")?.unsafe).toBe(false);
    engine.reconcile();
});

it("deleverages across a gap without charging the wallet", () => {
    const engine = setup();
    engine.apply(limit(maker, "buy", "80"), 2);
    expect(outcomes(engine.apply(mark("79", 3), 6000))).toEqual([]);
    expect(outcomes(engine.apply(mark("79", 6001), 6001))).toMatchObject([
        { status: "closed", quantity: "1", adlQuantity: "1", tradeIds: [] },
    ]);
    expect(engine.balance(buyer).available).toBe("990");
    expect(engine.depth("BTCUSD").bids).toHaveLength(1);
    expect(outcomes(engine.apply(mark("100", 6002), 6002))).toEqual([]);
    engine.reconcile();
});

it("cancels all unsafe makers before sweeping a cascade in deterministic order", () => {
    const engine = setup();
    const second = createId();
    engine.apply(credit(second), 2);
    engine.apply(limit(seller, "sell", "100", "1", 10), 2);
    engine.apply(limit(second, "buy", "100", "1", 10), 2);
    engine.apply(limit(second, "buy", "95"), 2);
    engine.apply(limit(maker, "buy", "91", "1.5"), 2);
    const results = outcomes(engine.apply(mark("90", 3), 3));
    expect(results).toMatchObject([
        { accountId: buyer, status: "closed" },
        { accountId: second, status: "pending", quantity: "0.5" },
    ]);
    expect(engine.depth("BTCUSD").bids).toEqual([]);
    engine.reconcile();
});

it.skipIf(!process.env.TEST_REDIS)(
    "retains account-scoped history through a Redis replay",
    async () => {
        const namespace = createId();
        const api = new ExchangeStreams(namespace);
        const now = Date.now();
        const commands = [...opening(), limit(maker, "buy", "91"), mark("90", 2)];
        try {
            for (const input of commands) {
                if (input.type === "price.update") input.data.sourceTime += now - 2;
                if (input.type === "order.create") input.expiresAt = now + 60000;
                await api.submit(input);
            }
            for (let attempt = 0; attempt < 2; attempt++) {
                const runner = new EngineRunner(new ExchangeStreams(namespace), true);
                const controller = new AbortController();
                const task = runner.run(controller.signal);
                try {
                    await expect.poll(() => runner.health.commands).toBe(commands.length);
                    await api.request(commands.at(-1)!);
                    const history = await api.liquidationHistory(buyer);
                    expect(outcomes(history.events)).toMatchObject([
                        { status: "closed", quantity: "1" },
                    ]);
                    expect((await api.liquidationHistory(seller)).events).toEqual([]);
                } finally {
                    controller.abort();
                    await task;
                }
            }
        } finally {
            api.close();
        }
    },
);
