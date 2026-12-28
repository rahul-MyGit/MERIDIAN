import { connectRedis } from "@meridian/redis-client";
import { createId, type EngineCommand, type EngineEvent } from "@meridian/shared-types";
import { expect, it } from "vitest";
import { ExchangeStreams, UnknownOutcome } from "./src";

const command: EngineCommand = {
    version: 1,
    type: "price.update",
    commandId: createId(),
    correlationId: createId(),
    receivedAt: 1,
    data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: 1 },
};
const response: EngineEvent = {
    version: 1,
    commandId: command.commandId,
    correlationId: command.correlationId,
    type: "command.rejected",
    data: { code: "STALE_PRICE", message: "Stale price" },
    occurredAt: 2,
    eventId: createId(),
    sequence: 1,
};

it.skipIf(!process.env.TEST_REDIS)(
    "replays, correlates retries and reclaims pending batches",
    async () => {
        const namespace = createId();
        const api = new ExchangeStreams(namespace);
        const worker = new ExchangeStreams(namespace);
        const replacement = new ExchangeStreams(namespace);
        try {
            await expect(api.request(command, 60)).rejects.toBeInstanceOf(UnknownOutcome);
            const id = await api.submit(command);
            const next = { ...command, commandId: createId() };
            await api.submit(next);
            await expect(api.submit({ ...command, receivedAt: 3 })).rejects.toThrow(
                "Conflicting retry",
            );
            const records = await worker.readCommands("0-0");
            expect(records.map((entry) => entry.command)).toEqual([command, next]);
            expect((await replacement.readCommands(id)).map((entry) => entry.command)).toEqual([
                next,
            ]);
            const pending = api.request(command);
            await worker.publish(command, [response]);
            await worker.publish(command, [response]);
            expect(await pending).toEqual([response]);
            await worker.createGroup("db");
            const first = await worker.readEvents("db", "worker");
            expect(first).toHaveLength(1);
            worker.close();
            await replacement.createGroup("db");
            const { entries } = await replacement.reclaim("db", "replacement", 0);
            expect(entries).toEqual(first);
            expect(await replacement.acknowledge("db", entries[0]!.id)).toBe(1);
            expect((await replacement.reclaim("db", "replacement", 0)).entries).toEqual([]);
        } finally {
            api.close();
            worker.close();
            replacement.close();
        }
    },
);

it.skipIf(!process.env.TEST_REDIS)("reconnects the client after a dropped socket", async () => {
    const connection = connectRedis();
    try {
        expect(await connection.ping()).toBe("PONG");
        const first = await connection.client("ID");
        const ready = new Promise<void>((resolve) => connection.once("ready", () => resolve()));
        connection.disconnect(true);
        await ready;
        expect(await connection.client("ID")).not.toBe(first);
        expect(await connection.ping()).toBe("PONG");
    } finally {
        connection.disconnect();
    }
});
