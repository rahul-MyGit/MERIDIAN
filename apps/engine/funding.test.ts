import { noFees } from "./order-fixtures";
import { expect, it } from "vitest";
import { createId, type EngineCommand, type EngineEvent } from "@meridian/shared-types";
import { ExchangeStreams } from "@meridian/redis";
import { parseDecimal } from "@meridian/math";
import { loadFundingConfig } from "@meridian/config";
import { Engine } from "./src/engine";
import { credit, headers, limit } from "./order-fixtures";

const buyer = createId();
const seller = createId();
const config = { intervalMs: 4000, capBps: 75 };

function sample(time: number, markPrice: string, indexPrice = "100"): EngineCommand {
    return {
        ...headers(),
        type: "price.update",
        data: { marketId: "BTCUSD", markPrice, indexPrice, sourceTime: time },
    };
}

function settle(settlementTime = 4000): EngineCommand {
    return { ...headers(), type: "funding.settle", data: { marketId: "BTCUSD", settlementTime } };
}

function orders(mark: string) {
    return [
        credit(seller),
        credit(buyer),
        sample(0, mark),
        limit(seller, "sell", "100", "1", 10),
        limit(buyer, "buy", "100", "1", 10),
    ];
}

function setup(mark: string, capBps = 75) {
    const engine = new Engine(true, { ...config, capBps }, noFees);
    for (const command of orders(mark)) engine.apply(command, 1);
    return engine;
}

function payments(events: EngineEvent[]) {
    return events.filter((event) => event.type === "funding.payment").map((event) => event.data);
}

it.each([
    ["105", "0.0075", "9.25", "10.75"],
    ["95", "-0.0075", "10.75", "9.25"],
    ["100", "0", "10", "10"],
] as const)(
    "settles a premium at %s once, with bounded rates and opposite payments",
    (mark, rate, long, short) => {
        const engine = setup(mark);
        engine.apply(sample(4000, "100"), 4000);
        const command = settle();
        const events = engine.apply(command, 4000);
        expect(events[0]).toMatchObject({
            type: "funding.settled",
            data: { rate, markPrice: "100", total: rate === "0" ? "0" : "0.75" },
        });
        expect(payments(events)).toHaveLength(rate === "0" ? 0 : 2);
        expect(engine.apply(command, 6000)).toEqual(events);
        expect(engine.apply(settle(), 4001)[0]?.type).toBe("command.rejected");
        expect(engine.balance(buyer)).toMatchObject({ available: "990", positionMargin: long });
        expect(engine.position(seller, "BTCUSD")?.margin).toBe(short);
        engine.reconcile();
    },
);

it("weights by source time, splits at a boundary and ignores stale samples", () => {
    const engine = setup("101");
    engine.apply(sample(1000, "100"), 1001);
    expect(engine.apply(sample(900, "105"), 1002)[0]?.type).toBe("command.rejected");
    engine.apply(sample(4500, "99"), 4500);
    expect(engine.apply(settle(), 4500)[0]?.data).toMatchObject({
        rate: "0.0025",
        total: "0.2475",
    });
    engine.apply(sample(8000, "100"), 8000);
    expect(engine.apply(settle(8000), 8000)[0]?.data).toMatchObject({ rate: "-0.0075" });
    engine.reconcile();
});

it("rejects invalid boundaries and skips missed intervals without retroactive transfers", () => {
    const engine = setup("101");
    expect(engine.apply(settle(3999), 4000)[0]?.type).toBe("command.rejected");
    expect(engine.apply(settle(), 3999)[0]?.type).toBe("command.rejected");
    expect(engine.apply(settle(), 4000)[0]?.data).toMatchObject({ code: "STALE_PRICE" });
    engine.apply(sample(12000, "101"), 12000);
    expect(engine.apply(settle(12000), 12000)).toMatchObject([
        { type: "funding.skipped", data: { reason: "missed", intervals: 2 } },
        { type: "funding.skipped", data: { reason: "incomplete", intervals: 1 } },
    ]);
    expect(engine.balance(buyer).positionMargin).toBe("10");
    engine.apply(sample(16000, "100"), 16000);
    expect(engine.apply(settle(16000), 16000)[0]?.type).toBe("funding.settled");
});

it("rechecks liquidation thresholds after funding changes isolated equity", () => {
    const engine = setup("101");
    const maker = createId();
    engine.apply(credit(maker), 2);
    engine.apply(limit(maker, "buy", "92"), 3);
    engine.apply(sample(4000, "91"), 4000);
    expect(engine.risk(buyer, "BTCUSD")?.unsafe).toBe(false);
    const events = engine.apply(settle(), 4000);
    expect(events.find((event) => event.type === "liquidation.updated")?.data).toMatchObject({
        accountId: buyer,
        status: "closed",
    });
    expect(engine.balance(buyer).available).toBe("991.3175");
    engine.reconcile();
});

it("skips the entire transfer if isolated collateral cannot cover payment", () => {
    const engine = setup("105", 2000);
    engine.apply(sample(1000, "120"), 1000);
    engine.apply(sample(4000, "100"), 4000);
    expect(engine.apply(settle(), 4000)[0]).toMatchObject({
        type: "funding.skipped",
        data: { reason: "collateral" },
    });
    expect(engine.balance(buyer).positionMargin).toBe("10");
    expect(engine.balance(seller).positionMargin).toBe("10");
    engine.reconcile();
});

it("reconciles rounding over unequal position sizes", () => {
    const engine = setup("100.3333333333333333");
    const other = createId();
    engine.apply(credit(other), 2);
    engine.apply(limit(other, "sell", "100", "0.003"), 3);
    engine.apply(limit(buyer, "buy", "100", "0.003"), 4);
    engine.apply(sample(4000, "100.123456789"), 4000);
    const transfers = payments(engine.apply(settle(), 4000));
    expect(transfers).toHaveLength(3);
    expect(transfers.reduce((sum, payment) => sum + parseDecimal(payment.amount), 0n)).toBe(0n);
    engine.reconcile();
});

it("validates paper schedule settings", () => {
    expect(loadFundingConfig({})).toEqual({ intervalMs: 28800000, capBps: 75 });
    expect(() => loadFundingConfig({ MERIDIAN_FUNDING_INTERVAL_MS: "0" })).toThrow();
    expect(() => loadFundingConfig({ MERIDIAN_FUNDING_CAP_BPS: "-1" })).toThrow();
});

it.skipIf(!process.env.TEST_REDIS)("retains one account-scoped payment after replay", async () => {
    const streams = new ExchangeStreams(createId());
    const commands = [...orders("101"), sample(4000, "100"), settle()];
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const engine = new Engine(true, config, noFees);
            for (const command of commands)
                await streams.publish(command, engine.apply(command, 4000));
        }
        expect(payments((await streams.fundingHistory(buyer)).events)).toMatchObject([
            { accountId: buyer, amount: "-0.75" },
        ]);
        expect(payments((await streams.fundingHistory(seller)).events)).toMatchObject([
            { accountId: seller, amount: "0.75" },
        ]);
    } finally {
        streams.close();
    }
});
