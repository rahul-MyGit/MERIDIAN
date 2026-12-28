import assert from "node:assert/strict";
import { ExchangeStreams } from "@meridian/redis";
import { createId } from "@meridian/shared-types";

// Exercise the built artifact. Bun can inline NODE_ENV differently from the runtime.
if (process.env.TEST_REDIS !== "1" || !process.env.MERIDIAN_REDIS_PORT)
    throw new Error("Use a disposable Redis instance");
for (const environment of ["test", "production"] as const) {
    const api = new ExchangeStreams(environment);
    const processHandle = Bun.spawn(["bun", "dist/index.js"], {
        env: { ...process.env, NODE_ENV: environment },
        stdout: "inherit",
        stderr: "inherit",
    });
    try {
        const events = await api.request({
            type: "demo.credit",
            version: 1,
            accountId: createId(),
            commandId: createId(),
            correlationId: createId(),
            receivedAt: Date.now(),
            data: { amount: "100" },
        });
        assert.equal(
            events[0]?.type,
            environment === "test" ? "balance.updated" : "command.rejected",
        );
        console.info(environment, events[0]?.type);
    } finally {
        api.close();
        processHandle.kill("SIGTERM");
        await processHandle.exited;
    }
    assert.equal(processHandle.exitCode, 0);
}
