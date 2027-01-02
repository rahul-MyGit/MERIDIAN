import { LiquidationIndex } from "./liquidation/indexing";
import { divide, formatDecimal, notional } from "@meridian/math";
import { position, type MarketId, type Order, type Position } from "@meridian/types";
import type { Change } from "./events";

export interface OpenPosition {
    accountId: string;
    marketId: MarketId;
    direction: Position["direction"];
    quantity: bigint;
    cost: bigint;
    entryCost: bigint;
    entryQuantity: bigint;
    margin: bigint;
    realized: bigint;
}

function snapshot(state: OpenPosition, mark?: bigint): Position {
    const { accountId, marketId, direction, quantity, cost, margin, realized } = state;
    const change = mark ? notional({ price: mark, quantity }) - cost : 0n;
    const result = position.safeParse({
        accountId,
        marketId,
        direction,
        quantity: formatDecimal(quantity),
        entryPrice: formatDecimal(divide(state.entryCost, state.entryQuantity, "nearest")),
        margin: formatDecimal(margin),
        realizedPnl: formatDecimal(realized),
        unrealizedPnl: formatDecimal(direction === "long" ? change : -change),
    });
    if (!result.success) throw new RangeError("Position exceeds supported precision");
    return result.data;
}

export function closingQuantity(
    current: OpenPosition | undefined,
    side: Order["side"],
    quantity: bigint,
) {
    if (!current || (current.direction === "long") === (side === "buy")) return 0n;
    return current.quantity < quantity ? current.quantity : quantity;
}

// Keep the remaining cost basis instead of multiplying a rounded entry by size.
export function planPosition(
    current: OpenPosition | undefined,
    fill: {
        accountId: string;
        marketId: MarketId;
        side: Order["side"];
        price: bigint;
        quantity: bigint;
    },
    openingMargin: bigint,
    mark?: bigint,
) {
    const { accountId, marketId, side, price, quantity } = fill;
    const closed = closingQuantity(current, side, quantity);
    const updates: Position[] = [];
    let next = current;
    let released = 0n;
    let pnl = 0n;
    if (current && closed) {
        const basis = divide(current.cost * closed, current.quantity, "nearest");
        const proceeds = notional({ price, quantity: closed });
        pnl = current.direction === "long" ? proceeds - basis : basis - proceeds;
        released = divide(current.margin * closed, current.quantity, "floor");
        const realized = current.realized + pnl;
        if (current.quantity === closed) {
            updates.push({ ...snapshot({ ...current, realized }), quantity: "0", margin: "0" });
            next = undefined;
        } else {
            next = {
                ...current,
                quantity: current.quantity - closed,
                cost: current.cost - basis,
                margin: current.margin - released,
                realized,
            };
        }
    }
    const opened = quantity - closed;
    if (opened) {
        // Keep the average unchanged through reductions. Reweight only
        // when adding size, before rounding the displayed entry price.
        const retainedCost = next
            ? divide(next.entryCost * next.quantity, next.entryQuantity, "nearest")
            : 0n;
        const size = (next?.quantity ?? 0n) + opened;
        next = {
            accountId,
            marketId,
            direction: side === "buy" ? "long" : "short",
            quantity: size,
            entryCost: retainedCost + price * opened,
            entryQuantity: size,
            cost: (next?.cost ?? 0n) + notional({ price, quantity: opened }),
            margin: (next?.margin ?? 0n) + openingMargin,
            realized: next?.realized ?? 0n,
        };
    }
    if (next) updates.push(snapshot(next, mark));
    return { next, updates, released, pnl };
}

export class PositionManager {
    readonly liquidationIndex = new LiquidationIndex();
    private readonly markets = new Map<MarketId, Map<string, OpenPosition>>();

    get(accountId: string, marketId: MarketId) {
        return this.markets.get(marketId)?.get(accountId);
    }

    open(marketId: MarketId) {
        return Array.from(this.markets.get(marketId)?.values() ?? []);
    }

    read(accountId: string, marketId: MarketId, mark?: bigint) {
        const state = this.get(accountId, marketId);
        return state && snapshot(state, mark);
    }

    apply(accountId: string, marketId: MarketId, next: OpenPosition | undefined) {
        let positions = this.markets.get(marketId);
        if (!positions) {
            positions = new Map();
            this.markets.set(marketId, positions);
        }
        this.liquidationIndex.replace(positions.get(accountId), next);
        if (next) positions.set(accountId, next);
        else positions.delete(accountId);
    }

    revalue(marketId: MarketId, mark: bigint): Change[] {
        const updates: Change[] = [];
        for (const state of this.markets.get(marketId)?.values() ?? []) {
            updates.push({ type: "position.updated", data: snapshot(state, mark) });
        }
        return updates;
    }

    collateral() {
        let clearing = 0n;
        const totals = new Map<string, bigint>();
        for (const positions of this.markets.values()) {
            let net = 0n;
            for (const { accountId, margin, direction, quantity, cost } of positions.values()) {
                const sign = direction === "long" ? 1n : -1n;
                net += sign * quantity;
                clearing -= sign * cost;
                totals.set(accountId, (totals.get(accountId) ?? 0n) + margin);
            }
            if (net !== 0n) throw new Error("Unbalanced market exposure");
        }
        return { margins: totals, clearing };
    }
}
