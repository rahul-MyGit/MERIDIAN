export const decimals = 18;
export const scale = 10n ** BigInt(decimals);

export function parseDecimal(value: string): bigint {
    if (typeof value !== "string" || value.length > 64 || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) {
        throw new RangeError("Expected a plain decimal string");
    }

    const negative = value.startsWith("-");
    const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
    if (fraction.length > decimals) throw new RangeError("Too many decimal places");

    const units = BigInt(whole + fraction.padEnd(decimals, "0"));
    return negative ? -units : units;
}

export function formatDecimal(units: bigint): string {
    const magnitude = units < 0n ? -units : units;
    const fraction = (magnitude % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
    return (
        (units < 0n ? "-" : "") + (magnitude / scale).toString() + (fraction ? "." + fraction : "")
    );
}

// Encode fixed-point fields as decimal strings. Use only for objects whose bigint fields are amounts.
export function serializeAmounts(value: object): string {
    return JSON.stringify(value, (_, field) =>
        typeof field === "bigint" ? formatDecimal(field) : field,
    );
}

export type Rounding = "floor" | "ceil" | "nearest";

export function divide(numerator: bigint, denominator: bigint, rounding: Rounding): bigint {
    if (denominator <= 0n) throw new RangeError("Divisor must be positive");
    const result = numerator / denominator;
    const remainder = numerator % denominator;
    if (remainder === 0n) return result;

    if (rounding === "floor") return remainder < 0n ? result - 1n : result;
    if (rounding === "ceil") return remainder > 0n ? result + 1n : result;

    // Ties go away from zero so opposite PnL values cancel exactly.
    const sign = remainder < 0n ? -1n : 1n;
    return remainder * sign * 2n >= denominator ? result + sign : result;
}

export function toSteps(value: bigint, increment: bigint): bigint {
    if (increment <= 0n || value < 0n || value % increment !== 0n) {
        throw new RangeError("Value must be a nonnegative multiple of the tick or lot size");
    }
    return value / increment;
}

export function fromSteps(count: bigint, increment: bigint): bigint {
    if (increment <= 0n || count < 0n) throw new RangeError("Invalid step count or increment");
    return count * increment;
}
