import { z } from "zod";

export const marketId = z.enum(["BTCUSD", "ETHUSD", "SOLUSD"]);
// PostgreSQL treats UUID case variants as the same key. Match that in memory.
export const id = z.uuid().toLowerCase();
export const timestamp = z.int().nonnegative();
export const side = z.enum(["buy", "sell"]);

// Decimal strings keep financial values exact across JSON boundaries.
export const amount = z
    .string()
    .max(64)
    .regex(/^(0|[1-9]\d*)(\.\d+)?$/);
export const positiveAmount = amount.regex(/[1-9]/);
export const signedAmount = z
    .string()
    .max(64)
    .regex(/^-?(0|[1-9]\d*)(\.\d+)?$/);

export const market = z.strictObject({
    marketId,
    tickSize: positiveAmount,
    lotSize: positiveAmount,
    maxLeverage: z.int().positive(),
});

export const priceUpdate = z.strictObject({
    marketId,
    markPrice: positiveAmount,
    indexPrice: positiveAmount,
    sourceTime: timestamp,
});

export const maxPriceAgeMs = 5000;
export type PriceUpdate = z.infer<typeof priceUpdate>;

export const ticker = z.strictObject({
    marketId,
    markPrice: positiveAmount.nullable(),
    indexPrice: positiveAmount.nullable(),
    sourceTime: timestamp.nullable(),
    lastPrice: positiveAmount.nullable(),
    lastTradeTime: timestamp.nullable(),
});

const orderFields = {
    clientOrderId: id,
    marketId,
    side,
    quantity: positiveAmount,
    leverage: z.int().positive(),
};

const limitOrder = z.strictObject({
    ...orderFields,
    type: z.literal("limit"),
    price: positiveAmount,
});
const marketOrder = z.strictObject({
    ...orderFields,
    type: z.literal("market"),
    slippageBps: z.int().min(0).max(10000),
});
export const orderRequest = z.discriminatedUnion("type", [limitOrder, marketOrder]);

const orderState = {
    orderId: id,
    accountId: id,
    status: z.enum(["open", "partially_filled", "filled", "cancelled"]),
    remainingQuantity: amount,
    createdAt: timestamp,
};

export const order = z.discriminatedUnion("type", [
    limitOrder.extend(orderState),
    marketOrder.extend(orderState),
]);

export const fill = z.strictObject({
    tradeId: id,
    marketId,
    makerOrderId: id,
    takerOrderId: id,
    takerSide: side,
    price: positiveAmount,
    quantity: positiveAmount,
    executedAt: timestamp,
});

export const position = z.strictObject({
    accountId: id,
    marketId,
    direction: z.enum(["long", "short"]),
    quantity: amount,
    entryPrice: positiveAmount,
    margin: amount,
    realizedPnl: signedAmount,
    unrealizedPnl: signedAmount,
});

export const account = z.strictObject({
    accountId: id,
    available: amount,
    reserved: amount,
    positionMargin: amount,
});

export const reservation = z.strictObject({
    reservationId: id,
    accountId: id,
    orderId: id,
    amount: positiveAmount,
    remaining: amount,
    status: z.enum(["active", "consumed", "released"]),
});

export type MarketId = z.infer<typeof marketId>;
export type Market = z.infer<typeof market>;
export type OrderRequest = z.infer<typeof orderRequest>;
export type Order = z.infer<typeof order>;
export type Fill = z.infer<typeof fill>;
export type Position = z.infer<typeof position>;
export type Account = z.infer<typeof account>;
export type Reservation = z.infer<typeof reservation>;
