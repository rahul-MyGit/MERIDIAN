import { loadRedisConfig } from "@meridian/config";
import { Redis } from "ioredis";

export function connectRedis() {
    return new Redis({
        host: "127.0.0.1",
        port: loadRedisConfig().port,
        connectTimeout: 3000,
        commandTimeout: 5000,
        maxRetriesPerRequest: 1,
        autoResendUnfulfilledCommands: false,
    });
}
