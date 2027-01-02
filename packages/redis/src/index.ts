import { loadConfig } from "@meridian/config";
import { connectRedis } from "@meridian/redis-client";
import {
    engineCommand,
    engineEvent,
    type EngineCommand,
    type EngineEvent,
} from "@meridian/shared-types";
import { z } from "zod";

const batch = z.array(engineEvent).min(1);
const rows = z.array(z.tuple([z.string(), z.tuple([z.literal("data"), z.string()])]));
const streams = z.array(z.tuple([z.string(), rows])).nullable();
const claimed = z.tuple([z.string(), rows, z.array(z.string())]);

// Record the immutable payload and its stream ID in the same Redis operation.
// An identical retry returns the original ID without a second append.
const appendOnce = `
local prior = redis.call("HMGET", KEYS[2], "data", "id")
if prior[1] then
    if prior[1] ~= ARGV[1] then return redis.error_reply("Conflicting retry") end
    return prior[2]
end
local id = redis.call("XADD", KEYS[1], "*", "data", ARGV[1])
redis.call("HSET", KEYS[2], "data", ARGV[1], "id", id)
return id`;

export class UnknownOutcome extends Error {
    constructor(readonly commandId: string) {
        super("Command outcome unknown. Retry the identical command.");
    }
}

export class ExchangeStreams {
    private readonly writer = connectRedis();
    private readonly reader = connectRedis();
    private readonly input: string;
    private readonly output: string;
    private closed = false;

    constructor(namespace: string = loadConfig().NODE_ENV) {
        if (!/^[a-zA-Z0-9_-]+$/.test(namespace)) {
            this.close();
            throw new Error("Invalid stream namespace");
        }
        this.input = `meridian:${namespace}:commands`;
        this.output = `meridian:${namespace}:events`;
    }

    private async append(stream: string, id: string, data: unknown) {
        const result = await this.writer.eval(
            appendOnce,
            2,
            stream,
            stream + ":" + id,
            JSON.stringify(data),
        );
        return z.string().parse(result);
    }

    submit(input: EngineCommand) {
        const command = engineCommand.parse(input);
        return this.append(this.input, command.commandId, command);
    }

    async readCommands(cursor: string) {
        const result = await this.reader.xread(
            "COUNT",
            100,
            "BLOCK",
            250,
            "STREAMS",
            this.input,
            cursor,
        );
        const entries = streams.parse(result)?.[0]?.[1] ?? [];
        return entries.map(([id, [, data]]) => ({
            id,
            command: engineCommand.parse(JSON.parse(data)),
        }));
    }

    // Persist first processing time so queue delays count toward expiry on every replay.
    async processingTime(command: EngineCommand) {
        const result = await this.writer.eval(
            `
            local saved = redis.call("HGET", KEYS[1], "appliedAt")
            if saved then return saved end
            local time = redis.call("TIME")
            local ms = time[1] * 1000 + math.floor(time[2] / 1000)
            redis.call("HSET", KEYS[1], "appliedAt", ms)
            return tostring(ms)
        `,
            1,
            this.input + ":" + command.commandId,
        );
        return z.coerce.number().int().nonnegative().parse(result);
    }

    async publish(command: EngineCommand, events: EngineEvent[]) {
        const validated = batch.parse(events);
        if (
            validated.some(
                (event) =>
                    event.commandId !== command.commandId ||
                    event.correlationId !== command.correlationId,
            )
        ) {
            throw new Error("Mismatched command response");
        }
        return this.append(this.output, command.commandId, validated);
    }

    async request(input: EngineCommand, timeoutMs = 3000) {
        const command = engineCommand.parse(input);
        const deadline = Date.now() + z.int().min(1).max(60000).parse(timeoutMs);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new UnknownOutcome(command.commandId)), timeoutMs);
        });
        try {
            await Promise.race([this.submit(command), timeout]);
            while (!this.closed && Date.now() < deadline) {
                const raw = await Promise.race([
                    this.writer.hget(this.output + ":" + command.commandId, "data"),
                    timeout,
                ]);
                if (raw) {
                    const events = batch.parse(JSON.parse(raw));
                    if (
                        events.some(
                            (event) =>
                                event.correlationId !== command.correlationId ||
                                event.commandId !== command.commandId,
                        )
                    ) {
                        throw new Error("Mismatched command response");
                    }
                    // Journal transfers are private to the persistence worker.
                    for (const event of events) delete event.journal;
                    return events;
                }
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            throw new UnknownOutcome(command.commandId);
        } finally {
            clearTimeout(timer);
        }
    }

    // Read a bounded page of the durable output log without advancing a
    // consumer group. Sparse pages can be empty even when a cursor remains.
    private async history(after: string) {
        const cursor = z
            .string()
            .regex(/^\d+-\d+$/)
            .parse(after);
        const page = rows.parse(
            await this.reader.xrange(this.output, "(" + cursor, "+", "COUNT", 100),
        );
        return {
            events: decodeEvents(page).flatMap((entry) => entry.events),
            next: page.length === 100 ? page[99]![0] : null,
        };
    }

    async liquidationHistory(accountId: string, after = "0-0") {
        const { events, next } = await this.history(after);
        return {
            events: events
                .filter((event) => event.type === "liquidation.updated")
                .filter((event) => event.data.accountId === accountId),
            next,
        };
    }

    async adlHistory(accountId: string, after = "0-0") {
        const { events, next } = await this.history(after);
        return {
            events: events
                .filter((event) => event.type === "adl.executed")
                .filter((event) => event.data.accountId === accountId),
            next,
        };
    }

    async fundingHistory(accountId: string, after = "0-0") {
        const { events, next } = await this.history(after);
        return {
            events: events
                .filter((event) => event.type === "funding.payment")
                .filter((event) => event.data.accountId === accountId),
            next,
        };
    }

    async createGroup(group: string) {
        try {
            await this.writer.xgroup("CREATE", this.output, group, "0-0", "MKSTREAM");
        } catch (error) {
            if (!(error instanceof Error && error.message.startsWith("BUSYGROUP"))) throw error;
        }
    }

    // Keep undecodable entries addressable by stream ID for quarantine.
    async readRaw(group: string, consumer: string, pending: boolean) {
        const result = await this.reader.xreadgroup(
            "GROUP",
            group,
            consumer,
            "COUNT",
            50,
            "BLOCK",
            250,
            "STREAMS",
            this.output,
            pending ? "0" : ">",
        );
        const raw = z
            .array(
                z.tuple([
                    z.string(),
                    z.array(z.tuple([z.string(), z.array(z.string()).nullable()])),
                ]),
            )
            .nullable();
        return raw.parse(result)?.[0]?.[1].map(([id, fields]) => ({ id, fields })) ?? [];
    }

    async readEvents(group: string, consumer: string) {
        const result = await this.reader.xreadgroup(
            "GROUP",
            group,
            consumer,
            "COUNT",
            50,
            "BLOCK",
            250,
            "STREAMS",
            this.output,
            ">",
        );
        return decodeEvents(streams.parse(result)?.[0]?.[1] ?? []);
    }

    async reclaim(group: string, consumer: string, idleMs: number, cursor = "0-0") {
        const result = await this.writer.xautoclaim(
            this.output,
            group,
            consumer,
            idleMs,
            cursor,
            "COUNT",
            50,
        );
        const [next, entries, missing] = claimed.parse(result);
        if (missing.length) throw new Error("Pending events missing from stream");
        return { next, entries: decodeEvents(entries) };
    }

    acknowledge(group: string, id: string) {
        return this.writer.xack(this.output, group, id);
    }

    close() {
        this.closed = true;
        this.reader.disconnect();
        this.writer.disconnect();
    }
}

function decodeEvents(entries: z.infer<typeof rows>) {
    return entries.map(([id, [, data]]) => ({ id, events: batch.parse(JSON.parse(data)) }));
}
