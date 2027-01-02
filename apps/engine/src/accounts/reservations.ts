import type { MarketId, Reservation } from "@meridian/types";
import { formatDecimal } from "@meridian/math";
import { recordId } from "../events";
import type { BalanceManager } from "./balances";

interface Hold {
    accountId: string;
    orderId: string;
    marketId: MarketId;
    amount: bigint;
    remaining: bigint;
    status: Reservation["status"];
}

export class ReservationManager {
    private holds = new Map<string, Hold>();
    private executions = new Map<string, bigint>();

    constructor(private readonly balances: BalanceManager) {}

    reserve(accountId: string, orderId: string, marketId: MarketId, amount: bigint) {
        const previous = this.holds.get(orderId);
        if (previous) {
            if (
                previous.accountId !== accountId ||
                previous.amount !== amount ||
                previous.marketId !== marketId
            )
                throw new Error("Conflicting reservation");
            return false;
        }
        if (!this.balances.move("reserve/" + orderId, accountId, "available", "reserved", amount))
            return false;
        this.holds.set(orderId, {
            accountId,
            orderId,
            marketId,
            amount,
            remaining: amount,
            status: "active",
        });
        return true;
    }

    consume(orderId: string, executionId: string, amount: bigint) {
        const hold = this.requireHold(orderId);
        const key = "fill/" + orderId + "/" + executionId;
        const previous = this.executions.get(key);
        if (previous !== undefined) {
            if (previous !== amount) throw new Error("Conflicting execution");
            return false;
        }
        if (amount <= 0n || amount > hold.remaining)
            throw new Error("Invalid reservation consumption");
        this.move(hold, key, "positionMargin", amount);
        this.executions.set(key, amount);
        return true;
    }

    releaseFee(orderId: string, tradeId: string, amount: bigint) {
        const hold = this.requireHold(orderId);
        if (amount <= 0n || amount > hold.remaining) throw new Error("Invalid maker fee");
        this.move(hold, "fee/" + orderId + "/" + tradeId, "available", amount);
        if (!hold.remaining) hold.status = "consumed";
    }

    release(orderId: string) {
        const hold = this.requireHold(orderId);
        if (!hold.remaining) return false;
        this.move(hold, "release/" + orderId, "available", hold.remaining);
        return true;
    }

    read(orderId: string): Reservation {
        const hold = this.requireHold(orderId);
        return {
            orderId,
            accountId: hold.accountId,
            reservationId: recordId(orderId, "reservation"),
            amount: formatDecimal(hold.amount),
            remaining: formatDecimal(hold.remaining),
            status: hold.status,
        };
    }

    totals() {
        const result = new Map<string, bigint>();
        for (const hold of this.holds.values())
            result.set(hold.accountId, (result.get(hold.accountId) ?? 0n) + hold.remaining);
        return result;
    }

    private requireHold(orderId: string) {
        const hold = this.holds.get(orderId);
        if (!hold) throw new Error("Unknown reservation");
        return hold;
    }

    private move(hold: Hold, key: string, to: "available" | "positionMargin", amount: bigint) {
        if (!this.balances.move(key, hold.accountId, "reserved", to, amount))
            throw new Error("Reservation balance mismatch");
        hold.remaining -= amount;
        if (!hold.remaining) hold.status = to === "available" ? "released" : "consumed";
    }
}
