import { Deleveraging } from "./adl";
import type { AccountManager } from "../accounts";
import { deficit } from "./deficit";
import { fee } from "../fees";
import { divide, formatDecimal, parseDecimal, scale } from "@meridian/math";
import type { EngineCommand } from "@meridian/shared-types";
import type { PriceUpdate } from "@meridian/types";
import { recordId, type Change } from "../events";
import type { MatchingEngine } from "../matching";
import type { OrderBook } from "../orderbook";
import type { PositionManager, OpenPosition } from "../positions";
import { assess, markets, maxOrderNotional } from "../risk";

type Trigger = Pick<EngineCommand, "commandId" | "correlationId">;

export class LiquidationManager {
    private readonly adl: Deleveraging;
    constructor(
        private readonly positions: PositionManager,
        private readonly matching: MatchingEngine,
        private readonly feeBps: number,
        private readonly accounts: AccountManager,
    ) {
        this.adl = new Deleveraging(positions, accounts, matching);
    }

    run(command: Trigger, price: PriceUpdate, book: OrderBook, now: number): Change[] {
        const { marketId, markPrice } = price;
        const mark = parseDecimal(markPrice);
        const lookup = (id: string) => this.positions.get(id, marketId);
        const unsafe = this.positions.liquidationIndex.unsafe(marketId, mark, lookup);
        if (!unsafe.size) return [];

        const changes: Change[] = [];
        // Cancel the entire affected set first. Two unsafe accounts must not
        // provide each other with liquidity while the same mark is processed.
        for (const id of unsafe) {
            for (const order of book.forAccount(id))
                changes.push(...this.matching.cancelResting(order, book));
        }
        for (const id of unsafe) {
            const state = lookup(id);
            if (state && assess(state, mark).unsafe) {
                for (const change of this.close(command, price, book, now, state, mark))
                    changes.push(change);
            }
        }
        return changes;
    }

    private close(
        command: Trigger,
        price: PriceUpdate,
        book: OrderBook,
        now: number,
        initial: OpenPosition,
        mark: bigint,
    ): Change[] {
        const { marketId, accountId, direction } = initial;
        const liquidationId = recordId(command.commandId, "liquidation/" + accountId);
        const { lot, maxQuantity } = markets[marketId];
        const selling = direction === "long";
        const changes: Change[] = [];
        const tradeIds: string[] = [];
        let cost = 0n;
        let collected = 0n;
        let current: OpenPosition | undefined = initial;
        while (current) {
            const risk = assess(current, mark);
            if (!risk.unsafe) break;
            const maker = book.resting(selling ? "buy" : "sell").next().value;
            if (!maker) break;
            // Cross one FIFO maker at a time so a bad level cannot undo
            // earlier fills. Recheck maintenance before touching more size.
            const reference = maker.price > mark ? maker.price : mark;
            const cap = ((maxOrderNotional * scale) / reference / lot) * lot;
            let quantity = current.quantity;
            if (!tradeIds.length && risk.equity > 0n && quantity > lot)
                quantity = (quantity / lot / 2n) * lot;
            if (quantity > maker.remaining) quantity = maker.remaining;
            if (quantity > maxQuantity) quantity = maxQuantity;
            if (quantity > cap) quantity = cap;
            if (!quantity) break;

            const commandId = recordId(liquidationId, "attempt/" + tradeIds.length);
            const events = this.matching.create(
                {
                    type: "order.create",
                    version: 1,
                    commandId,
                    accountId,
                    receivedAt: now,
                    expiresAt: now + 1,
                    correlationId: command.correlationId,
                    data: {
                        type: "market",
                        side: selling ? "sell" : "buy",
                        marketId,
                        quantity: formatDecimal(quantity),
                        leverage: 1,
                        slippageBps: 10000,
                        clientOrderId: recordId(commandId, "client"),
                    },
                },
                now,
                book,
                price,
                true,
            );
            const trade = events.find((event) => event.type === "trade.executed");
            if (!trade) break;
            for (const event of events) {
                if (event.type === "fee.charged" && event.data.role === "liquidation")
                    collected += parseDecimal(event.data.amount);
                changes.push(event);
            }
            tradeIds.push(trade.data.tradeId);
            cost += parseDecimal(trade.data.price) * parseDecimal(trade.data.quantity);
            current = this.positions.get(accountId, marketId);
        }
        const basis = initial.cost - (current?.cost ?? 0n);
        const proceeds = divide(cost, scale, "nearest");
        let pnl = selling ? proceeds - basis : basis - proceeds;
        let adlQuantity = 0n;
        if (current && -assess(current, mark).equity > this.accounts.insuranceAvailable()) {
            const result = this.adl.run(current, mark, liquidationId, book);
            for (const change of result.changes) changes.push(change);
            pnl += result.pnl;
            adlQuantity = result.quantity;
            current = this.positions.get(accountId, marketId);
        }
        const remaining = current?.quantity ?? 0n;
        changes.push({
            type: "liquidation.updated",
            data: {
                liquidationId,
                accountId,
                marketId,
                direction,
                markPrice: price.markPrice,
                quantity: formatDecimal(initial.quantity - remaining),
                adlQuantity: formatDecimal(adlQuantity),
                remainingQuantity: formatDecimal(remaining),
                realizedPnl: formatDecimal(pnl),
                remainingDeficit: formatDecimal(
                    current ? deficit(0n, assess(current, mark).equity) : 0n,
                ),
                estimatedFee: formatDecimal(fee(cost, this.feeBps)),
                collectedFee: formatDecimal(collected),
                status: !current ? "closed" : assess(current, mark).unsafe ? "pending" : "reduced",
                tradeIds,
            },
        });
        return changes;
    }
}
