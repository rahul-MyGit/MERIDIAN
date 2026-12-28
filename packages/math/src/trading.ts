import { divide, scale } from "./fixed";

type Direction = "long" | "short";

interface Trade {
    price: bigint;
    quantity: bigint;
}

function product({ price, quantity }: Trade): bigint {
    if (price <= 0n || quantity <= 0n) throw new RangeError("Price and quantity must be positive");
    return price * quantity;
}

export function notional(trade: Trade): bigint {
    return divide(product(trade), scale, "nearest");
}

// Round only after applying leverage or the rate, even for sub-unit notionals.
export function initialMargin(trade: Trade, leverage: bigint): bigint {
    if (leverage < 1n) throw new RangeError("Leverage must be at least one");
    return divide(product(trade), scale * leverage, "ceil");
}

export function maintenanceMargin(trade: Trade, rateBps: bigint): bigint {
    if (rateBps < 0n || rateBps > 10_000n) throw new RangeError("Invalid maintenance rate");
    return divide(product(trade) * rateBps, scale * 10_000n, "ceil");
}

export function averageEntryPrice(fills: readonly Trade[]): bigint {
    let cost = 0n;
    let quantity = 0n;
    for (const fill of fills) {
        cost += product(fill);
        quantity += fill.quantity;
    }
    if (quantity === 0n) throw new RangeError("At least one fill is required");
    return divide(cost, quantity, "nearest");
}

interface Position {
    direction: Direction;
    entryPrice: bigint;
    quantity: bigint;
}

function pnl(position: Position, price: bigint, quantity: bigint): bigint {
    if (
        price <= 0n ||
        position.entryPrice <= 0n ||
        quantity <= 0n ||
        quantity > position.quantity
    ) {
        throw new RangeError("Invalid position price or quantity");
    }
    const movement = price - position.entryPrice;
    const change = position.direction === "long" ? movement : -movement;
    return divide(change * quantity, scale, "nearest");
}

export function realizedPnl(position: Position, exitPrice: bigint, closedQuantity: bigint): bigint {
    return pnl(position, exitPrice, closedQuantity);
}

export function unrealizedPnl(position: Position, markPrice: bigint): bigint {
    return pnl(position, markPrice, position.quantity);
}
