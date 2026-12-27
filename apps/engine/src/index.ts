import { loadConfig } from "@meridian/config";
import { createLogger } from "@meridian/logger";

const config = loadConfig();
const log = createLogger("engine", config.LOG_LEVEL);
log("info", "Meridian engine workspace ready.");
