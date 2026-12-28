import { loadConfig } from "@meridian/config";
import { createLogger } from "@meridian/logger";
import { EngineRunner } from "./runner";

const config = loadConfig();
const log = createLogger("engine", config.LOG_LEVEL);
const controller = new AbortController();
const runner = new EngineRunner(undefined, config.NODE_ENV !== "production");

process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());
process.on("SIGUSR2", () => log("info", JSON.stringify(runner.health)));

log("info", "Starting ordered command processing");
await runner.run(controller.signal);
log("info", "Engine stopped");
