import { ExchangeStreams } from "@meridian/redis";
import { createId, adlNotice } from "@meridian/shared-types";
import { credit, headers, limit } from "./order-fixtures";
import { Engine } from "./src/engine";

import { expect, it } from "vitest";
import { loadFeeConfig } from "@meridian/config";
import { scale, parseDecimal } from "@meridian/math";
import { fee } from "./src/fees";

it("validates basis points and rounds up at ledger precision", () => {
    expect(loadFeeConfig({})).toEqual({ maker: 2, taker: 5, liquidation: 25 });
    expect(loadFeeConfig({ MERIDIAN_MAKER_BPS: "0" }).maker).toBe(0);
    for (const value of ["-1", "0.5", "10001", ""])
        expect(() => loadFeeConfig({ MERIDIAN_TAKER_BPS: value })).toThrow();
    expect(fee(100n * scale * scale, 2)).toBe(parseDecimal("0.02"));
    expect(fee(1n, 1)).toBe(1n);
});

const buyer = createId();
const seller = createId();

function setup() {
    const engine = new Engine(true, undefined, loadFeeConfig({}));
    for (const id of [buyer, seller]) engine.apply(credit(id), 1);
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: 1 },
        },
        1,
    );
    return engine;
}

it("reserves maker fees, charges fills and refunds the cancelled remainder", () => {
    const engine = setup();
    const last = engine.apply(limit(seller, "sell", "100", "2"), 2).at(-1);
    if (last?.type !== "order.updated") throw new Error("Missing order");
    expect(engine.balance(seller).reserved).toBe("200.04");
    engine.apply(limit(buyer, "buy", "100"), 3);
    expect(engine.feeBalances().maker).toBe("0.02");
    expect(engine.balance(seller).reserved).toBe("100.02");
    engine.apply(
        {
            ...headers(),
            type: "order.cancel",
            accountId: seller,
            data: { orderId: last.data.orderId, marketId: "BTCUSD" },
        },
        4,
    );
    expect(engine.balance(seller).available).toBe("899.98");
    engine.reconcile();
});

it("checks taker fees before mutating the book and charges retries once", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "10", 2), 2);
    expect(engine.apply(limit(buyer, "buy", "100", "10"), 3)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    expect(engine.feeBalances().maker).toBe("0");
    const request = limit(buyer, "buy", "100", "10", 2);
    const result = engine.apply(request, 4);
    expect(engine.apply(request, 5)).toEqual(result);
    expect(engine.feeBalances().taker).toBe("0.5");
    expect(engine.balance(buyer).available).toBe("499.5");
    engine.reconcile();
});

function update(engine: Engine, price: string, now: number) {
    return engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: price, indexPrice: price, sourceTime: now },
        },
        now,
    );
}

function withInsurance() {
    const engine = setup();
    const maker = createId();
    engine.apply(credit(maker), 1);
    engine.apply(limit(seller, "sell", "100"), 2);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 2);
    engine.apply(limit(maker, "buy", "91"), 2);
    update(engine, "90.4", 3);
    expect(engine.feeBalances().insurance).toBe("0.2275");
    update(engine, "100", 4);
    engine.apply(limit(seller, "sell", "100"), 5);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 5);
    return { engine, maker };
}

it("pays an eligible liquidation shortfall from collected fees", () => {
    const { engine, maker } = withInsurance();
    const available = engine.balance(buyer).available;
    engine.apply(limit(maker, "buy", "89.9"), 6);
    const events = update(engine, "89.9", 7);
    expect(events.find((event) => event.type === "insurance.paid")?.data).toMatchObject({
        accountId: buyer,
        amount: "0.1",
    });
    expect(engine.balance(buyer).available).toBe(available);
    expect(engine.position(buyer, "BTCUSD")).toBeUndefined();
    expect(engine.feeBalances().insurance).toBe("0.1275");
    engine.reconcile();
});

it("builds a private notice for each affected trader only", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100"), 2);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 2);
    const events = update(engine, "80", 3);
    const notices = events.filter((event) => event.type === "adl.executed");
    expect(notices).toHaveLength(2);
    for (const event of notices) {
        const notice = adlNotice(event, event.data.accountId);
        expect(notice).toMatchObject({ channel: "adl", data: { quantity: "1", haircut: "10" } });
        expect(notice?.data).not.toHaveProperty("accountId");
        expect(adlNotice(event, event.data.accountId === buyer ? seller : buyer)).toBeUndefined();
    }
});

it("conserves trader collateral and protocol balances across a taker-to-maker transition", () => {
    const engine = setup();
    const third = createId();
    engine.apply(credit(third), 1);
    engine.apply(limit(seller, "sell", "100"), 2);
    engine.apply(limit(buyer, "buy", "100", "2"), 3);
    engine.apply(limit(third, "sell", "100"), 4);
    expect(engine.feeBalances()).toEqual({ maker: "0.04", taker: "0.1", insurance: "0" });
    let total = 0n;
    for (const id of [buyer, seller, third]) {
        const { available, reserved, positionMargin } = engine.balance(id);
        total += parseDecimal(available) + parseDecimal(reserved) + parseDecimal(positionMargin);
    }
    for (const amount of Object.values(engine.feeBalances())) total += parseDecimal(amount);
    expect(total).toBe(3000n * scale);
    engine.reconcile();
});

it("exhausts insurance before reducing counterparty profits", () => {
    const { engine } = withInsurance();
    const events = update(engine, "80", 7);
    expect(
        events.filter((event) => event.type === "adl.executed").map((event) => event.data),
    ).toMatchObject([
        {
            accountId: buyer,
            insurance: "0.2275",
            haircut: "9.7725",
            netPnl: "-10",
            remainingQuantity: "0",
        },
        { accountId: seller, netPnl: "10.2275", remainingQuantity: "1" },
    ]);
    expect(engine.feeBalances().insurance).toBe("0");
    engine.reconcile();
});

it("closes a bankrupt long against ranked partial counterparties without book trades", () => {
    const engine = setup();
    const other = createId();
    engine.apply(credit(other), 1);
    engine.apply(limit(seller, "sell", "100", "0.6", 2), 2);
    engine.apply(limit(other, "sell", "100", "0.4", 5), 2);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 2);
    const events = update(engine, "80", 3);
    expect(events.some((event) => event.type === "trade.executed")).toBe(false);
    expect(
        events
            .filter((event) => event.type === "adl.executed")
            .map((event) => event.data)
            .filter((data) => data.role === "counterparty"),
    ).toMatchObject([
        { accountId: other, quantity: "0.4", netPnl: "4" },
        { accountId: seller, quantity: "0.6", netPnl: "6" },
    ]);
    for (const id of [buyer, seller, other]) expect(engine.position(id, "BTCUSD")).toBeUndefined();
    engine.reconcile();
});

function shortBankruptcy() {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "1", 10), 2);
    engine.apply(limit(buyer, "buy", "100"), 2);
    const command = {
        ...headers(),
        type: "price.update" as const,
        data: { marketId: "BTCUSD" as const, markPrice: "120", indexPrice: "120", sourceTime: 3 },
    };
    return { engine, command };
}

it("settles a bankrupt short once with an empty fund", () => {
    const { engine, command } = shortBankruptcy();
    const events = engine.apply(command, 3);
    expect(engine.apply(command, 4)).toEqual(events);
    expect(
        events.filter((event) => event.type === "adl.executed").map((event) => event.data),
    ).toMatchObject([
        { accountId: seller, insurance: "0", netPnl: "-10" },
        { accountId: buyer, haircut: "10", netPnl: "10" },
    ]);
    engine.reconcile();
});

it.skipIf(!process.env.TEST_REDIS)(
    "keeps one private ADL record per account after replay",
    async () => {
        const streams = new ExchangeStreams(createId());
        const { engine, command } = shortBankruptcy();
        try {
            for (const now of [3, 4]) await streams.publish(command, engine.apply(command, now));
            for (const id of [buyer, seller]) {
                const { events } = await streams.adlHistory(id);
                expect(events.map((event) => event.data.accountId)).toEqual([id]);
            }
            expect((await streams.adlHistory(createId())).events).toEqual([]);
        } finally {
            streams.close();
        }
    },
);
