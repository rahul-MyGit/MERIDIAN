import { expect, it } from "vitest";
import { scale, parseDecimal, formatDecimal } from "@meridian/math";
import { maintenance, markets, RiskManager } from "./src/risk";
import { marketId } from "@meridian/types";
import { createId } from "@meridian/shared-types";

it("applies progressive maintenance and rounds fractional units up", () => {
    expect(maintenance(50000n * scale)).toBe(250n * scale);
    expect(maintenance(50000n * scale + 1n)).toBe(250n * scale + 1n);
    expect(maintenance(50001n * scale)).toBe(parseDecimal("250.01"));
    expect(maintenance(250000n * scale)).toBe(2250n * scale);
    expect(maintenance(250001n * scale)).toBe(parseDecimal("2250.02"));
});

it.each(marketId.options)("enforces size and precision for %s", (id) => {
    const risk = new RiskManager();
    const { lot, tick, maxQuantity } = markets[id];
    const request = {
        type: "limit",
        marketId: id,
        side: "buy",
        clientOrderId: createId(),
        price: "100",
        quantity: "1",
        leverage: 10,
    } as const;
    for (const quantity of [lot, maxQuantity])
        expect(risk.validate({ ...request, quantity: formatDecimal(quantity) }).quantity).toBe(
            quantity,
        );
    for (const quantity of [lot - 1n, lot + 1n, maxQuantity + lot])
        expect(() => risk.validate({ ...request, quantity: formatDecimal(quantity) })).toThrow();
    expect(() => risk.validate({ ...request, price: formatDecimal(tick + 1n) })).toThrow();
    expect(() => risk.validate({ ...request, leverage: 11 })).toThrow();
});
