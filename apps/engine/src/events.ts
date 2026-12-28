import { createHash } from "node:crypto";
import type { EngineEvent, ErrorCode } from "@meridian/shared-types";

type Payload<T> = T extends EngineEvent ? Pick<T, "type" | "data"> : never;
export type Change = Payload<EngineEvent>;

export function reject(code: ErrorCode, message: string): Change[] {
    return [{ type: "command.rejected", data: { code, message } }];
}

// Generate stable UUIDv8 identifiers from the command and the record's role.
export function recordId(commandId: string, role: string) {
    const bytes = createHash("sha256")
        .update(commandId + "/" + role)
        .digest();
    bytes[6] = (bytes.readUInt8(6) & 15) | 128;
    bytes[8] = (bytes.readUInt8(8) & 63) | 128;
    const hex = bytes.toString("hex", 0, 16);
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
    ].join("-");
}
