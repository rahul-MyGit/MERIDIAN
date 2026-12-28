import { divide, formatDecimal, parseDecimal, scale } from "@meridian/math";
import type { EngineCommand } from "@meridian/shared-types";
import type { Order } from "@meridian/types";
import type { AccountManager } from "../accounts";
import { recordId, reject, type Change } from "../events";
import type { OrderBook, RestingOrder } from "../orderbook";
import { planMatch, validateOrder, type MarketRules } from "./plan";

type Create = Extract<EngineCommand, { type: "order.create" }>;
type Cancel = Extract<EngineCommand, { type: "order.cancel" }>;
type Price = Extract<EngineCommand, { type: "price.update" }>["data"];
type DepthChange = ReturnType<OrderBook["reduce"]>;

function margin(cost: bigint, leverage: number) {
    return divide(cost, scale * BigInt(leverage), "ceil");
}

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
    private readonly accepted = new Set<string>();
    // Preserve exact quantity × price products across partial fills, including
    // fills made before the residual became a resting maker.
    private readonly filledCost = new Map<string, bigint>();

    constructor(private readonly accounts: AccountManager) {}

    create(
        command: Create,
        now: number,
        book: OrderBook,
        rules: MarketRules,
        price?: Price,
    ): Change[] {
        const { accountId, commandId, data } = command;
        const { marketId, leverage, clientOrderId } = data;
        const key = accountId + "/" + clientOrderId;
        if (this.accepted.has(key))
            return reject("DUPLICATE_ORDER", "Client order ID already accepted");
        let terms;
        try {
            terms = validateOrder(data, rules);
        } catch (error) {
            if (error instanceof RangeError) return reject("INVALID_REQUEST", error.message);
            throw error;
        }
        const { limit, quantity } = terms;
        let reference = limit;
        if (reference === undefined) {
            if (!price || now - price.sourceTime > 5000 || price.sourceTime > now)
                return reject("STALE_PRICE", "Fresh mark required for market order");
            reference = parseDecimal(price.markPrice);
        }

        const plan = planMatch(book, accountId, data, quantity, reference);
        if (!plan.rest && !plan.matches.length) {
            return plan.selfTrade
                ? reject("SELF_TRADE", "Cannot match own order")
                : reject("NO_LIQUIDITY", "No liquidity within slippage limit");
        }

        const orderId = recordId(commandId, "order");
        const totalCost = plan.cost + (plan.rest ? plan.remaining * reference : 0n);
        const holds = this.accounts.reservations;
        if (!holds.reserve(accountId, orderId, marketId, margin(totalCost, leverage))) {
            return reject("INSUFFICIENT_MARGIN", "Insufficient available collateral");
        }
        this.accepted.add(key);
        const changes: Change[] = [];
        for (const { maker, quantity: traded } of plan.matches) {
            const tradeId = recordId(commandId, "trade/" + maker.orderId);
            const cost = maker.price * traded;
            this.consume(maker.orderId, tradeId, maker.leverage, cost);
            this.consume(orderId, tradeId, leverage, cost);
            const delta = book.reduce(maker.orderId, traded);
            maker.remaining -= traded;
            if (!maker.remaining) this.filledCost.delete(maker.orderId);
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
            changes.push(depthUpdate(delta));
        } else {
            this.filledCost.delete(orderId);
        }
        let status: Order["status"] = plan.matches.length ? "partially_filled" : "open";
        if (!plan.rest) status = "cancelled";
        if (plan.remaining === 0n) status = "filled";
        changes.push(...this.accountChanges(accountId, orderId), {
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
        const delta = book.cancel(orderId);
        this.accounts.reservations.release(orderId);
        this.filledCost.delete(orderId);
        return [
            depthUpdate(delta),
            ...this.accountChanges(accountId, orderId),
            orderUpdate(order, "cancelled"),
        ];
    }

    private consume(orderId: string, tradeId: string, leverage: number, cost: bigint) {
        const prior = this.filledCost.get(orderId) ?? 0n;
        const amount = margin(prior + cost, leverage) - margin(prior, leverage);
        if (amount > 0n) this.accounts.reservations.consume(orderId, tradeId, amount);
        this.filledCost.set(orderId, prior + cost);
    }

    private accountChanges(accountId: string, orderId: string): Change[] {
        return [
            { type: "reservation.updated", data: this.accounts.reservations.read(orderId) },
            { type: "balance.updated", data: this.accounts.read(accountId) },
        ];
    }
}
