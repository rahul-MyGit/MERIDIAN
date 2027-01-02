import { engineEvent, type EngineEvent } from "@meridian/shared-types";
import type { RecordBatch } from "./consumer";

export interface Batch {
    id: string;
    events: EngineEvent[];
}

export function decode({ id, fields }: RecordBatch[number]): Batch {
    if (fields?.length !== 2 || fields[0] !== "data" || !fields[1])
        throw new Error("Missing event data");
    const events = engineEvent.array().nonempty().parse(JSON.parse(fields[1]));
    const first = events[0]!;
    if (events.some((event) => event.type === "balance.updated") && !first.journal?.length)
        throw new Error("Balance update without journal");
    if (events.some((event, index) => index > 0 && event.journal))
        throw new Error("Misplaced journal");
    for (const [index, event] of events.entries()) {
        if (
            event.commandId !== first.commandId ||
            event.correlationId !== first.correlationId ||
            event.sequence !== first.sequence + index
        )
            throw new Error("Inconsistent command batch");
    }
    return { id, events };
}

// Keep a command atomic even when it exceeds the target batch size.
export function* batches(rows: RecordBatch) {
    let batch: Batch[] = [];
    let size = 0;
    for (const row of rows) {
        let entry: Batch;
        try {
            entry = decode(row);
        } catch (error) {
            if (batch.length) yield batch;
            batch = [];
            size = 0;
            yield {
                row,
                reason:
                    error instanceof SyntaxError
                        ? "Invalid JSON"
                        : error instanceof Error && error.name === "Error"
                          ? error.message
                          : "Invalid engine event",
            };
            continue;
        }
        if (size && size + entry.events.length > 500) {
            yield batch;
            batch = [];
            size = 0;
        }
        batch.push(entry);
        size += entry.events.length;
    }
    if (batch.length) yield batch;
}
