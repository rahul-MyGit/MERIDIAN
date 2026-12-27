import { expect, it } from "vitest";
import { loadConfig } from "@meridian/config";
import { createLogger } from "@meridian/logger";
import { account, position, reservation } from "@meridian/types";
import {
    balanceResponse,
    createId,
    createOrderRequest,
    engineCommand,
    engineEvent,
    orderResponse,
    socketUpdate,
    subscription,
    type EngineCommand,
} from "@meridian/shared-types";

const accountId = createId();
const request = {
    type: "limit",
    clientOrderId: createId(),
    marketId: "BTCUSD",
    side: "buy",
    quantity: "0.000000000000000001",
    price: "9007199254740993.01",
    leverage: 2,
} as const;

const metadata = { version: 1, commandId: createId(), correlationId: createId() } as const;
const command: EngineCommand = {
    ...metadata,
    type: "order.create",
    accountId,
    receivedAt: 100,
    expiresAt: 200,
    data: request,
};
const event = { ...metadata, eventId: createId(), occurredAt: 101, sequence: 1 };

it("preserves precision from the order request through the engine and API", () => {
    expect(engineCommand.parse(JSON.parse(JSON.stringify(command)))).toEqual(command);
    const data = {
        ...request,
        accountId,
        orderId: createId(),
        createdAt: 101,
        status: "open",
        remainingQuantity: request.quantity,
    };
    expect(engineEvent.parse({ ...event, type: "order.updated", data }).data).toEqual(data);
    expect(
        orderResponse.parse({ ok: true, correlationId: metadata.correlationId, data }),
    ).toMatchObject({ data });
});

it.each(["0", "0.000", "-1", "1e3", "NaN", " 1", 2, null])("rejects invalid prices %j", (price) => {
    expect(createOrderRequest.safeParse({ ...request, price }).success).toBe(false);
});

it("requires a slippage bound instead of a limit price on market orders", () => {
    const market = {
        type: "market",
        clientOrderId: createId(),
        marketId: "SOLUSD",
        side: "sell",
        quantity: "1",
        leverage: 1,
    };
    expect(createOrderRequest.safeParse(market).success).toBe(false);
    expect(createOrderRequest.safeParse({ ...market, slippageBps: 50 }).success).toBe(true);
    expect(createOrderRequest.safeParse({ ...market, slippageBps: 50, price: "10" }).success).toBe(
        false,
    );
});

it("rejects unsupported versions and invalid expiry windows", () => {
    expect(engineCommand.safeParse({ ...command, expiresAt: 100 }).success).toBe(false);
    expect(engineCommand.safeParse({ ...command, version: 2 }).success).toBe(false);
    const rejected = {
        ...event,
        type: "command.rejected",
        data: { code: "ORDER_EXPIRED", message: "Expired" },
    };
    expect(engineEvent.safeParse(rejected).success).toBe(true);
    expect(engineEvent.safeParse({ ...rejected, version: 2 }).success).toBe(false);
});

it("accepts price and funding inputs in the same command format", () => {
    const base = { ...metadata, receivedAt: 101 };
    const data = { marketId: "ETHUSD", markPrice: "2000", indexPrice: "2001", sourceTime: 100 };
    expect(engineCommand.parse({ ...base, type: "price.update", data }).data).toEqual(data);
    expect(
        engineCommand.safeParse({
            ...base,
            type: "funding.settle",
            data: { marketId: "ETHUSD", settlementTime: 100 },
        }).success,
    ).toBe(true);
});

it("keeps account selection out of order requests and private subscriptions", () => {
    expect(createOrderRequest.safeParse({ ...request, accountId }).success).toBe(false);
    const privateChannel = { action: "subscribe", channel: "balance" };
    expect(subscription.safeParse(privateChannel).success).toBe(true);
    expect(subscription.safeParse({ ...privateChannel, accountId }).success).toBe(false);
    expect(subscription.safeParse({ action: "subscribe", channel: "ticker" }).success).toBe(false);
});

it("excludes internal order IDs from public trades", () => {
    const data = {
        tradeId: createId(),
        marketId: "BTCUSD",
        takerSide: "buy",
        price: "100",
        quantity: "1",
        executedAt: 101,
    };
    const trade = { version: 1, channel: "trades", sequence: 1, data };
    expect(socketUpdate.safeParse(trade).success).toBe(true);
    const fill = { ...data, makerOrderId: createId(), takerOrderId: createId() };
    expect(engineEvent.safeParse({ ...event, type: "trade.executed", data: fill }).success).toBe(
        true,
    );
    expect(socketUpdate.safeParse({ ...trade, data: fill }).success).toBe(false);
});

it("allows losses while keeping collateral and reservations nonnegative", () => {
    const data = { accountId, available: "80", reserved: "10", positionMargin: "10" };
    expect(balanceResponse.safeParse({ ok: true, correlationId: createId(), data }).success).toBe(
        true,
    );
    expect(account.safeParse({ ...data, reserved: "-1" }).success).toBe(false);
    expect(
        position.safeParse({
            accountId,
            marketId: "ETHUSD",
            direction: "long",
            quantity: "1",
            entryPrice: "100",
            margin: "10",
            realizedPnl: "0",
            unrealizedPnl: "-2",
        }).success,
    ).toBe(true);
    expect(
        reservation.safeParse({
            reservationId: createId(),
            accountId,
            orderId: createId(),
            amount: "10",
            remaining: "-1",
            status: "active",
        }).success,
    ).toBe(false);
});

it("validates configuration and logs only supported context fields", () => {
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow();
    const config = loadConfig({ PRIVATE_KEY: "ignored" });
    expect(config).toEqual({ NODE_ENV: "development", LOG_LEVEL: "info" });
    const lines: string[] = [];
    const log = createLogger("engine", config.LOG_LEVEL, (line) => lines.push(line));
    log("debug", "skip");
    const context = { correlationId: createId(), password: "secret" };
    log("info", "ready", context);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
        timestamp: expect.any(String),
        service: "engine",
        level: "info",
        message: "ready",
        correlationId: context.correlationId,
    });
});
