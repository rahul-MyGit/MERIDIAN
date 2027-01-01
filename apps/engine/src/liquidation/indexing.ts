import { OrderedMap } from "js-sdsl";
import type { MarketId } from "@meridian/types";
import type { OpenPosition } from "../positions";
import { assess, markets, thresholds } from "../risk";

function levels(descending: boolean) {
    const sign = descending ? -1 : 1;
    return new OrderedMap<bigint, Set<string>>([], (a, b) => (a === b ? 0 : a < b ? -sign : sign));
}

export class LiquidationIndex {
    private readonly markets = new Map<
        MarketId,
        { long: ReturnType<typeof levels>; short: ReturnType<typeof levels> }
    >();
    private readonly prices = new WeakMap<OpenPosition, bigint>();

    replace(previous: OpenPosition | undefined, next: OpenPosition | undefined) {
        if (previous) {
            const tree = this.markets.get(previous.marketId)![previous.direction];
            const trigger = this.prices.get(previous)!;
            const accounts = tree.getElementByKey(trigger)!;
            accounts.delete(previous.accountId);
            if (!accounts.size) tree.eraseElementByKey(trigger);
        }
        if (!next) return;
        let index = this.markets.get(next.marketId);
        if (!index) {
            index = { long: levels(true), short: levels(false) };
            this.markets.set(next.marketId, index);
        }
        const tree = index[next.direction];
        const { liquidationPrice } = thresholds(next);
        this.prices.set(next, liquidationPrice);
        let accounts = tree.getElementByKey(liquidationPrice);
        if (!accounts) {
            accounts = new Set();
            tree.setElement(liquidationPrice, accounts);
        }
        accounts.add(next.accountId);
    }

    unsafe(
        marketId: MarketId,
        mark: bigint,
        lookup: (accountId: string) => OpenPosition | undefined,
    ) {
        const index = this.markets.get(marketId);
        const result = new Set<string>();
        if (!index) return result;
        // Marks may fall between tradable ticks. Include the adjacent bucket,
        // then confirm against exact equity before cancelling anything.
        const { tick } = markets[marketId];
        for (const direction of ["long", "short"] as const) {
            for (const [trigger, accounts] of index[direction]) {
                if (direction === "long" ? trigger + tick <= mark : trigger - tick >= mark) break;
                for (const id of accounts) {
                    const state = lookup(id);
                    if (state && assess(state, mark).unsafe) result.add(id);
                }
            }
        }
        return result;
    }
}
