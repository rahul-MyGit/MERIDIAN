import { expect, it } from "vitest";
import { loadFeeConfig } from "@meridian/config";
import { scale, parseDecimal } from "@meridian/math";
import { fee } from "./src/fees";

it("validates basis points and rounds up at ledger precision", () => {
    expect(loadFeeConfig({})).toEqual({ maker: 2, taker: 5, liquidation: 25 });
    expect(loadFeeConfig({ MERIDIAN_MAKER_BPS: "0" }).maker).toBe(0);
    for (const value of ["-1", "0.5", "10001", ""])
        expect(() => loadFeeConfig({ MERIDIAN_TAKER_BPS: value })).toThrow();
    expect(fee(100n * scale * scale, 2)).toBe(parseDecimal("0.02"));
    expect(fee(1n, 1)).toBe(1n);
});
