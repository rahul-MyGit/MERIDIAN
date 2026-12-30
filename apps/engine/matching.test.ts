import { expect, it } from "vitest";
import { createId, type EngineCommand, type EngineEvent } from "@meridian/shared-types";
import { ExchangeStreams } from "@meridian/redis";
import { parseDecimal } from "@meridian/math";
import { Engine } from "./src/engine";
import { EngineRunner } from "./src/runner";

const buyer = createId();
const seller = createId();
const other = createId();

function headers() {
    return { version: 1, commandId: createId(), correlationId: createId(), receivedAt: 1 } as const;
}

function credit(accountId: string, amount = "1000"): EngineCommand {
    return { ...headers(), type: "demo.credit", accountId, data: { amount } };
}

function limit(
    accountId: string,
    side: "buy" | "sell",
    price: string,
    quantity = "1",
    leverage = 1,
): Extract<EngineCommand, { type: "order.create" }> {
    return {
        ...headers(),
        type: "order.create",
        accountId,
        expiresAt: 10000,
        data: {
            type: "limit",
            marketId: "BTCUSD",
            clientOrderId: createId(),
            side,
            price,
            quantity,
            leverage,
        },
    };
}

function market(
    accountId: string,
    side: "buy" | "sell",
    quantity: string,
    slippageBps = 100,
): EngineCommand {
    return {
        ...headers(),
        type: "order.create",
        accountId,
        expiresAt: 10000,
        data: {
            type: "market",
            marketId: "BTCUSD",
            clientOrderId: createId(),
            side,
            quantity,
            leverage: 1,
            slippageBps,
        },
    };
}

function cancel(accountId: string, orderId: string): EngineCommand {
    return { ...headers(), type: "order.cancel", accountId, data: { marketId: "BTCUSD", orderId } };
}

function setup() {
    const engine = new Engine(true);
    for (const id of [buyer, seller, other]) engine.apply(credit(id), 1);
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: 1 },
        },
        1,
    );
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "ETHUSD", markPrice: "100", indexPrice: "100", sourceTime: 1 },
        },
        1,
    );
    return engine;
}

function finalOrder(events: EngineEvent[]) {
    const last = events.at(-1);
    if (last?.type !== "order.updated") throw new Error("Expected order update");
    return last.data;
}
function trades(events: EngineEvent[]) {
    return events.filter((event) => event.type === "trade.executed").map((event) => event.data);
}

it("matches price then FIFO across levels and emits unique deterministic fills", () => {
    const engine = setup();
    const replay = setup();
    const commands = [
        limit(seller, "sell", "101", "2"),
        limit(seller, "sell", "100"),
        limit(other, "sell", "100"),
        limit(buyer, "buy", "102", "3"),
    ];
    const results = commands.map((command) => engine.apply(command, 2));
    expect(commands.map((command) => replay.apply(command, 2))).toEqual(results);
    const fills = trades(results[3]!);
    expect(fills.map((fill) => fill.makerOrderId)).toEqual(
        [1, 2, 0].map((i) => finalOrder(results[i]!).orderId),
    );
    expect(fills.map((fill) => fill.price)).toEqual(["100", "100", "101"]);
    expect(new Set(fills.map((fill) => fill.tradeId)).size).toBe(3);
    expect(finalOrder(results[3]!).status).toBe("filled");
    expect(engine.depth("BTCUSD").asks).toEqual([
        { price: parseDecimal("101"), quantity: parseDecimal("1") },
    ]);
    expect(engine.balance(buyer)).toMatchObject({
        available: "699",
        positionMargin: "301",
        reserved: "0",
    });
    expect(engine.balance(seller)).toMatchObject({
        available: "698",
        positionMargin: "201",
        reserved: "101",
    });
    engine.reconcile();
});

it.each(["buy", "sell"] as const)(
    "bounds a market %s by mark price and cancels the rest",
    (side) => {
        const engine = setup();
        const opposite = side === "buy" ? "sell" : "buy";
        const inside = side === "buy" ? "101" : "99";
        engine.apply(limit(seller, opposite, side === "buy" ? "101.1" : "98.9"), 2);
        engine.apply(limit(seller, opposite, inside), 2);
        const events = engine.apply(market(buyer, side, "3"), 3);
        expect(trades(events)).toMatchObject([{ price: inside, quantity: "1", takerSide: side }]);
        expect(finalOrder(events)).toMatchObject({ status: "cancelled", remainingQuantity: "2" });
        expect(engine.balance(buyer)).toMatchObject({ reserved: "0", positionMargin: inside });
        expect(engine.apply(market(buyer, side, "1"), 4)[0]?.data).toMatchObject({
            code: "NO_LIQUIDITY",
        });
        engine.reconcile();
    },
);

it("protects ownership and releases only unmatched margin on cancellation", () => {
    const engine = setup();
    const order = finalOrder(engine.apply(limit(seller, "sell", "100", "2"), 2));
    engine.apply(market(buyer, "buy", "0.5"), 3);
    expect(engine.apply(cancel(buyer, order.orderId), 4)[0]?.data).toMatchObject({
        code: "ORDER_NOT_FOUND",
    });
    const command = cancel(seller, order.orderId);
    const result = engine.apply(command, 5);
    expect(finalOrder(result)).toMatchObject({ status: "cancelled", remainingQuantity: "1.5" });
    expect(engine.apply(command, 6)).toEqual(result);
    expect(engine.balance(seller)).toMatchObject({
        available: "950",
        reserved: "0",
        positionMargin: "50",
    });
    expect(engine.depth("BTCUSD").asks).toEqual([]);
    engine.reconcile();
});

it("prevents self-trades and never crosses a resting residual", () => {
    const engine = setup();
    engine.apply(limit(other, "buy", "102"), 2);
    engine.apply(limit(seller, "buy", "101"), 2);
    const events = engine.apply(limit(seller, "sell", "100", "3"), 2);
    expect(finalOrder(events)).toMatchObject({ status: "cancelled", remainingQuantity: "2" });
    expect(trades(events)).toHaveLength(1);
    expect(engine.apply(limit(seller, "sell", "101"), 3)[0]?.data).toMatchObject({
        code: "SELF_TRADE",
    });
    expect(engine.depth("BTCUSD").asks).toHaveLength(0);
    expect(engine.balance(seller)).toMatchObject({ reserved: "101", positionMargin: "102" });
    engine.reconcile();
});

it("does not match before successful reservation or charge for a retry", () => {
    const engine = setup();
    const btc = limit(buyer, "buy", "800");
    const initial = engine.apply(btc, 2);
    expect(engine.apply(btc, 3)).toEqual(initial);
    expect(engine.apply({ ...btc, commandId: createId() }, 3)[0]?.data).toMatchObject({
        code: "DUPLICATE_ORDER",
    });
    const eth = limit(buyer, "buy", "700");
    eth.data.marketId = "ETHUSD";
    expect(engine.apply(eth, 3)[0]?.data).toMatchObject({ code: "INSUFFICIENT_MARGIN" });
    expect(engine.depth("ETHUSD").bids).toHaveLength(0);
    expect(engine.apply(limit(seller, "sell", "800", "2"), 4)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    expect(engine.depth("BTCUSD").bids[0]?.quantity).toBe(parseDecimal("1"));
    engine.reconcile();
});

it("preserves collateral across partial fills and a taker-to-maker switch", () => {
    const engine = setup();
    engine.apply(limit(buyer, "buy", "100", "0.001"), 2);
    const crossing = engine.apply(limit(seller, "sell", "99.9", "0.003", 3), 3);
    expect(finalOrder(crossing).status).toBe("partially_filled");
    engine.apply(limit(buyer, "buy", "100", "0.001"), 4);
    engine.apply(limit(other, "buy", "100", "0.001"), 5);
    expect(engine.balance(seller)).toMatchObject({
        reserved: "0",
        positionMargin: "0.099933333333333334",
    });
    engine.reconcile();
});

it("rejects invalid increments, excessive leverage and stale market orders", () => {
    const engine = setup();
    for (const request of [
        limit(buyer, "buy", "10.01"),
        limit(buyer, "buy", "10", "0.0001"),
        limit(buyer, "buy", "10", "1", 11),
    ]) {
        expect(engine.apply(request, 2)[0]?.data).toMatchObject({ code: "INVALID_REQUEST" });
    }
    expect(engine.apply(market(buyer, "buy", "1"), 6000)[0]?.data).toMatchObject({
        code: "STALE_PRICE",
    });
    expect(engine.depth("BTCUSD").sequence).toBe(0);
});

it.skipIf(!process.env.TEST_REDIS)(
    "settles orders through Redis and replays the complete session",
    async () => {
        const namespace = createId();
        const api = new ExchangeStreams(namespace);
        const ask = limit(seller, "sell", "100");
        const bid = limit(buyer, "buy", "101");
        ask.expiresAt = bid.expiresAt = Date.now() + 60000;
        try {
            const now = Date.now();
            const mark: EngineCommand = {
                ...headers(),
                receivedAt: now,
                type: "price.update",
                data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: now },
            };
            for (const input of [credit(seller), credit(buyer), mark, ask, bid])
                await api.submit(input);
            for (let attempt = 0; attempt < 2; attempt++) {
                const controller = new AbortController();
                const runner = new EngineRunner(new ExchangeStreams(namespace), true);
                const task = runner.run(controller.signal);
                try {
                    await expect.poll(() => runner.health.commands).toBe(5);
                    const response = await api.request(bid);
                    expect(trades(response)).toHaveLength(1);
                    expect(finalOrder(response).status).toBe("filled");
                } finally {
                    controller.abort();
                    await task;
                }
            }
            await api.createGroup("audit");
            expect(await api.readEvents("audit", "reader")).toHaveLength(5);
        } finally {
            api.close();
        }
    },
);

it("normalizes UUIDs consistently with the database", () => {
    const engine = setup();
    const ask = limit(seller, "sell", "100");
    engine.apply(ask, 2);
    const buy = limit(seller.toUpperCase(), "buy", "100");
    expect(engine.apply(buy, 3)[0]?.data).toMatchObject({ code: "SELF_TRADE" });
});

it("conserves executed plus resting quantities across repeated sweeps", () => {
    const engine = setup();
    let bought = 0n;
    let sold = 0n;
    let executed = 0n;
    const tradeIds = new Set<string>();
    for (let i = 1; i <= 180; i++) {
        const buy = i % 3 !== 0;
        const lots = BigInt(1 + (i % 8));
        const quantity = "0.00" + lots;
        const price = String(98 + ((i * 7) % 5));
        const response = engine.apply(
            limit(buy ? buyer : seller, buy ? "buy" : "sell", price, quantity, 7),
            2 + i,
        );
        if (buy) bought += parseDecimal(quantity);
        else sold += parseDecimal(quantity);
        for (const fill of trades(response)) {
            expect(tradeIds.has(fill.tradeId)).toBe(false);
            tradeIds.add(fill.tradeId);
            executed += parseDecimal(fill.quantity);
        }
        const { asks, bids } = engine.depth("BTCUSD");
        expect(bids.reduce((sum, level) => sum + level.quantity, executed)).toBe(bought);
        expect(asks.reduce((sum, level) => sum + level.quantity, executed)).toBe(sold);
        if (asks[0] && bids[0]) expect(bids[0].price).toBeLessThan(asks[0].price);
    }
    expect(executed).toBeGreaterThan(0n);
    engine.reconcile();
});

function positionUpdates(events: EngineEvent[], id: string) {
    return events
        .filter((event) => event.type === "position.updated")
        .map((event) => event.data)
        .filter((data) => data.accountId === id);
}

it("increases, reduces and reverses both sides with separate position lifetimes", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "2", 2), 2);
    engine.apply(limit(buyer, "buy", "100", "2", 2), 3);
    engine.apply(limit(seller, "sell", "130", "1", 5), 4);
    engine.apply(limit(buyer, "buy", "130", "1", 5), 5);
    expect(engine.position(buyer, "BTCUSD")).toMatchObject({
        direction: "long",
        quantity: "3",
        entryPrice: "110",
        margin: "126",
        unrealizedPnl: "-30",
    });
    expect(engine.position(seller, "BTCUSD")).toMatchObject({
        direction: "short",
        unrealizedPnl: "30",
    });
    engine.apply(limit(seller, "buy", "125"), 6);
    engine.apply(limit(buyer, "sell", "125"), 7);
    expect(engine.position(buyer, "BTCUSD")).toMatchObject({
        quantity: "2",
        entryPrice: "110",
        margin: "84",
        realizedPnl: "15",
    });
    expect(engine.balance(buyer).available).toBe("931");
    expect(engine.balance(seller).available).toBe("901");
    engine.apply(limit(seller, "buy", "90", "3", 3), 8);
    const reverse = limit(buyer, "sell", "90", "3", 2);
    const events = engine.apply(reverse, 9);
    expect(positionUpdates(events, buyer)).toMatchObject([
        { direction: "long", quantity: "0", margin: "0", realizedPnl: "-25", unrealizedPnl: "0" },
        {
            direction: "short",
            quantity: "1",
            entryPrice: "90",
            margin: "45",
            realizedPnl: "0",
            unrealizedPnl: "-10",
        },
    ]);
    expect(positionUpdates(events, seller)).toMatchObject([
        { quantity: "0", realizedPnl: "25" },
        { direction: "long", margin: "30" },
    ]);
    expect(engine.apply(reverse, 10)).toEqual(events);
    expect(engine.balance(buyer).available).toBe("930");
    expect(engine.balance(seller).available).toBe("995");
    engine.reconcile();
});

it("closes with no free balance and releases every last margin unit", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "10"), 2);
    engine.apply(limit(buyer, "buy", "100", "10"), 3);
    engine.apply(limit(other, "buy", "90", "10"), 4);
    const close = engine.apply(limit(buyer, "sell", "90", "10"), 5);
    expect(positionUpdates(close, buyer)).toMatchObject([{ quantity: "0", realizedPnl: "-100" }]);
    expect(engine.position(buyer, "BTCUSD")).toBeUndefined();
    expect(engine.balance(buyer)).toMatchObject({
        available: "900",
        positionMargin: "0",
        reserved: "0",
    });
    engine.reconcile();
});

it("revalues only the marked market and never spends unrealized gains", () => {
    const engine = setup();
    for (const marketId of ["BTCUSD", "ETHUSD"] as const) {
        for (const order of [limit(seller, "sell", "100"), limit(buyer, "buy", "100")]) {
            order.data.marketId = marketId;
            engine.apply(order, 2);
        }
    }
    const mark: EngineCommand = {
        ...headers(),
        type: "price.update",
        data: { marketId: "ETHUSD", markPrice: "113.25", indexPrice: "115", sourceTime: 3 },
    };
    const updates = engine.apply(mark, 3);
    expect(positionUpdates(updates, buyer)).toEqual([
        expect.objectContaining({ marketId: "ETHUSD", unrealizedPnl: "13.25" }),
    ]);
    expect(positionUpdates(updates, seller)[0]?.unrealizedPnl).toBe("-13.25");
    expect(engine.position(buyer, "BTCUSD")?.unrealizedPnl).toBe("0");
    expect(engine.balance(buyer).available).toBe("800");
    expect(engine.apply({ ...mark, commandId: createId() }, 4)[0]?.data).toMatchObject({
        code: "STALE_PRICE",
    });
    engine.reconcile();
});

it("rejects an insolvent sweep without settling earlier fills or consuming holds", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "100", 10), 2);
    engine.apply(limit(buyer, "buy", "100", "100", 10), 3);
    engine.apply(limit(other, "buy", "100", "1", 10), 4);
    engine.apply(limit(other, "buy", "80", "99", 10), 5);
    const depth = engine.depth("BTCUSD");
    const before = engine.balance(other);
    expect(engine.apply(limit(buyer, "sell", "80", "100"), 6)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    expect(engine.depth("BTCUSD")).toEqual(depth);
    expect(engine.balance(other)).toEqual(before);
    expect(engine.position(other, "BTCUSD")).toBeUndefined();
    expect(engine.position(buyer, "BTCUSD")?.quantity).toBe("100");
    engine.reconcile();
});

it("preserves fractional entry through reductions and settles the final rounding remainder", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "0.001"), 2);
    engine.apply(limit(seller, "sell", "101", "0.002"), 3);
    engine.apply(limit(buyer, "buy", "101", "0.003"), 4);
    const entry = "100.666666666666666667";
    expect(engine.position(buyer, "BTCUSD")?.entryPrice).toBe(entry);
    engine.apply(limit(other, "buy", "101", "0.003"), 5);
    engine.apply(limit(buyer, "sell", "101", "0.001"), 6);
    expect(engine.position(buyer, "BTCUSD")?.entryPrice).toBe(entry);
    const closed = engine.apply(limit(buyer, "sell", "101", "0.002"), 7);
    expect(positionUpdates(closed, buyer)[0]?.realizedPnl).toBe("0.001");
    expect(engine.balance(buyer).available).toBe("1000.001");
    engine.reconcile();
});

it("rejects a resting bid that could not cover the short loss at its limit", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "10", 10), 2);
    engine.apply(limit(buyer, "buy", "100", "10", 10), 3);
    const result = engine.apply(limit(seller, "buy", "300", "10", 10), 4);
    expect(result[0]?.data).toMatchObject({ code: "INSUFFICIENT_MARGIN" });
    expect(engine.depth("BTCUSD").bids).toEqual([]);
    expect(engine.balance(seller)).toMatchObject({ available: "900", reserved: "0" });
    engine.reconcile();
});

it("keeps execution prices independent of the mark and reports each fill in sequence", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "101"), 2);
    engine.apply(limit(other, "sell", "102"), 3);
    const fills = engine.apply(limit(buyer, "buy", "102", "2"), 4);
    const ticks = fills.filter((event) => event.type === "ticker.updated");
    expect(ticks.map((event) => event.data.lastPrice)).toEqual(["101", "102"]);
    const result = engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: "105", indexPrice: "104", sourceTime: 5 },
        },
        6,
    );
    expect(result[1]).toMatchObject({
        type: "ticker.updated",
        data: {
            markPrice: "105",
            indexPrice: "104",
            sourceTime: 5,
            lastPrice: "102",
            lastTradeTime: 4,
        },
    });
});

it("rejects delayed prices and queued market orders until a fresh mark arrives", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100"), 2);
    const stale = engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: "105", indexPrice: "104", sourceTime: 2 },
        },
        6000,
    );
    expect(stale[0]?.data).toMatchObject({ code: "STALE_PRICE" });
    const delayed = market(buyer, "buy", "1");
    expect(engine.apply(delayed, 6001)[0]?.data).toMatchObject({ code: "STALE_PRICE" });
    expect(engine.depth("BTCUSD").asks).toHaveLength(1);
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: 6002 },
        },
        6002,
    );
    expect(engine.apply(delayed, 6003)[0]?.data).toMatchObject({ code: "STALE_PRICE" });
    expect(trades(engine.apply(market(buyer, "buy", "1"), 6004))).toHaveLength(1);
});

function updateMark(engine: Engine, price: string, now: number) {
    engine.apply(
        {
            ...headers(),
            type: "price.update",
            data: { marketId: "BTCUSD", markPrice: price, indexPrice: price, sourceTime: now },
        },
        now,
    );
}

it("uses isolated equity and the first unsafe tick on both sides", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "1", 10), 2);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 3);
    expect(engine.risk(buyer, "BTCUSD")).toEqual({
        equity: "10",
        maintenanceMargin: "0.5",
        liquidationPrice: "90.4",
        bankruptcyPrice: "90",
        unsafe: false,
    });
    expect(engine.risk(seller, "BTCUSD")).toMatchObject({
        liquidationPrice: "109.5",
        bankruptcyPrice: "110",
        unsafe: false,
    });
    updateMark(engine, "109.4", 4);
    expect(engine.risk(seller, "BTCUSD")?.unsafe).toBe(false);
    updateMark(engine, "109.5", 5);
    expect(engine.risk(seller, "BTCUSD")?.unsafe).toBe(true);
    updateMark(engine, "90.5", 6);
    expect(engine.risk(buyer, "BTCUSD")?.unsafe).toBe(false);
    updateMark(engine, "90.4", 7);
    expect(engine.risk(buyer, "BTCUSD")).toMatchObject({ unsafe: true, equity: "0.4" });
    expect(engine.apply(limit(buyer, "buy", "90"), 8)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    engine.apply(limit(other, "buy", "90.4"), 9);
    expect(trades(engine.apply(limit(buyer, "sell", "90.4"), 10))).toHaveLength(1);
    expect(engine.risk(buyer, "BTCUSD")).toBeUndefined();
    expect(engine.balance(buyer).available).toBe("990.4");
    engine.reconcile();
});

it("never funds an isolated loss from spare wallet collateral", () => {
    const engine = setup();
    engine.apply(limit(seller, "sell", "100", "1", 10), 2);
    engine.apply(limit(buyer, "buy", "100", "1", 10), 3);
    engine.apply(limit(other, "buy", "89"), 4);
    const before = engine.balance(buyer);
    expect(engine.apply(limit(buyer, "sell", "89"), 5)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    expect(engine.balance(buyer)).toEqual(before);
    expect(engine.depth("BTCUSD").bids).toHaveLength(1);
    engine.reconcile();
});

it("requires fresh marks even for limits but always permits owner cancellation", () => {
    const engine = setup();
    const order = limit(buyer, "buy", "100");
    order.data.marketId = "SOLUSD";
    expect(engine.apply(order, 2)[0]?.data).toMatchObject({ code: "STALE_PRICE" });
    const resting = finalOrder(engine.apply(limit(buyer, "buy", "100"), 5001));
    expect(engine.apply(limit(seller, "sell", "100"), 5002)[0]?.data).toMatchObject({
        code: "STALE_PRICE",
    });
    expect(finalOrder(engine.apply(cancel(buyer, resting.orderId), 5003)).status).toBe("cancelled");
    expect(engine.balance(buyer).available).toBe("1000");
    engine.reconcile();
});

it("caps cumulative resting and filled exposure and frees capacity on cancellation", () => {
    const engine = setup();
    for (const id of [buyer, seller]) engine.apply(credit(id, "4000000"), 2);
    updateMark(engine, "20000", 3);
    const first = finalOrder(engine.apply(limit(buyer, "buy", "20000", "50"), 4));
    const second = finalOrder(engine.apply(limit(buyer, "buy", "20000", "50"), 5));
    expect(first.status).toBe("open");
    expect(engine.apply(limit(buyer, "buy", "20000", "0.001"), 6)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    engine.apply(limit(seller, "sell", "20000", "25"), 7);
    expect(engine.apply(limit(buyer, "buy", "20000", "0.001"), 8)[0]?.data).toMatchObject({
        code: "INSUFFICIENT_MARGIN",
    });
    engine.apply(cancel(buyer, second.orderId), 9);
    expect(finalOrder(engine.apply(limit(buyer, "buy", "20000", "50"), 10)).status).toBe("open");
    engine.reconcile();
});

it("checks order size and actual execution notional before a sweep", () => {
    const engine = setup();
    for (const id of [buyer, seller]) engine.apply(credit(id, "4000000"), 2);
    updateMark(engine, "10000", 3);
    for (const request of [
        limit(buyer, "buy", "10000", "100.001"),
        limit(buyer, "buy", "10000.1", "100"),
    ]) {
        expect(engine.apply(request, 4)[0]?.data).toMatchObject({ code: "INVALID_REQUEST" });
    }
    engine.apply(limit(buyer, "buy", "10001", "50"), 5);
    engine.apply(limit(buyer, "buy", "10000", "50"), 6);
    expect(engine.apply(limit(seller, "sell", "10000", "100"), 7)[0]?.data).toMatchObject({
        code: "INVALID_REQUEST",
    });
    expect(engine.depth("BTCUSD").bids).toHaveLength(2);
    engine.reconcile();
});

it("rechecks resting maker risk after a price move and preserves the book on rejection", () => {
    const engine = setup();
    const resting = finalOrder(engine.apply(limit(seller, "sell", "100", "1", 10), 2));
    updateMark(engine, "110", 3);
    const before = engine.balance(seller);
    const result = engine.apply(limit(buyer, "buy", "100"), 4);
    expect(result[0]?.data).toMatchObject({ code: "INSUFFICIENT_MARGIN" });
    expect(engine.position(buyer, "BTCUSD")).toBeUndefined();
    expect(engine.balance(seller)).toEqual(before);
    expect(engine.depth("BTCUSD").asks).toHaveLength(1);
    engine.apply(cancel(seller, resting.orderId), 5);
    expect(engine.balance(seller).available).toBe("1000");
    engine.reconcile();
});

it("uses the maintenance bracket at the trigger price across tier boundaries", () => {
    const engine = setup();
    for (const id of [buyer, seller]) engine.apply(credit(id, "10000"), 2);
    updateMark(engine, "51000", 3);
    engine.apply(limit(seller, "sell", "51000", "1", 10), 4);
    engine.apply(limit(buyer, "buy", "51000", "1", 10), 5);
    expect(engine.risk(buyer, "BTCUSD")).toMatchObject({
        maintenanceMargin: "260",
        liquidationPrice: "46130.6",
        bankruptcyPrice: "45900",
    });
    updateMark(engine, "46130.7", 6);
    expect(engine.risk(buyer, "BTCUSD")?.unsafe).toBe(false);
    updateMark(engine, "46130.6", 7);
    expect(engine.risk(buyer, "BTCUSD")?.unsafe).toBe(true);
});
