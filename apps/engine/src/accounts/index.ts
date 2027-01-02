import { BalanceManager } from "./balances";
import { ReservationManager } from "./reservations";

export class AccountManager {
    private readonly balances = new BalanceManager();
    readonly reservations = new ReservationManager(this.balances);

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

    reconcile(margins?: Map<string, bigint>) {
        return this.balances.reconcile(this.reservations.totals(), margins);
    }
}
