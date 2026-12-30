import { expect, it } from "vitest";
import { createId, type EngineCommand } from "@meridian/shared-types";
import { ExchangeStreams } from "@meridian/redis";
import { Engine } from "./src/engine";
import { EngineRunner } from "./src/runner";

const price: EngineCommand = {
    type: "price.update",
    version: 1,
    commandId: createId(),
    correlationId: createId(),
    receivedAt: 1,
    data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "101", sourceTime: 1 },
};

it("replays deterministically and rejects conflicting retries", () => {
    const engine = new Engine();
    const events = engine.apply(price, 2);
    expect(events[0]?.type).toBe("price.updated");
    expect(new Engine().apply(price, 2)).toEqual(events);
    expect(engine.apply(price, 20)).toEqual(events);
    expect(() => engine.apply({ ...price, receivedAt: 2 }, 20)).toThrow("Conflicting");
    expect(engine.apply({ ...price, commandId: createId() }, 3)[0]).toMatchObject({
        sequence: 3,
        data: { code: "STALE_PRICE" },
    });
    expect(engine.health.commands).toBe(2);
});

it("expires queued submissions at their first processing time", () => {
    const result = new Engine().apply(
        {
            ...price,
            type: "order.create",
            accountId: createId(),
            expiresAt: 10,
            data: {
                type: "market",
                side: "buy",
                marketId: "ETHUSD",
                quantity: "1",
                clientOrderId: createId(),
                leverage: 2,
                slippageBps: 10,
            },
        },
        10,
    );
    expect(result[0]?.data).toMatchObject({ code: "ORDER_EXPIRED" });
});

it.skipIf(!process.env.TEST_REDIS)("restarts without duplicating output", async () => {
    const namespace = createId();
    const api = new ExchangeStreams(namespace);
    try {
        const input = { ...price, data: { ...price.data, sourceTime: Date.now() } };
        const id = await api.submit(input);
        for (let attempt = 0; attempt < 2; attempt++) {
            const controller = new AbortController();
            const runner = new EngineRunner(new ExchangeStreams(namespace));
            const task = runner.run(controller.signal);
            try {
                await expect.poll(() => runner.health.cursor).toBe(id);
                expect((await api.request(input))[0]?.type).toBe("price.updated");
            } finally {
                controller.abort();
                await task;
            }
            expect(runner.health.state).toBe("stopped");
        }
        await api.createGroup("verify");
        expect(await api.readEvents("verify", "reader")).toHaveLength(1);
    } finally {
        api.close();
    }
});
