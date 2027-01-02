import { deficit } from "./liquidation/deficit";
import { divide, formatDecimal, parseDecimal, scale, toSteps } from "@meridian/math";
import type { MarketId, OrderRequest, Order } from "@meridian/types";
import type { OpenPosition } from "./positions";

// Provisional paper limits. All notional and margin amounts are fixed-point USD.
export const maxOrderNotional = 1_000_000n * scale;
const maxExposure = 2_000_000n * scale;
export const markets = {
    BTCUSD: {
        tick: parseDecimal("0.1"),
        lot: parseDecimal("0.001"),
        maxQuantity: 100n * scale,
        maxLeverage: 10,
    },
    ETHUSD: {
        tick: parseDecimal("0.01"),
        lot: parseDecimal("0.01"),
        maxQuantity: 1000n * scale,
        maxLeverage: 10,
    },
    SOLUSD: {
        tick: parseDecimal("0.001"),
        lot: parseDecimal("0.1"),
        maxQuantity: 10000n * scale,
        maxLeverage: 10,
    },
};

export function maintenance(value: bigint) {
    // Apply each rate only to the portion in its bracket, then round once.
    const first = 50_000n * scale;
    const second = 250_000n * scale;
    let weighted = value * 50n;
    if (value > first) weighted += (value - first) * 50n;
    if (value > second) weighted += (value - second) * 100n;
    return divide(weighted, 10000n, "ceil");
}

export function assess(position: OpenPosition, mark: bigint) {
    const value = divide(mark * position.quantity, scale, "nearest");
    const pnl = position.direction === "long" ? value - position.cost : position.cost - value;
    const equity = position.margin + pnl;
    const required = maintenance(value);
    return { equity, required, unsafe: equity <= required };
}

// Search the price grid for the first unsafe tick when moving against the
// position. This uses the same bracket and rounding rules as the live check.
export function thresholds(position: OpenPosition) {
    const tick = markets[position.marketId].tick;
    const long = position.direction === "long";
    const basis = long ? position.cost - position.margin : position.cost + position.margin;
    const bankruptcy =
        basis <= 0n ? 0n : divide(basis * scale, position.quantity * tick, long ? "floor" : "ceil");
    let low = 0n;
    // Funding can reduce margin enough for a long to be unsafe even at entry.
    let high = long
        ? divide(2n * position.cost * scale, position.quantity * tick, "ceil") + 1n
        : bankruptcy + 1n;
    while (low + 1n < high) {
        const mid = (low + high) / 2n;
        if (assess(position, mid * tick).unsafe === long) low = mid;
        else high = mid;
    }
    return { liquidationPrice: (long ? low : high) * tick, bankruptcyPrice: bankruptcy * tick };
}

export function riskSnapshot(position: OpenPosition, mark: bigint) {
    const { equity, required, unsafe } = assess(position, mark);
    const { liquidationPrice, bankruptcyPrice } = thresholds(position);
    return {
        equity: formatDecimal(equity),
        maintenanceMargin: formatDecimal(required),
        unsafe,
        liquidationPrice: formatDecimal(liquidationPrice),
        bankruptcyPrice: formatDecimal(bankruptcyPrice),
    };
}

export class RiskManager {
    private readonly resting = new Map<string, bigint>();

    adjust(accountId: string, marketId: MarketId, side: Order["side"], quantity: bigint) {
        const key = accountId + "/" + marketId + "/" + side;
        const next = (this.resting.get(key) ?? 0n) + quantity;
        if (next < 0n) throw new Error("Negative resting exposure");
        if (next) this.resting.set(key, next);
        else this.resting.delete(key);
    }

    validate(request: OrderRequest) {
        const rules = markets[request.marketId];
        const quantity = parseDecimal(request.quantity);
        if (quantity < rules.lot || quantity > rules.maxQuantity)
            throw new RangeError("Quantity outside market limits");
        toSteps(quantity, rules.lot);
        if (request.leverage > rules.maxLeverage)
            throw new RangeError("Leverage exceeds market limit");
        const limit = request.type === "limit" ? parseDecimal(request.price) : undefined;
        if (limit !== undefined) toSteps(limit, rules.tick);
        return { quantity, limit };
    }

    checkOrder(
        accountId: string,
        request: OrderRequest,
        current: OpenPosition | undefined,
        quantity: bigint,
        mark: bigint,
    ) {
        const { marketId, side } = request;
        const sameSide = current?.direction === (side === "buy" ? "long" : "short");
        const size = current?.quantity ?? 0n;
        const pending = this.resting.get(accountId + "/" + marketId + "/" + side) ?? 0n;
        const reducing = !sameSide && pending + quantity <= size;
        if (reducing) return;
        if (current && assess(current, mark).unsafe) return "Position below maintenance";
        const projected = pending + quantity + (sameSide ? size : -size);
        if (projected * mark > maxExposure * scale) return "Market exposure exceeds limit";
    }
}

export function checkFill(
    current: OpenPosition | undefined,
    next: OpenPosition | undefined,
    mark: bigint,
    released: bigint,
    pnl: bigint,
) {
    if (deficit(released, pnl) > 0n) return "Loss exceeds isolated margin";
    if (!next) return;
    if (current && next.direction === current.direction && next.quantity < current.quantity) return;
    if (current && assess(current, mark).unsafe) return "Position below maintenance";
    if (next.quantity * mark > maxExposure * scale) return "Market exposure exceeds limit";
    if (assess(next, mark).unsafe) return "Insufficient isolated margin at mark";
}
