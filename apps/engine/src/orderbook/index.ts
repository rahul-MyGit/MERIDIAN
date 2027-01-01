import { OrderedMap } from "js-sdsl";
import type { MarketId, Order } from "@meridian/types";

type Side = Order["side"];
export interface RestingOrder {
    orderId: string;
    accountId: string;
    marketId: MarketId;
    clientOrderId: string;
    createdAt: number;
    side: Side;
    price: bigint;
    quantity: bigint;
    remaining: bigint;
    leverage: number;
}

interface Level {
    volume: bigint;
    orders: Map<string, RestingOrder>;
}

function ascending(a: bigint, b: bigint) {
    return a === b ? 0 : a < b ? -1 : 1;
}

export class OrderBook {
    private readonly levels = {
        buy: new OrderedMap<bigint, Level>([], (a, b) => ascending(b, a)),
        sell: new OrderedMap<bigint, Level>([], ascending),
    };
    private readonly orders = new Map<string, RestingOrder>();
    private readonly accountOrders = new Map<string, Set<string>>();
    private sequence = 0;

    constructor(readonly marketId: MarketId) {}

    best(side: Side) {
        return this.levels[side].front()?.[0];
    }

    get spread() {
        const bid = this.best("buy");
        const ask = this.best("sell");
        return bid === undefined || ask === undefined ? undefined : ask - bid;
    }

    lookup(id: string) {
        const order = this.orders.get(id);
        return order && { ...order };
    }

    forAccount(accountId: string) {
        const ids = this.accountOrders.get(accountId);
        return ids ? Array.from(ids, (id) => ({ ...this.orders.get(id)! })) : [];
    }

    // Plan the entire match before mutating the tree. Map iteration preserves FIFO within a level.
    *resting(side: Side) {
        for (const [, level] of this.levels[side]) {
            for (const order of level.orders.values()) yield { ...order };
        }
    }

    insert(input: RestingOrder) {
        const { side, price, remaining, orderId } = input;
        if (
            input.marketId !== this.marketId ||
            this.orders.has(orderId) ||
            price <= 0n ||
            remaining <= 0n ||
            remaining > input.quantity
        ) {
            throw new Error("Invalid resting order");
        }
        const opposite = this.best(side === "buy" ? "sell" : "buy");
        if (opposite !== undefined && (side === "buy" ? price >= opposite : price <= opposite))
            throw new Error("Cannot rest a crossing order");

        const levels = this.levels[side];
        let level = levels.getElementByKey(price);
        if (!level) {
            level = { volume: 0n, orders: new Map() };
            levels.setElement(price, level);
        }
        const order = { ...input };
        level.orders.set(orderId, order);
        this.orders.set(orderId, order);
        let ids = this.accountOrders.get(order.accountId);
        if (!ids) {
            ids = new Set();
            this.accountOrders.set(order.accountId, ids);
        }
        ids.add(orderId);
        level.volume += remaining;
        return this.delta(side, price, level.volume);
    }

    reduce(orderId: string, quantity: bigint) {
        const order = this.orders.get(orderId);
        if (!order || quantity <= 0n || quantity > order.remaining)
            throw new Error("Invalid reduction");
        const { side, price } = order;
        const levels = this.levels[side];
        const level = levels.getElementByKey(price);
        if (!level) throw new Error("Missing price level");
        order.remaining -= quantity;
        level.volume -= quantity;
        if (!order.remaining) {
            level.orders.delete(orderId);
            this.orders.delete(orderId);
            const ids = this.accountOrders.get(order.accountId)!;
            ids.delete(orderId);
            if (!ids.size) this.accountOrders.delete(order.accountId);
            if (!level.orders.size) levels.eraseElementByKey(price);
        }
        return this.delta(side, price, level.volume);
    }

    cancel(orderId: string) {
        const order = this.orders.get(orderId);
        if (!order) throw new Error("Unknown order");
        return this.reduce(orderId, order.remaining);
    }

    snapshot() {
        const depth = (side: Side) =>
            Array.from(this.levels[side], ([price, level]) => ({ price, quantity: level.volume }));
        return {
            marketId: this.marketId,
            sequence: this.sequence,
            bids: depth("buy"),
            asks: depth("sell"),
        };
    }

    private delta(side: Side, price: bigint, quantity: bigint) {
        return { marketId: this.marketId, sequence: ++this.sequence, side, price, quantity };
    }
}
