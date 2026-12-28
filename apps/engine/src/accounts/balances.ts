import { formatDecimal } from "@meridian/math";
import type { Account } from "@meridian/types";

type Bucket = "available" | "reserved" | "positionMargin";
type Balance = Record<Bucket, bigint>;
interface Entry {
    accountId: string;
    bucket: Bucket;
    amount: bigint;
}
const treasury = "demo-treasury";
const empty = (): Balance => ({ available: 0n, reserved: 0n, positionMargin: 0n });

export class BalanceManager {
    private balances = new Map<string, Balance>();
    private journal = new Map<string, readonly [Entry, Entry]>();

    read(accountId: string): Account {
        const { available, reserved, positionMargin } = this.balances.get(accountId) ?? empty();
        return {
            accountId,
            available: formatDecimal(available),
            reserved: formatDecimal(reserved),
            positionMargin: formatDecimal(positionMargin),
        };
    }

    move(key: string, accountId: string, from: Bucket | "demo", to: Bucket, amount: bigint) {
        if (amount <= 0n || from === to || accountId === treasury)
            throw new Error("Invalid transfer");
        const debit: Entry = {
            accountId: from === "demo" ? treasury : accountId,
            bucket: from === "demo" ? "available" : from,
            amount: -amount,
        };
        const credit: Entry = { accountId, bucket: to, amount };
        const previous = this.journal.get(key);
        if (previous) {
            const [a, b] = previous;
            if (
                a.accountId !== debit.accountId ||
                a.bucket !== debit.bucket ||
                b.accountId !== accountId ||
                b.bucket !== to ||
                b.amount !== amount
            )
                throw new Error("Conflicting transfer");
            return false;
        }

        const balance = this.balances.get(accountId) ?? empty();
        const source = from === "demo" ? (this.balances.get(treasury) ?? empty()) : balance;
        if (from !== "demo" && source[debit.bucket] < amount) return false;
        // Bound total collateral so every future bucket combination fits the wire schema.
        if (
            from === "demo" &&
            balance.available + balance.reserved + balance.positionMargin + amount >= 10n ** 63n
        )
            throw new RangeError("Account limit exceeded");
        source[debit.bucket] -= amount;
        balance[to] += amount;
        this.balances.set(debit.accountId, source);
        this.balances.set(accountId, balance);
        this.journal.set(key, [debit, credit]);
        return true;
    }

    reconcile(held: Map<string, bigint>) {
        const totals = new Map<string, Balance>();
        for (const entries of this.journal.values()) {
            if (entries[0].amount + entries[1].amount !== 0n) throw new Error("Unbalanced journal");
            for (const entry of entries) {
                const balance = totals.get(entry.accountId) ?? empty();
                balance[entry.bucket] += entry.amount;
                totals.set(entry.accountId, balance);
            }
        }
        for (const [id, balance] of this.balances) {
            const total = totals.get(id);
            if (
                !total ||
                total.available !== balance.available ||
                total.reserved !== balance.reserved ||
                total.positionMargin !== balance.positionMargin ||
                balance.reserved !== (held.get(id) ?? 0n)
            ) {
                throw new Error("Account reconciliation failed");
            }
        }
        return this.journal.size;
    }
}
