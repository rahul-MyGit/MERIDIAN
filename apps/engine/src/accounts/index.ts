import type { MarketId } from "@meridian/types";
import { formatDecimal, parseDecimal } from "@meridian/math";
import type { Change } from "../events";
import { BalanceManager } from "./balances";
import { ReservationManager } from "./reservations";

export class AccountManager {
    private readonly balances = new BalanceManager();
    readonly reservations = new ReservationManager(this.balances);

    takeTransfers() {
        return this.balances.takeTransfers();
    }

    totals() {
        return {
            insurance: this.read("insurance").available,
            maker: this.read("maker-fees").available,
            taker: this.read("taker-fees").available,
        };
    }

    insure(accountId: string, tradeId: string, amount: bigint) {
        this.balances.pay("premium/" + tradeId, accountId, "insurance", amount);
    }

    insuranceAvailable() {
        return parseDecimal(this.read("insurance").available);
    }

    cover(accountId: string, marketId: MarketId, executionId: string, amount: bigint): Change {
        this.balances.pay("coverage/" + executionId, "insurance", "pnl-clearing", amount);
        return {
            type: "insurance.paid",
            data: { accountId, marketId, executionId, amount: formatDecimal(amount) },
        };
    }

    collect(accountId: string, tradeId: string, role: "maker" | "taker", amount: bigint): Change {
        this.balances.pay(role + "/" + tradeId, accountId, role + "-fees", amount);
        return {
            type: "fee.charged",
            data: { accountId, tradeId, role, amount: formatDecimal(amount) },
        };
    }

    creditDemo(accountId: string, commandId: string, amount: bigint) {
        return this.balances.move("credit/" + commandId, accountId, "demo", "available", amount);
    }

    read(accountId: string) {
        return this.balances.read(accountId);
    }

    canSettle(accountId: string, availableChange: bigint, pnl: bigint) {
        return this.balances.canSettle(accountId, availableChange, pnl);
    }

    settle(accountId: string, tradeId: string, released: bigint, pnl: bigint) {
        this.balances.settle(accountId, tradeId, released, pnl);
    }

    postFunding(transactionId: string, accountId: string, delta: bigint) {
        this.balances.postFunding(transactionId, accountId, delta);
    }

    reconcile(margins?: Map<string, bigint>, expectedClearing?: bigint) {
        return this.balances.reconcile(this.reservations.totals(), margins, expectedClearing);
    }
}
