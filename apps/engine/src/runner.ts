import { ExchangeStreams } from "@meridian/redis";
import { Engine } from "./engine";

export class EngineRunner {
    private readonly engine: Engine;
    private cursor = "0-0";
    private state: "idle" | "running" | "stopped" | "failed" = "idle";

    constructor(
        private readonly streams = new ExchangeStreams(),
        allowDemoCredits = false,
    ) {
        this.engine = new Engine(allowDemoCredits);
    }

    get health() {
        return { state: this.state, cursor: this.cursor, ...this.engine.health };
    }

    async run(signal: AbortSignal) {
        if (this.state !== "idle") throw new Error("Runner already started");
        this.state = "running";
        try {
            while (!signal.aborted) {
                const records = await this.streams.readCommands(this.cursor);
                for (const { id, command } of records) {
                    if (signal.aborted) break;
                    const now = await this.streams.processingTime(command);
                    const events = this.engine.apply(command, now);
                    await this.streams.publish(command, events);
                    this.cursor = id;
                }
            }
            this.state = "stopped";
        } catch (error) {
            this.state = "failed";
            throw error;
        } finally {
            this.streams.close();
        }
    }
}
