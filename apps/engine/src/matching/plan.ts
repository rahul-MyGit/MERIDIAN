import type { OrderRequest } from "@meridian/types";
import type { OrderBook, RestingOrder } from "../orderbook";

interface Match {
    maker: RestingOrder;
    quantity: bigint;
}

// Market orders use a fresh reference price. Compare by cross multiplication
// so that rounding never permits an execution beyond the requested bound.
export function planMatch(
    book: OrderBook,
    accountId: string,
    request: OrderRequest,
    quantity: bigint,
    reference: bigint,
) {
    const buying = request.side === "buy";
    const tolerance = request.type === "market" ? BigInt(request.slippageBps) : 0n;
    const bound = reference * (buying ? 10000n + tolerance : 10000n - tolerance);
    const matches: Match[] = [];
    let remaining = quantity;
    let selfTrade = false;

    for (const maker of book.resting(buying ? "sell" : "buy")) {
        if (buying ? maker.price * 10000n > bound : maker.price * 10000n < bound) break;
        if (maker.accountId === accountId) {
            selfTrade = true;
            break;
        }
        const traded = remaining < maker.remaining ? remaining : maker.remaining;
        matches.push({ maker, quantity: traded });
        remaining -= traded;
        if (!remaining) break;
    }
    const rest = request.type === "limit" && remaining > 0n && !selfTrade;
    return { matches, remaining, rest, selfTrade };
}
