import {
    marketId,
    maxPriceAgeMs,
    positiveAmount,
    type MarketId,
    type PriceUpdate,
} from "@meridian/types";
import { createId, type EngineCommand } from "@meridian/shared-types";
import { z } from "zod";

const symbols = { BTCUSDT: "BTCUSD", ETHUSDT: "ETHUSD", SOLUSDT: "SOLUSD" } as const;
const channels = Object.keys(symbols).map((symbol) => symbol.toLowerCase() + "@markPrice@1s");
export const endpoint = "wss://fstream.binance.com/market/stream?streams=" + channels.join("/");

const price = positiveAmount.regex(/^\d+(\.\d{1,18})?$/);
const frame = z.object({
    stream: z.string(),
    data: z.object({
        e: z.literal("markPriceUpdate"),
        E: z.int().positive(),
        s: z.enum(["BTCUSDT", "ETHUSDT", "SOLUSDT"]),
        p: price,
        i: price,
    }),
});

export function decodePrice(raw: unknown): PriceUpdate | undefined {
    if (typeof raw !== "string") return;
    let message: unknown;
    try {
        message = JSON.parse(raw);
    } catch {
        return;
    }
    const parsed = frame.safeParse(message);
    if (!parsed.success) return;
    const { stream, data } = parsed.data;
    if (stream !== data.s.toLowerCase() + "@markPrice@1s") return;
    return { marketId: symbols[data.s], markPrice: data.p, indexPrice: data.i, sourceTime: data.E };
}

export function loadFeed(env: Record<string, string | undefined>) {
    const mode = z.enum(["off", "binance", "simulated"]).parse(env.MERIDIAN_FEED ?? "off");
    if (mode !== "simulated") return { mode };
    if (env.NODE_ENV === "production") throw new Error("Simulation disabled in production");
    const interval = z.coerce
        .number()
        .int()
        .min(100)
        .max(maxPriceAgeMs)
        .parse(env.MERIDIAN_SIM_INTERVAL_MS ?? 1000);
    const prices = {
        BTCUSD: price.parse(env.MERIDIAN_SIM_BTCUSD ?? "60000"),
        ETHUSD: price.parse(env.MERIDIAN_SIM_ETHUSD ?? "3000"),
        SOLUSD: price.parse(env.MERIDIAN_SIM_SOLUSD ?? "150"),
    };
    return { mode, interval, prices } as const;
}

export function simulation(prices: Record<MarketId, string>, sourceTime: number) {
    return marketId.options.map((marketId) => ({
        marketId,
        markPrice: prices[marketId],
        indexPrice: prices[marketId],
        sourceTime,
    }));
}

export class PricePublisher {
    private readonly latest = new Map<MarketId, number>();
    constructor(
        private readonly submit: (command: EngineCommand) => Promise<string>,
        private readonly fundingInterval?: number,
    ) {}

    async publish(data: PriceUpdate) {
        const receivedAt = Date.now();
        const age = receivedAt - data.sourceTime;
        if (
            age < 0 ||
            age > maxPriceAgeMs ||
            data.sourceTime <= (this.latest.get(data.marketId) ?? 0)
        )
            return false;
        await this.submit({
            version: 1,
            type: "price.update",
            commandId: createId(),
            correlationId: createId(),
            receivedAt,
            data,
        });
        // Settle after the first fresh mark of each UTC interval. On restart
        // the engine deduplicates by market and boundary, even with a new ID.
        if (this.fundingInterval) {
            const settlementTime = data.sourceTime - (data.sourceTime % this.fundingInterval);
            if ((this.latest.get(data.marketId) ?? 0) < settlementTime) {
                await this.submit({
                    version: 1,
                    type: "funding.settle",
                    commandId: createId(),
                    correlationId: createId(),
                    receivedAt,
                    data: { marketId: data.marketId, settlementTime },
                });
            }
        }
        this.latest.set(data.marketId, data.sourceTime);
        return true;
    }
}
