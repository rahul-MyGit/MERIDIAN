import { divide, scale } from "@meridian/math";
import type { loadFeeConfig } from "@meridian/config";

export type FeeSchedule = ReturnType<typeof loadFeeConfig>;

export function fee(cost: bigint, bps: number) {
    return divide(cost * BigInt(bps), 10000n * scale, "ceil");
}
