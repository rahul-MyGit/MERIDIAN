import { divide, parseDecimal, scale } from "@meridian/math";
import { maxPriceAgeMs, type PriceUpdate } from "@meridian/types";

export class PremiumWindow {
    private time = 0;
    private premium = 0n;
    private weighted = 0n;
    private complete = false;
    boundary: number;
    rate: bigint | undefined;

    constructor(
        private readonly interval: number,
        private readonly cap: bigint,
        first: PriceUpdate,
    ) {
        this.boundary = first.sourceTime - (first.sourceTime % interval);
        this.complete = first.sourceTime === this.boundary;
        this.record(first);
    }

    // Hold the previous premium until the next sample. Never use the
    // first price after a boundary to price time before it.
    sample(price: PriceUpdate) {
        const end = price.sourceTime;
        const start = end - (end % this.interval);
        const fresh = end - this.time <= maxPriceAgeMs;
        if (start !== this.boundary) {
            this.rate = undefined;
            if (fresh && this.complete && start === this.boundary + this.interval) {
                const weighted = this.weighted + this.premium * BigInt(start - this.time);
                const average = divide(weighted, BigInt(this.interval), "nearest");
                this.rate =
                    average > this.cap ? this.cap : average < -this.cap ? -this.cap : average;
            }
            this.boundary = start;
            this.complete = fresh || end === start;
            this.weighted = this.premium * BigInt(end - start);
        } else {
            if (!fresh) this.complete = false;
            this.weighted += this.premium * BigInt(end - this.time);
        }
        this.record(price);
    }

    private record(price: PriceUpdate) {
        const index = parseDecimal(price.indexPrice);
        this.premium = divide((parseDecimal(price.markPrice) - index) * scale, index, "nearest");
        this.time = price.sourceTime;
    }
}
