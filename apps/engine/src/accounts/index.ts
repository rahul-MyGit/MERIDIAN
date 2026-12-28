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

    reconcile() {
        return this.balances.reconcile(this.reservations.totals());
    }
}
