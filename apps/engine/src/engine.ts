import { loadFeeConfig } from "@meridian/config";
import { FundingManager } from "./funding";
import type { loadFundingConfig } from "@meridian/config";
import { LiquidationManager } from "./liquidation";
import { PositionManager } from "./positions";
import { MatchingEngine } from "./matching";
import { OrderBook } from "./orderbook";
import { marketId, maxPriceAgeMs, type PriceUpdate } from "@meridian/types";
import { AccountManager } from "./accounts";
import {
    engineCommand,
    engineEvent,
    type EngineCommand,
    type EngineEvent,
} from "@meridian/shared-types";
import type { MarketId } from "@meridian/types";
import { parseDecimal } from "@meridian/math";
import { recordId, reject, type Change } from "./events";
import { markets, riskSnapshot } from "./risk";

export { markets };

export class Engine {
    private readonly books = new Map(marketId.options.map((id) => [id, new OrderBook(id)]));

    depth(id: MarketId) {
        return this.books.get(id)!.snapshot();
    }

    private readonly accounts = new AccountManager();
    private readonly positions = new PositionManager();
    private readonly matching: MatchingEngine;
    private readonly liquidations: LiquidationManager;

    position(accountId: string, marketId: MarketId) {
        const price = this.prices.get(marketId);
        return this.positions.read(accountId, marketId, price && parseDecimal(price.markPrice));
    }

    risk(accountId: string, marketId: MarketId) {
        const state = this.positions.get(accountId, marketId);
        const price = this.prices.get(marketId);
        return state && price && riskSnapshot(state, parseDecimal(price.markPrice));
    }

    balance(accountId: string) {
        return this.accounts.read(accountId);
    }

    feeBalances() {
        return this.accounts.totals();
    }

    reconcile() {
        const { margins, clearing } = this.positions.collateral();
        return this.accounts.reconcile(margins, clearing);
    }

    private readonly funding: FundingManager;
    constructor(
        private readonly allowDemoCredits = false,
        config?: ReturnType<typeof loadFundingConfig>,
        fees = loadFeeConfig(),
    ) {
        this.matching = new MatchingEngine(this.accounts, this.positions, fees);
        this.liquidations = new LiquidationManager(
            this.positions,
            this.matching,
            fees.liquidation,
            this.accounts,
        );
        this.funding = new FundingManager(this.accounts, this.positions, config);
    }

    private prices = new Map<MarketId, PriceUpdate>();
    private readonly trades = new Map<MarketId, { price: string; executedAt: number }>();
    private processed = new Map<string, { input: string; events: EngineEvent[] }>();
    private eventSequence = 0;

    get health() {
        return {
            commands: this.processed.size,
            eventSequence: this.eventSequence,
            markets: Object.keys(markets),
        };
    }

    apply(input: EngineCommand, now: number): EngineEvent[] {
        const command = engineCommand.parse(input);
        const serialized = JSON.stringify(command);
        const prior = this.processed.get(command.commandId);
        if (prior) {
            if (prior.input !== serialized) throw new Error("Conflicting command ID");
            return structuredClone(prior.events);
        }
        if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("Invalid processing time");
        const changes: Change[] = [];
        for (const change of this.dispatch(command, now)) {
            changes.push(change);
            if (change.type === "trade.executed") {
                const { marketId, price, executedAt } = change.data;
                this.trades.set(marketId, { price, executedAt });
                changes.push(this.ticker(marketId));
            }
        }
        // Attach postings once, without shifting event IDs or sequence numbers.
        const journal = this.accounts.takeTransfers();
        const events = changes.map((change, index) =>
            engineEvent.parse({
                ...change,
                ...(index === 0 && journal.length ? { journal } : {}),
                version: 1,
                commandId: command.commandId,
                correlationId: command.correlationId,
                eventId: recordId(command.commandId, "event/" + index),
                occurredAt: now,
                sequence: this.eventSequence + index + 1,
            }),
        );
        this.eventSequence += events.length;
        this.processed.set(command.commandId, { input: serialized, events });
        return structuredClone(events);
    }

    private ticker(marketId: MarketId): Change {
        const price = this.prices.get(marketId);
        const trade = this.trades.get(marketId);
        return {
            type: "ticker.updated",
            data: {
                marketId,
                markPrice: price?.markPrice ?? null,
                indexPrice: price?.indexPrice ?? null,
                sourceTime: price?.sourceTime ?? null,
                lastPrice: trade?.price ?? null,
                lastTradeTime: trade?.executedAt ?? null,
            },
        };
    }

    private dispatch(command: EngineCommand, now: number): Change[] {
        switch (command.type) {
            case "demo.credit": {
                if (!this.allowDemoCredits) return reject("UNAUTHORIZED", "Demo credits disabled");
                try {
                    this.accounts.creditDemo(
                        command.accountId,
                        command.commandId,
                        parseDecimal(command.data.amount),
                    );
                } catch (error) {
                    if (error instanceof RangeError)
                        return reject("INVALID_REQUEST", "Invalid demo amount");
                    throw error;
                }
                return [{ type: "balance.updated", data: this.accounts.read(command.accountId) }];
            }
            case "price.update": {
                const price = command.data;
                const previous = this.prices.get(price.marketId);
                if (
                    price.sourceTime > now ||
                    now - price.sourceTime > maxPriceAgeMs ||
                    (previous && price.sourceTime <= previous.sourceTime)
                ) {
                    return reject("STALE_PRICE", "Price is stale, future-dated or out of order");
                }
                let updates: Change[];
                try {
                    const mark = parseDecimal(price.markPrice);
                    parseDecimal(price.indexPrice);
                    updates = this.positions.revalue(price.marketId, mark);
                } catch (error) {
                    if (!(error instanceof RangeError)) throw error;
                    return reject("INVALID_REQUEST", "Unsupported price or PnL precision");
                }
                this.funding.sample(price);
                this.prices.set(price.marketId, price);
                return [
                    { type: "price.updated", data: price },
                    this.ticker(price.marketId),
                    ...updates,
                    ...this.liquidations.run(command, price, this.books.get(price.marketId)!, now),
                ];
            }
            case "order.create": {
                if (now >= command.expiresAt) return reject("ORDER_EXPIRED", "Submission expired");
                return this.matching.create(
                    command,
                    now,
                    this.books.get(command.data.marketId)!,
                    this.prices.get(command.data.marketId),
                );
            }
            case "order.cancel":
                return this.matching.cancel(command, this.books.get(command.data.marketId)!);
            case "funding.settle": {
                const price = this.prices.get(command.data.marketId);
                const changes = this.funding.settle(command, now, price);
                if (price && changes.some((change) => change.type === "funding.payment")) {
                    return [
                        ...changes,
                        ...this.liquidations.run(
                            command,
                            price,
                            this.books.get(price.marketId)!,
                            now,
                        ),
                    ];
                }
                return changes;
            }
        }
    }
}
