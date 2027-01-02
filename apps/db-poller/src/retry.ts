import { setTimeout as sleep } from "node:timers/promises";

const transient = new Set([
    "P1001",
    "P1002",
    "P1008",
    "P1017",
    "P2024",
    "P2034",
    "40001",
    "40P01",
    "57P01",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
]);

function retryable(error: unknown) {
    if (!(error instanceof Error)) return false;
    if ("code" in error && transient.has(String(error.code))) return true;
    return /^(Connection is closed|Command timed out|Reached the max retries per request|TRYAGAIN|LOADING)/.test(
        error.message,
    );
}

export async function retry(work: () => Promise<void>, signal: AbortSignal) {
    for (let attempt = 0; !signal.aborted; attempt++) {
        try {
            return await work();
        } catch (error) {
            if (!retryable(error) || attempt >= 5) throw error;
            await sleep(100 * 2 ** attempt);
        }
    }
}
