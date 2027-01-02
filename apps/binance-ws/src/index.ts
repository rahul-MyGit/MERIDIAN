import { loadConfig, loadFundingConfig } from "@meridian/config";
import { createLogger } from "@meridian/logger";
import { ExchangeStreams } from "@meridian/redis";
import { runFeed } from "./feed";
import { loadFeed, PricePublisher } from "./prices";

const config = loadFeed(process.env);
const log = createLogger("binance-ws", loadConfig().LOG_LEVEL);

if (config.mode !== "off") {
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    process.once("SIGTERM", () => controller.abort());
    const funding = loadFundingConfig();
    const streams = new ExchangeStreams();
    const publisher = new PricePublisher((command) => streams.submit(command), funding.intervalMs);
    log("info", "Starting " + config.mode + " price feed");
    try {
        await runFeed(config, publisher, controller.signal, log);
    } finally {
        streams.close();
    }
}
