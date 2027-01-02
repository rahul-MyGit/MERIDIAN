import { expect, it, vi } from "vitest";
import type { EngineCommand } from "@meridian/shared-types";
import { runFeed } from "./src/feed";
import { decodePrice, loadFeed, PricePublisher } from "./src/prices";

function frame(symbol = "BTCUSDT", time = Date.now(), price = "102.00000001") {
    return JSON.stringify({
        stream: symbol.toLowerCase() + "@markPrice@1s",
        data: {
            e: "markPriceUpdate",
            E: time,
            s: symbol,
            p: price,
            i: "101.9",
            r: "0.0001",
        },
    });
}

it("normalizes combined futures frames and rejects invalid prices or mismatched streams", () => {
    expect(decodePrice(frame("BTCUSDT", 123))).toEqual({
        marketId: "BTCUSD",
        markPrice: "102.00000001",
        indexPrice: "101.9",
        sourceTime: 123,
    });
    for (const raw of [
        "{",
        frame("DOGEUSDT"),
        frame().replace("btcusdt", "solusdt"),
        frame().replace("101.9", "0"),
        frame("BTCUSDT", 10, "0.0000000000000000001"),
    ]) {
        expect(decodePrice(raw)).toBeUndefined();
    }
});

it("only advances each source clock after a successful append", async () => {
    const now = Date.now();
    const submit = vi.fn(async () => "1-0").mockRejectedValueOnce(new Error("Disconnected"));
    const publisher = new PricePublisher(submit);
    const data = decodePrice(frame("BTCUSDT", now))!;
    await expect(publisher.publish(data)).rejects.toThrow("Disconnected");
    expect(await publisher.publish(data)).toBe(true);
    for (const sourceTime of [now, now - 1, now + 10000])
        expect(await publisher.publish({ ...data, sourceTime })).toBe(false);
    expect(await publisher.publish({ ...data, marketId: "ETHUSD", sourceTime: now - 6000 })).toBe(
        false,
    );
    expect(await publisher.publish({ ...data, marketId: "ETHUSD" })).toBe(true);
    expect(submit).toHaveBeenCalledTimes(3);
});

it("keeps simulations opt-in, configurable and out of production", async () => {
    expect(loadFeed({}).mode).toBe("off");
    const env = { MERIDIAN_FEED: "simulated", MERIDIAN_SIM_ETHUSD: "2010.55" };
    expect(() => loadFeed({ ...env, NODE_ENV: "production" })).toThrow();
    expect(() => loadFeed({ ...env, MERIDIAN_SIM_INTERVAL_MS: "0" })).toThrow();
    const controller = new AbortController();
    const inputs: EngineCommand[] = [];
    const publisher = new PricePublisher(async (command) => {
        inputs.push(command);
        if (inputs.length === 3) controller.abort();
        return "1-0";
    });
    await runFeed(loadFeed(env), publisher, controller.signal, vi.fn());
    expect(inputs[1]).toMatchObject({
        type: "price.update",
        data: { marketId: "ETHUSD", markPrice: "2010.55", indexPrice: "2010.55" },
    });
});

it("reconnects when one market stalls and ignores messages from a retired socket", async () => {
    const sockets: WebSocket[] = [];
    const connect = () => {
        const socket = { close: vi.fn() } as unknown as WebSocket;
        sockets.push(socket);
        return socket;
    };
    const controller = new AbortController();
    const log = vi.fn();
    const submit = vi.fn(async () => "1-0");
    const clock = vi.spyOn(Date, "now");
    const task = runFeed(
        { mode: "binance" },
        new PricePublisher(submit),
        controller.signal,
        log,
        connect,
    );
    try {
        const send = (socket: WebSocket, symbol: string) =>
            socket.onmessage?.(new MessageEvent("message", { data: frame(symbol) }));
        for (let i = 0; i < 2; i++) {
            clock.mockReturnValue(Date.now() + 6000);
            send(sockets[i]!, "BTCUSDT");
            send(sockets[i]!, "SOLUSDT");
            await expect.poll(() => sockets.length, { timeout: 3000 }).toBe(i + 2);
            expect(log).toHaveBeenLastCalledWith("warn", "Reconnecting in 500 ms");
        }
        expect(log).toHaveBeenCalledWith("warn", "Price feed stale", { marketId: "ETHUSD" });
        send(sockets[0]!, "ETHUSDT");
        send(sockets[2]!, "ETHUSDT");
        await expect.poll(() => submit.mock.calls.length).toBe(5);
    } finally {
        controller.abort();
        clock.mockRestore();
        await task;
    }
    expect(sockets[2]?.close).toHaveBeenCalledOnce();
});

it("publishes funding after the boundary price once per market", async () => {
    const inputs: EngineCommand[] = [];
    const publisher = new PricePublisher(async (command) => {
        inputs.push(command);
        return "1-0";
    }, 1000);
    const clock = vi.spyOn(Date, "now").mockReturnValue(3001);
    try {
        for (const time of [999, 1000, 1001, 3001])
            await publisher.publish(decodePrice(frame("BTCUSDT", time))!);
        await publisher.publish(decodePrice(frame("ETHUSDT", 3001))!);
        expect(inputs.map((command) => command.type)).toEqual([
            "price.update",
            "price.update",
            "funding.settle",
            "price.update",
            "price.update",
            "funding.settle",
            "price.update",
            "funding.settle",
        ]);
        expect(inputs[5]?.data).toMatchObject({ marketId: "BTCUSD", settlementTime: 3000 });
        expect(inputs[7]?.data).toMatchObject({ marketId: "ETHUSD", settlementTime: 3000 });
    } finally {
        clock.mockRestore();
    }
});
