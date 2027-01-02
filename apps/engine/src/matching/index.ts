import { fee, type FeeSchedule } from "../fees";
import { margin, SettlementPlan } from "./settlement";
import type { PositionManager } from "../positions";
import { formatDecimal, parseDecimal, scale } from "@meridian/math";
import type { EngineCommand } from "@meridian/shared-types";
import { maxPriceAgeMs, type Order } from "@meridian/types";
import type { AccountManager } from "../accounts";
import { recordId, reject, type Change } from "../events";
import type { OrderBook, RestingOrder } from "../orderbook";
import { RiskManager, maxOrderNotional } from "../risk";
import { planMatch } from "./plan";

type Create = Extract<EngineCommand, { type: "order.create" }>;
type Cancel = Extract<EngineCommand, { type: "order.cancel" }>;
type Price = Extract<EngineCommand, { type: "price.update" }>["data"];
type DepthChange = ReturnType<OrderBook["reduce"]>;

function orderUpdate(order: RestingOrder, status: Order["status"]): Change {
    const { remaining, quantity, price, ...fields } = order;
    return {
        type: "order.updated",
        data: {
            ...fields,
            type: "limit",
            price: formatDecimal(price),
            quantity: formatDecimal(quantity),
            remainingQuantity: formatDecimal(remaining),
            status,
        },
    };
}

function depthUpdate(delta: DepthChange): Change {
    return {
        type: "depth.updated",
        data: {
            ...delta,
            price: formatDecimal(delta.price),
            quantity: formatDecimal(delta.quantity),
        },
    };
}

export class MatchingEngine {
    private readonly risk = new RiskManager();
    private readonly accepted = new Set<string>();
    // Preserve exact quantity × price products across partial fills, including
    // fills made before the residual became a resting maker.
    private readonly filledCost = new Map<string, bigint>();

    constructor(
        private readonly accounts: AccountManager,
        private readonly positions: PositionManager,
        private readonly fees: FeeSchedule,
    ) {}

    create(
        command: Create,
        now: number,
        book: OrderBook,
        price?: Price,
        liquidation = false,
    ): Change[] {
        const { accountId, commandId, data } = command;
        const { marketId, leverage, clientOrderId } = data;
        const key = accountId + "/" + clientOrderId;
        if (this.accepted.has(key))
            return reject("DUPLICATE_ORDER", "Client order ID already accepted");
        let terms;
        try {
            terms = this.risk.validate(data);
        } catch (error) {
            if (error instanceof RangeError) return reject("INVALID_REQUEST", error.message);
            throw error;
        }
        const { limit, quantity } = terms;
        if (!price || now - price.sourceTime > maxPriceAgeMs || price.sourceTime > now)
            return reject("STALE_PRICE", "Fresh mark required for new orders");
        const mark = parseDecimal(price.markPrice);
        const reference = limit ?? mark;
        if (quantity * reference > maxOrderNotional * scale)
            return reject("INVALID_REQUEST", "Order notional exceeds limit");
        const violation = this.risk.checkOrder(
            accountId,
            data,
            this.positions.get(accountId, marketId),
            quantity,
            mark,
        );
        if (violation) return reject("INSUFFICIENT_MARGIN", violation);

        const plan = planMatch(book, accountId, data, quantity, reference);
        if (!plan.rest && !plan.matches.length) {
            return plan.selfTrade
                ? reject("SELF_TRADE", "Cannot match own order")
                : reject("NO_LIQUIDITY", "No liquidity within slippage limit");
        }

        // A sell can execute above its limit, including across several levels.
        const executionCost = plan.matches.reduce(
            (total, match) => total + match.maker.price * match.quantity,
            0n,
        );
        if (
            executionCost + (plan.rest ? plan.remaining * reference : 0n) >
            maxOrderNotional * scale
        )
            return reject("INVALID_REQUEST", "Execution notional exceeds limit");

        const orderId = recordId(commandId, "order");
        const settlement = new SettlementPlan(
            this.positions,
            marketId,
            mark,
            this.fees,
            liquidation,
        );
        const taker = { accountId, orderId, leverage, side: data.side };
        const matches = [];
        let hold: bigint;
        try {
            for (const match of plan.matches) {
                const { maker, quantity } = match;
                matches.push({
                    ...match,
                    makerFill: settlement.fill(
                        maker,
                        maker.price,
                        quantity,
                        this.filledCost.get(maker.orderId) ?? 0n,
                    ),
                    takerFill: settlement.fill(taker, maker.price, quantity),
                });
            }
            const totalCost =
                settlement.cost(orderId) + (plan.rest ? plan.remaining * reference : 0n);
            hold = margin(totalCost, leverage);
            if (
                plan.rest &&
                !settlement.canRest(this.accounts, taker, reference, plan.remaining, hold)
            ) {
                return reject("INSUFFICIENT_MARGIN", "Cannot cover loss at limit price");
            }
        } catch (error) {
            if (error instanceof RangeError) return reject("INVALID_REQUEST", error.message);
            throw error;
        }
        if (plan.rest) hold += fee(plan.remaining * reference, this.fees.maker);
        if (settlement.violation) return reject("INSUFFICIENT_MARGIN", settlement.violation);
        const holds = this.accounts.reservations;
        if (
            !settlement.canSettle(this.accounts, accountId, hold) ||
            (hold && !holds.reserve(accountId, orderId, marketId, hold))
        ) {
            return reject("INSUFFICIENT_MARGIN", "Insufficient collateral for settlement");
        }
        this.accepted.add(key);
        const changes: Change[] = [];
        for (const { maker, quantity: traded, makerFill, takerFill } of matches) {
            const tradeId = recordId(commandId, "trade/" + maker.orderId);
            const makerEvents = settlement.apply(this.accounts, tradeId, makerFill);
            const takerEvents = settlement.apply(this.accounts, tradeId, takerFill);
            const delta = book.reduce(maker.orderId, traded);
            this.risk.adjust(maker.accountId, marketId, maker.side, -traded);
            maker.remaining -= traded;
            if (!maker.remaining) this.filledCost.delete(maker.orderId);
            else this.filledCost.set(maker.orderId, makerFill.cost);
            changes.push(
                {
                    type: "trade.executed",
                    data: {
                        tradeId,
                        marketId,
                        makerOrderId: maker.orderId,
                        takerOrderId: orderId,
                        takerSide: data.side,
                        price: formatDecimal(maker.price),
                        quantity: formatDecimal(traded),
                        executedAt: now,
                    },
                },
                orderUpdate(maker, maker.remaining ? "partially_filled" : "filled"),
                depthUpdate(delta),
                ...makerEvents,
                ...takerEvents,
                ...this.accountChanges(maker.accountId, maker.orderId),
            );
        }

        if (plan.rest) {
            const delta = book.insert({
                orderId,
                accountId,
                marketId,
                clientOrderId,
                price: reference,
                quantity,
                remaining: plan.remaining,
                createdAt: now,
                leverage,
                side: data.side,
            });
            this.risk.adjust(accountId, marketId, data.side, plan.remaining);
            changes.push(depthUpdate(delta));
            this.filledCost.set(orderId, settlement.cost(orderId));
        }
        let status: Order["status"] = plan.matches.length ? "partially_filled" : "open";
        if (!plan.rest) status = "cancelled";
        if (plan.remaining === 0n) status = "filled";
        changes.push(...this.accountChanges(accountId, hold ? orderId : undefined), {
            type: "order.updated",
            data: {
                ...data,
                orderId,
                accountId,
                createdAt: now,
                status,
                remainingQuantity: formatDecimal(plan.remaining),
            },
        });
        return changes;
    }

    cancel(command: Cancel, book: OrderBook): Change[] {
        const {
            accountId,
            data: { orderId },
        } = command;
        const order = book.lookup(orderId);
        if (!order || order.accountId !== accountId)
            return reject("ORDER_NOT_FOUND", "Order not found");
        return this.cancelResting(order, book);
    }

    cancelResting(order: RestingOrder, book: OrderBook): Change[] {
        const { accountId, orderId } = order;
        const delta = book.cancel(orderId);
        this.risk.adjust(accountId, order.marketId, order.side, -order.remaining);
        this.accounts.reservations.release(orderId);
        this.filledCost.delete(orderId);
        return [
            depthUpdate(delta),
            ...this.accountChanges(accountId, orderId),
            orderUpdate(order, "cancelled"),
        ];
    }

    private accountChanges(accountId: string, orderId?: string): Change[] {
        const changes: Change[] = [];
        if (orderId)
            changes.push({
                type: "reservation.updated",
                data: this.accounts.reservations.read(orderId),
            });
        changes.push({ type: "balance.updated", data: this.accounts.read(accountId) });
        return changes;
    }
}
