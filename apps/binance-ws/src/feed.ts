import { setTimeout as delay } from "node:timers/promises";
import { marketId, maxPriceAgeMs, type MarketId } from "@meridian/types";
import { createLogger } from "@meridian/logger";
import { decodePrice, endpoint, simulation, type loadFeed, type PricePublisher } from "./prices";

type Feed = ReturnType<typeof loadFeed>;
type Logger = ReturnType<typeof createLogger>;

export async function runFeed(
    config: Feed,
    publisher: PricePublisher,
    signal: AbortSignal,
    log: Logger,
    connect = () => new WebSocket(endpoint),
) {
    if (config.mode === "off") return;
    let backoff = 500;
    while (!signal.aborted) {
        let wait: number;
        try {
            if (config.mode === "simulated") {
                for (const data of simulation(config.prices, Date.now())) {
                    if (signal.aborted) return;
                    await publisher.publish(data);
                }
                backoff = 500;
                wait = config.interval;
            } else {
                const hasFreshPrices = await session(connect(), publisher, signal, log);
                if (hasFreshPrices) backoff = 500;
                wait = backoff;
                backoff = Math.min(30000, backoff * 2);
            }
        } catch (error) {
            log("error", String(error));
            wait = backoff;
            backoff = Math.min(30000, backoff * 2);
        }
        if (signal.aborted) return;
        if (config.mode === "binance") log("warn", "Reconnecting in " + wait + " ms");
        try {
            await delay(wait, undefined, { signal });
        } catch (error) {
            if (!signal.aborted) throw error;
        }
    }
}

function session(socket: WebSocket, publisher: PricePublisher, signal: AbortSignal, log: Logger) {
    const started = Date.now();
    const seen = new Map<MarketId, number>();
    let healthy = false;
    let closed = false;
    let pending = 0;
    let writes = Promise.resolve();
    return new Promise<boolean>((resolve) => {
        function stop() {
            if (closed) return;
            closed = true;
            clearInterval(watchdog);
            signal.removeEventListener("abort", stop);
            socket.close();
            // Drain the in-flight write before opening another connection.
            void writes.then(() => {
                // A single silent symbol must not extend the outage for active markets.
                const now = Date.now();
                resolve([...seen.values()].some((time) => now - time <= maxPriceAgeMs));
            });
        }
        const watchdog = setInterval(() => {
            const stale = marketId.options.find(
                (id) => Date.now() - (seen.get(id) ?? started) > maxPriceAgeMs,
            );
            if (stale) {
                log("warn", "Price feed stale", { marketId: stale });
                stop();
            }
        }, 500);
        signal.addEventListener("abort", stop, { once: true });
        socket.onclose = stop;
        socket.onerror = stop;
        socket.onmessage = (event) => {
            if (closed) return;
            const price = decodePrice(event.data);
            if (!price) return;
            // Bound queued work during a Redis slowdown. Reconnect for fresh data.
            if (pending >= 18) {
                log("warn", "Price publisher stalled");
                stop();
                return;
            }
            pending++;
            writes = writes
                .then(async () => {
                    if (closed) return;
                    if (await publisher.publish(price)) {
                        seen.set(price.marketId, price.sourceTime);
                        if (!healthy && seen.size === marketId.options.length) {
                            healthy = true;
                            log("info", "All price streams active");
                        }
                    }
                })
                .catch((error) => {
                    log("error", String(error));
                    stop();
                })
                .finally(() => {
                    pending--;
                });
        };
    });
}
