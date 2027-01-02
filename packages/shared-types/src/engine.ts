import {
    account,
    amount,
    side,
    signedAmount,
    fill,
    id,
    marketId,
    order,
    position,
    priceUpdate,
    positiveAmount,
    reservation,
    timestamp,
    ticker,
} from "@meridian/types";
import { z } from "zod";
import { cancelOrderRequest, createOrderRequest, exchangeError } from "./api";

export const schemaVersion = 1;

const metadata = {
    version: z.literal(schemaVersion),
    commandId: id,
    correlationId: id,
};

const commandBase = z.strictObject({ ...metadata, receivedAt: timestamp });
export const engineCommand = z
    .discriminatedUnion("type", [
        commandBase.extend({
            type: z.literal("demo.credit"),
            accountId: id,
            data: z.strictObject({ amount: positiveAmount }),
        }),
        commandBase.extend({
            type: z.literal("order.create"),
            accountId: id,
            expiresAt: timestamp,
            data: createOrderRequest,
        }),
        commandBase.extend({
            type: z.literal("order.cancel"),
            accountId: id,
            data: cancelOrderRequest,
        }),
        commandBase.extend({
            type: z.literal("price.update"),
            data: priceUpdate,
        }),
        commandBase.extend({
            type: z.literal("funding.settle"),
            data: z.strictObject({ marketId, settlementTime: timestamp }),
        }),
    ])
    .refine(
        (command) => command.type !== "order.create" || command.expiresAt > command.receivedAt,
        {
            message: "Order expiry must follow receipt",
            path: ["expiresAt"],
        },
    );

const endpoint = z.strictObject({
    accountId: z.union([
        id,
        z.enum([
            "demo-treasury",
            "funding-clearing",
            "pnl-clearing",
            "maker-fees",
            "taker-fees",
            "insurance",
        ]),
    ]),
    bucket: z.enum(["available", "reserved", "positionMargin"]),
});
const transfer = z.strictObject({
    transactionId: id,
    key: z.string().min(1),
    debit: endpoint,
    credit: endpoint,
    amount: positiveAmount,
});
export type Transfer = z.infer<typeof transfer>;

const event = z.strictObject({
    journal: z.array(transfer).optional(),
    ...metadata,
    eventId: id,
    occurredAt: timestamp,
    sequence: z.int().positive(),
});

export const liquidation = z.strictObject({
    liquidationId: id,
    accountId: id,
    marketId,
    direction: z.enum(["long", "short"]),
    markPrice: positiveAmount,
    quantity: amount,
    remainingQuantity: amount,
    realizedPnl: signedAmount,
    estimatedFee: amount,
    collectedFee: amount,
    remainingDeficit: amount,
    adlQuantity: amount,
    status: z.enum(["closed", "reduced", "pending"]),
    tradeIds: z.array(id),
});

export const deleveraging = z.strictObject({
    executionId: id,
    accountId: id,
    marketId,
    role: z.enum(["bankrupt", "counterparty"]),
    quantity: positiveAmount,
    markPrice: positiveAmount,
    realizedPnl: signedAmount,
    netPnl: signedAmount,
    insurance: amount,
    haircut: amount,
    remainingQuantity: amount,
});

export const engineEvent = z.discriminatedUnion("type", [
    event.extend({ type: z.literal("adl.executed"), data: deleveraging }),
    event.extend({
        type: z.literal("insurance.paid"),
        data: z.strictObject({ accountId: id, marketId, executionId: id, amount: positiveAmount }),
    }),
    event.extend({
        type: z.literal("fee.charged"),
        data: z.strictObject({
            accountId: id,
            tradeId: id,
            role: z.enum(["maker", "taker", "liquidation"]),
            amount: positiveAmount,
        }),
    }),
    event.extend({
        type: z.literal("depth.updated"),
        data: z.strictObject({
            marketId,
            side,
            sequence: z.int().positive(),
            price: positiveAmount,
            quantity: amount,
        }),
    }),
    event.extend({
        type: z.literal("funding.settled"),
        data: z.strictObject({
            marketId,
            settlementTime: timestamp,
            rate: signedAmount,
            markPrice: positiveAmount,
            total: amount,
        }),
    }),
    event.extend({
        type: z.literal("funding.payment"),
        data: z.strictObject({
            marketId,
            settlementTime: timestamp,
            accountId: id,
            amount: signedAmount,
            transactionId: id,
        }),
    }),
    event.extend({
        type: z.literal("funding.skipped"),
        data: z.strictObject({
            marketId,
            settlementTime: timestamp,
            intervals: z.int().positive(),
            reason: z.enum(["missed", "incomplete", "collateral"]),
        }),
    }),
    event.extend({ type: z.literal("liquidation.updated"), data: liquidation }),
    event.extend({ type: z.literal("ticker.updated"), data: ticker }),
    event.extend({ type: z.literal("price.updated"), data: priceUpdate }),
    event.extend({ type: z.literal("order.updated"), data: order }),
    event.extend({ type: z.literal("trade.executed"), data: fill }),
    event.extend({ type: z.literal("position.updated"), data: position }),
    event.extend({ type: z.literal("balance.updated"), data: account }),
    event.extend({ type: z.literal("reservation.updated"), data: reservation }),
    event.extend({ type: z.literal("command.rejected"), data: exchangeError }),
]);

export type EngineCommand = z.infer<typeof engineCommand>;
export type EngineEvent = z.infer<typeof engineEvent>;
