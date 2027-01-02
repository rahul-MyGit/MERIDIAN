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

export function loadFundingConfig(env: Record<string, string | undefined> = process.env) {
    return {
        intervalMs: z.coerce
            .number()
            .int()
            .min(1000)
            .max(86400000)
            .parse(env.MERIDIAN_FUNDING_INTERVAL_MS ?? 28800000),
        capBps: z.coerce
            .number()
            .int()
            .min(0)
            .max(10000)
            .parse(env.MERIDIAN_FUNDING_CAP_BPS ?? 75),
    };
}

export function loadFeeConfig(env: Record<string, string | undefined> = process.env) {
    const bps = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(10000));
    return {
        maker: bps.parse(env.MERIDIAN_MAKER_BPS ?? "2"),
        taker: bps.parse(env.MERIDIAN_TAKER_BPS ?? "5"),
        liquidation: bps.parse(env.MERIDIAN_LIQUIDATION_BPS ?? "25"),
    };
}
