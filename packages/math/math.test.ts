import { expect, it } from "vitest";
import {
    averageEntryPrice,
    divide,
    formatDecimal,
    fromSteps,
    initialMargin,
    maintenanceMargin,
    notional,
    parseDecimal,
    realizedPnl,
    scale,
    serializeAmounts,
    toSteps,
    unrealizedPnl,
} from "./src";

it("round trips wire amounts without losing the smallest unit", () => {
    const price = "9007199254740993.000000000000000001";
    const data = { price: parseDecimal(price), amounts: [1n, -scale, 0n] };
    expect(JSON.parse(serializeAmounts(data))).toEqual({
        price,
        amounts: ["0.000000000000000001", "-1", "0"],
    });
    expect(formatDecimal(parseDecimal("-0.000"))).toBe("0");
    expect(formatDecimal(parseDecimal("-12.3400"))).toBe("-12.34");
});

it.each(["", "1e-8", "1.", ".4", " 1", "01", "0.0000000000000000001", "9".repeat(65)])(
    "rejects malformed or over-precise amounts %j",
    (value) => {
        expect(() => parseDecimal(value)).toThrow(RangeError);
    },
);

it("rounds signed values explicitly, including ties", () => {
    expect(divide(-5n, 2n, "floor")).toBe(-3n);
    expect(divide(-5n, 2n, "ceil")).toBe(-2n);
    expect(divide(5n, 2n, "nearest")).toBe(3n);
    expect(divide(-5n, 2n, "nearest")).toBe(-3n);
    expect(divide(-4n, 3n, "nearest")).toBe(-1n);
    expect(() => divide(1n, 0n, "ceil")).toThrow();
});

it.each([
    ["100.25", "0.05", 2005n],
    ["0.003", "0.001", 3n],
] as const)("converts %s to exact ticks or lots", (value, step, count) => {
    const increment = parseDecimal(step);
    expect(toSteps(parseDecimal(value), increment)).toBe(count);
    expect(fromSteps(count, increment)).toBe(parseDecimal(value));
    expect(() => toSteps(parseDecimal(value) + 1n, increment)).toThrow();
});

it("calculates linear notional and collateral requirements", () => {
    const trade = { price: parseDecimal("62500.50"), quantity: parseDecimal("0.01") };
    expect(notional(trade)).toBe(parseDecimal("625.005"));
    expect(initialMargin(trade, 5n)).toBe(parseDecimal("125.001"));
    expect(maintenanceMargin(trade, 50n)).toBe(parseDecimal("3.125025"));
    const tiny = { price: 1n, quantity: 1n };
    expect(notional(tiny)).toBe(0n);
    expect(initialMargin(tiny, 10n)).toBe(1n);
    expect(maintenanceMargin(tiny, 1n)).toBe(1n);
});

it("rounds the weighted entry once across all fills", () => {
    expect(
        averageEntryPrice([
            { price: 100n * scale, quantity: scale },
            { price: 110n * scale, quantity: 3n * scale },
        ]),
    ).toBe(parseDecimal("107.5"));
    expect(
        averageEntryPrice([
            { price: 1n, quantity: 1n },
            { price: 2n, quantity: 1n },
        ]),
    ).toBe(2n);
});

it("distinguishes partial realized PnL from full mark-to-market PnL", () => {
    const long = { direction: "long", entryPrice: 100n * scale, quantity: 2n * scale } as const;
    const short = { ...long, direction: "short" } as const;
    expect(realizedPnl(long, 110n * scale, scale / 2n)).toBe(5n * scale);
    expect(realizedPnl(short, 110n * scale, scale / 2n)).toBe(-5n * scale);
    expect(unrealizedPnl(long, 90n * scale)).toBe(-20n * scale);
    expect(unrealizedPnl(short, 90n * scale)).toBe(20n * scale);
    expect(() => realizedPnl(long, scale, long.quantity + 1n)).toThrow();
});

it("rejects invalid trade inputs", () => {
    const trade = { price: scale, quantity: scale };
    expect(() => initialMargin(trade, 0n)).toThrow();
    expect(() => maintenanceMargin(trade, 10001n)).toThrow();
    expect(() => notional({ ...trade, price: -1n })).toThrow();
    expect(() => notional({ ...trade, quantity: 0n })).toThrow();
    expect(() => averageEntryPrice([])).toThrow();
    expect(() => fromSteps(-1n, 1n)).toThrow();
    expect(() => toSteps(1n, 0n)).toThrow();
});
