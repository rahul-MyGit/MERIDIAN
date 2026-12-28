import { marketId as markets } from "@meridian/types";
import { expect, it } from "vitest";
import { OrderBook, type RestingOrder } from "./src/orderbook";
import { Engine } from "./src/engine";

function limit(orderId: string, price: bigint, side: RestingOrder["side"] = "buy"): RestingOrder {
    return {
        orderId,
        side,
        price,
        accountId: "owner",
        clientOrderId: orderId,
        createdAt: 1,
        marketId: "BTCUSD",
        leverage: 1,
        quantity: 5n,
        remaining: 5n,
    };
}

it("initializes isolated market snapshots", () => {
    const engine = new Engine();
    for (const marketId of markets.options)
        expect(engine.depth(marketId)).toEqual({ marketId, sequence: 0, bids: [], asks: [] });
});

it("keeps price priority and FIFO after partial reductions and cancellations", () => {
    const book = new OrderBook("BTCUSD");
    for (const order of [
        limit("a", 10n),
        limit("b", 11n),
        limit("c", 11n),
        limit("d", 11n),
        limit("e", 15n, "sell"),
        limit("f", 14n, "sell"),
    ])
        book.insert(order);
    expect(book.spread).toBe(3n);
    expect(book.reduce("b", 2n)).toMatchObject({ sequence: 7, quantity: 13n });
    expect(book.cancel("c")).toMatchObject({ sequence: 8, quantity: 8n });
    expect([...book.resting("buy")].map((order) => order.orderId)).toEqual(["b", "d", "a"]);
    expect([...book.resting("sell")].map((order) => order.orderId)).toEqual(["f", "e"]);
    book.reduce("b", 3n);
    expect(book.lookup("b")).toBeUndefined();
    expect(book.cancel("d")).toMatchObject({ price: 11n, quantity: 0n });
    expect(book.best("buy")).toBe(10n);
    expect(book.snapshot().asks).toEqual([
        { price: 14n, quantity: 5n },
        { price: 15n, quantity: 5n },
    ]);
});

it("leaves the book unchanged on invalid mutations or external edits", () => {
    const book = new OrderBook("BTCUSD");
    const input = limit("a", 100n);
    book.insert(input);
    input.remaining = 0n;
    expect(() => book.insert(limit("a", 80n))).toThrow();
    expect(() => book.insert(limit("b", 99n, "sell"))).toThrow();
    expect(() => book.reduce("a", 6n)).toThrow();
    expect(() => book.insert({ ...limit("x", 90n), marketId: "ETHUSD" })).toThrow();
    expect(book.snapshot()).toMatchObject({ sequence: 1, bids: [{ price: 100n, quantity: 5n }] });
});

it("reconstructs all depth from absolute deltas", () => {
    const book = new OrderBook("BTCUSD");
    const levels = new Map<bigint, bigint>();
    for (let i = 1; i <= 300; i++) {
        const delta = book.insert(limit(String(i), 9007199254740993n + BigInt(i % 19)));
        levels.set(delta.price, delta.quantity);
    }
    for (let i = 1; i <= 300; i++) {
        const delta = book.cancel(String(i));
        if (delta.quantity) levels.set(delta.price, delta.quantity);
        else levels.delete(delta.price);
        const bids = book.snapshot().bids;
        expect(new Map(bids.map((entry) => [entry.price, entry.quantity]))).toEqual(levels);
        expect(bids.reduce((total, entry) => total + entry.quantity, 0n)).toBe(
            BigInt(300 - i) * 5n,
        );
    }
    expect(book.spread).toBeUndefined();
});
