import { account, id, marketId, order, orderRequest } from "@meridian/types";
import { z } from "zod";

export const errorCode = z.enum([
    "INVALID_REQUEST",
    "UNAUTHORIZED",
    "UNKNOWN_MARKET",
    "INSUFFICIENT_MARGIN",
    "DUPLICATE_ORDER",
    "SELF_TRADE",
    "NO_LIQUIDITY",
    "ORDER_NOT_FOUND",
    "STALE_PRICE",
    "ORDER_EXPIRED",
    "ENGINE_UNAVAILABLE",
]);

export const exchangeError = z.strictObject({ code: errorCode, message: z.string().min(1) });

// Account identity comes from the authenticated session.
export const createOrderRequest = orderRequest;
export const cancelOrderRequest = z.strictObject({ marketId, orderId: id });

function response<T extends z.ZodType>(data: T) {
    return z.discriminatedUnion("ok", [
        z.strictObject({ ok: z.literal(true), correlationId: id, data }),
        z.strictObject({ ok: z.literal(false), correlationId: id, error: exchangeError }),
    ]);
}

export const orderResponse = response(order);
export const balanceResponse = response(account);

export type ErrorCode = z.infer<typeof errorCode>;
export type CancelOrderRequest = z.infer<typeof cancelOrderRequest>;
export type OrderResponse = z.infer<typeof orderResponse>;
export type BalanceResponse = z.infer<typeof balanceResponse>;
