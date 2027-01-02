import { loadFundingConfig } from "@meridian/config";
import { divide, formatDecimal, parseDecimal, scale } from "@meridian/math";
import type { EngineCommand } from "@meridian/shared-types";
import { maxPriceAgeMs, type MarketId, type PriceUpdate } from "@meridian/types";
import type { AccountManager } from "../accounts";
import { recordId, reject, type Change } from "../events";
import type { OpenPosition, PositionManager } from "../positions";
import { PremiumWindow } from "./premium";

type Settle = Extract<EngineCommand, { type: "funding.settle" }>;

// Round cumulative quantities on each side so splitting one position
// across accounts cannot change the total transferred.
function payments(positions: OpenPosition[], mark: bigint, rate: bigint) {
    const paying = rate > 0n ? "long" : "short";
    const magnitude = rate > 0n ? rate : -rate;
    const entries = [];
    for (const debit of [true, false]) {
        let quantity = 0n;
        let allocated = 0n;
        for (const position of positions) {
            if ((position.direction === paying) !== debit) continue;
            quantity += position.quantity;
            const amount = divide(quantity * mark * magnitude, scale * scale, "nearest");
            const delta = debit ? allocated - amount : amount - allocated;
            entries.push({ position, delta });
            allocated = amount;
        }
    }
    return entries;
}

export class FundingManager {
    private readonly windows = new Map<MarketId, PremiumWindow>();
    private readonly last = new Map<MarketId, number>();

    constructor(
        private readonly accounts: AccountManager,
        private readonly positions: PositionManager,
        private readonly config = loadFundingConfig(),
    ) {}

    sample(price: PriceUpdate) {
        const { marketId } = price;
        const window = this.windows.get(marketId);
        if (window) return window.sample(price);
        const { intervalMs, capBps } = this.config;
        const first = new PremiumWindow(intervalMs, (BigInt(capBps) * scale) / 10000n, price);
        this.windows.set(marketId, first);
        this.last.set(marketId, Math.max(0, first.boundary - intervalMs));
    }

    settle(command: Settle, now: number, price?: PriceUpdate): Change[] {
        const { marketId, settlementTime } = command.data;
        const { intervalMs } = this.config;
        const window = this.windows.get(marketId);
        if (!settlementTime || settlementTime % intervalMs || settlementTime > now)
            return reject("INVALID_REQUEST", "Invalid funding boundary");
        if (
            !window ||
            !price ||
            price.sourceTime < settlementTime ||
            price.sourceTime > now ||
            now - price.sourceTime > maxPriceAgeMs
        )
            return reject("STALE_PRICE", "Fresh mark at or after settlement required");
        const last = this.last.get(marketId)!;
        if (settlementTime <= last || settlementTime !== window.boundary)
            return reject("INVALID_REQUEST", "Duplicate or superseded funding boundary");

        const changes: Change[] = [];
        const missed = (settlementTime - last) / intervalMs - 1;
        if (missed > 0)
            changes.push({
                type: "funding.skipped",
                data: {
                    marketId,
                    settlementTime: settlementTime - intervalMs,
                    intervals: missed,
                    reason: "missed",
                },
            });
        this.last.set(marketId, settlementTime);
        const skip = (reason: "incomplete" | "missed" | "collateral"): Change[] => [
            ...changes,
            { type: "funding.skipped", data: { marketId, settlementTime, intervals: 1, reason } },
        ];
        if (now - settlementTime > maxPriceAgeMs || now - settlementTime >= intervalMs)
            return skip("missed");
        const rate = window.rate;
        if (rate === undefined) return skip("incomplete");

        const mark = parseDecimal(price.markPrice);
        const entries = payments(this.positions.open(marketId), mark, rate);
        let net = 0n;
        let total = 0n;
        for (const { position, delta } of entries) {
            if (
                position.margin + delta < 0n ||
                !this.accounts.canSettle(position.accountId, 0n, delta)
            )
                return skip("collateral");
            net += delta;
            if (delta > 0n) total += delta;
        }
        if (net !== 0n) throw new Error("Unbalanced funding payments");

        changes.push({
            type: "funding.settled",
            data: {
                marketId,
                settlementTime,
                markPrice: price.markPrice,
                rate: formatDecimal(rate),
                total: formatDecimal(total),
            },
        });
        for (const { position, delta } of entries) {
            if (!delta) continue;
            const { accountId } = position;
            const transactionId = recordId(command.commandId, "funding/" + accountId);
            this.accounts.postFunding(transactionId, accountId, delta);
            this.positions.apply(accountId, marketId, {
                ...position,
                margin: position.margin + delta,
            });
            changes.push(
                {
                    type: "funding.payment",
                    data: {
                        transactionId,
                        marketId,
                        settlementTime,
                        accountId,
                        amount: formatDecimal(delta),
                    },
                },
                { type: "position.updated", data: this.positions.read(accountId, marketId, mark)! },
                { type: "balance.updated", data: this.accounts.read(accountId) },
            );
        }
        return changes;
    }
}
