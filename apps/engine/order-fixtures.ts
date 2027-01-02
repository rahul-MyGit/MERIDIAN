import { createId, type EngineCommand } from "@meridian/shared-types";

export function headers() {
    return { version: 1, commandId: createId(), correlationId: createId(), receivedAt: 1 } as const;
}

export function credit(accountId: string, amount = "1000"): EngineCommand {
    return { ...headers(), type: "demo.credit", accountId, data: { amount } };
}

export function limit(
    accountId: string,
    side: "buy" | "sell",
    price: string,
    quantity = "1",
    leverage = 1,
): Extract<EngineCommand, { type: "order.create" }> {
    return {
        ...headers(),
        type: "order.create",
        accountId,
        expiresAt: 10000,
        data: {
            type: "limit",
            marketId: "BTCUSD",
            clientOrderId: createId(),
            side,
            price,
            quantity,
            leverage,
        },
    };
}

export const noFees = { maker: 0, taker: 0, liquidation: 0 };
