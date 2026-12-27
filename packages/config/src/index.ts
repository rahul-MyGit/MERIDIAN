import { logLevels } from "@meridian/logger";
import { z } from "zod";

const config = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(logLevels).default("info"),
});

export function loadConfig(env: Record<string, string | undefined> = process.env) {
    return config.parse(env);
}

const port = z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.int().min(1).max(65535));

export function loadDatabaseConfig(env: Record<string, string | undefined> = process.env) {
    return {
        port: port.parse(env.MERIDIAN_DB_PORT || "55433"),
        password: env.MERIDIAN_DB_PASSWORD || "meridian_local",
    };
}

export function loadRedisConfig(env: Record<string, string | undefined> = process.env) {
    return { port: port.parse(env.MERIDIAN_REDIS_PORT || "56380") };
}
