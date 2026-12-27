import { loadDatabaseConfig, loadRedisConfig } from "@meridian/config";
import { expect, it } from "vitest";

it("uses Compose defaults for missing and empty settings", () => {
    expect(loadDatabaseConfig({})).toEqual({ port: 55433, password: "meridian_local" });
    expect(loadRedisConfig({ MERIDIAN_REDIS_PORT: "" })).toEqual({ port: 56380 });
});

it("reads local overrides independently for each service", () => {
    const env = {
        MERIDIAN_DB_PORT: "5432",
        MERIDIAN_DB_PASSWORD: "local",
        MERIDIAN_REDIS_PORT: "6379",
    };

    expect(loadDatabaseConfig(env)).toEqual({ port: 5432, password: "local" });
    expect(loadRedisConfig(env)).toEqual({ port: 6379 });
});

it.each(["0", "-1", "65536", "1.2", "1e3", "5432abc"])("rejects invalid port %s", (port) => {
    expect(() => loadDatabaseConfig({ MERIDIAN_DB_PORT: port })).toThrow();
    expect(() => loadRedisConfig({ MERIDIAN_REDIS_PORT: port })).toThrow();
});
