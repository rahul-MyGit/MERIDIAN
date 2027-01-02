import { expect, it } from "vitest";
import { createId } from "@meridian/shared-types";
import { batches } from "./src/batch";

const event = {
    version: 1,
    eventId: createId(),
    commandId: createId(),
    correlationId: createId(),
    occurredAt: 1,
    sequence: 1,
    type: "command.rejected",
    data: { code: "STALE_PRICE", message: "Stale" },
};

it("isolates corrupt rows without losing surrounding commands", () => {
    const valid = { id: "1-0", fields: ["data", JSON.stringify([event])] };
    const bad = { id: "2-0", fields: ["data", "{"] };
    expect([...batches([valid, bad, { ...valid, id: "3-0" }])]).toMatchObject([
        [{ id: "1-0" }],
        { row: bad, reason: "Invalid JSON" },
        [{ id: "3-0" }],
    ]);
});

it("keeps oversized commands intact and rejects gaps within commands", () => {
    const events = Array.from({ length: 501 }, (_, index) => ({
        ...event,
        eventId: createId(),
        sequence: index + 1,
    }));
    const row = { id: "1-0", fields: ["data", JSON.stringify(events)] };
    const invalid = { id: "2-0", fields: ["data", JSON.stringify([events[0], events[2]])] };
    expect([...batches([row, invalid])]).toMatchObject([
        [{ events }],
        { row: invalid, reason: "Inconsistent command batch" },
    ]);
});
