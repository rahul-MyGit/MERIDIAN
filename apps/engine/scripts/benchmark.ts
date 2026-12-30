import { createId, type EngineCommand } from "@meridian/shared-types";
import { Engine } from "../src/engine";

const pairs = 5000;
const engine = new Engine(true);
const buyer = createId();
const seller = createId();

function headers() {
    return { version: 1, commandId: createId(), correlationId: createId(), receivedAt: 1 } as const;
}

for (const accountId of [buyer, seller]) {
    engine.apply({ ...headers(), type: "demo.credit", accountId, data: { amount: "1000000" } }, 1);
}

engine.apply(
    {
        ...headers(),
        type: "price.update",
        data: { marketId: "BTCUSD", markPrice: "100", indexPrice: "100", sourceTime: 1 },
    },
    1,
);

function order(side: "buy" | "sell"): EngineCommand {
    return {
        ...headers(),
        type: "order.create",
        accountId: side === "buy" ? buyer : seller,
        expiresAt: 1000,
        data: {
            clientOrderId: createId(),
            marketId: "BTCUSD",
            type: "limit",
            price: "100",
            quantity: "1",
            side,
            leverage: 1,
        },
    };
}

const commands = Array.from({ length: pairs }, () => [order("sell"), order("buy")]).flat();
const samples: number[] = [];
let trades = 0;
const start = performance.now();
for (const command of commands) {
    const before = performance.now();
    const events = engine.apply(command, 2);
    samples.push(performance.now() - before);
    for (const event of events) if (event.type === "trade.executed") trades++;
}
const seconds = (performance.now() - start) / 1000;
if (trades !== pairs) throw new Error("Benchmark fill count mismatch");
engine.reconcile();
samples.sort((a, b) => a - b);
function micros(percentile: number) {
    return Math.round(samples[Math.ceil(percentile * samples.length) - 1]! * 1000);
}
console.info({
    commands: commands.length,
    trades,
    commandsPerSecond: Math.round(commands.length / seconds),
    p50us: micros(0.5),
    p95us: micros(0.95),
    p99us: micros(0.99),
});
