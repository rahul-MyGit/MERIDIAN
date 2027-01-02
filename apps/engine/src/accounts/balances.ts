import { formatDecimal } from "@meridian/math";
import type { Account } from "@meridian/types";

import type { Transfer } from "@meridian/shared-types";
import { recordId } from "../events";

type Bucket = "available" | "reserved" | "positionMargin";
type Balance = Record<Bucket, bigint>;
interface Entry {
    accountId: string;
    bucket: Bucket;
    amount: bigint;
}
const clearing = "pnl-clearing";
const treasury = "demo-treasury";
const empty = (): Balance => ({ available: 0n, reserved: 0n, positionMargin: 0n });

export class BalanceManager {
    private balances = new Map<string, Balance>();
    private journal = new Map<string, readonly [Entry, Entry]>();

    private pending: Transfer[] = [];

    takeTransfers() {
        const transfers = this.pending;
        this.pending = [];
        return transfers;
    }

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
        return this.transfer(key, debit, credit);
    }

    canSettle(accountId: string, availableChange: bigint, pnl: bigint) {
        const { available, reserved, positionMargin } = this.balances.get(accountId) ?? empty();
        return (
            available + availableChange >= 0n &&
            available + reserved + positionMargin + pnl < 10n ** 63n
        );
    }

    settle(accountId: string, tradeId: string, released: bigint, pnl: bigint) {
        const key = tradeId + "/" + accountId;
        if (
            released &&
            !this.move("unlock/" + key, accountId, "positionMargin", "available", released)
        )
            throw new Error("Position margin mismatch");
        if (!pnl) return;
        // Realized gains and losses can arrive on different trades.
        const amount = pnl > 0n ? pnl : -pnl;
        const debit: Entry = {
            accountId: pnl > 0n ? clearing : accountId,
            bucket: "available",
            amount: -amount,
        };
        const credit: Entry = {
            accountId: pnl > 0n ? accountId : clearing,
            bucket: "available",
            amount,
        };
        if (!this.transfer("pnl/" + key, debit, credit)) throw new Error("Settlement mismatch");
    }

    postFunding(transactionId: string, accountId: string, delta: bigint) {
        if (!delta) return;
        const pool = "funding-clearing";
        const amount = delta > 0n ? delta : -delta;
        const debit: Entry = {
            accountId: delta > 0n ? pool : accountId,
            bucket: "positionMargin",
            amount: -amount,
        };
        const credit: Entry = {
            accountId: delta > 0n ? accountId : pool,
            bucket: "positionMargin",
            amount,
        };
        if (!this.transfer("funding/" + transactionId, debit, credit))
            throw new Error("Funding settlement mismatch");
    }

    pay(key: string, from: string, to: string, amount: bigint) {
        if (amount <= 0n || from === to) throw new Error("Invalid payment");
        const posted = this.transfer(
            key,
            { accountId: from, bucket: "available", amount: -amount },
            { accountId: to, bucket: "available", amount },
        );
        if (!posted) throw new Error("Payment mismatch");
    }

    private transfer(key: string, debit: Entry, credit: Entry) {
        const previous = this.journal.get(key);
        if (previous) {
            const [a, b] = previous;
            if (
                a.accountId !== debit.accountId ||
                a.bucket !== debit.bucket ||
                b.accountId !== credit.accountId ||
                b.bucket !== credit.bucket ||
                b.amount !== credit.amount
            )
                throw new Error("Conflicting transfer");
            return false;
        }
        const source = this.balances.get(debit.accountId) ?? empty();
        const target =
            debit.accountId === credit.accountId
                ? source
                : (this.balances.get(credit.accountId) ?? empty());
        const external = debit.accountId === treasury || debit.accountId === clearing;
        if (!external && source[debit.bucket] < credit.amount) return false;
        if (
            external &&
            target.available + target.reserved + target.positionMargin + credit.amount >= 10n ** 63n
        )
            throw new RangeError("Account limit exceeded");
        source[debit.bucket] += debit.amount;
        target[credit.bucket] += credit.amount;
        this.balances.set(debit.accountId, source);
        this.balances.set(credit.accountId, target);
        this.journal.set(key, [debit, credit]);
        this.pending.push({
            transactionId: key.startsWith("funding/") ? key.slice(8) : recordId(key, "ledger"),
            key,
            debit: { accountId: debit.accountId, bucket: debit.bucket },
            credit: { accountId: credit.accountId, bucket: credit.bucket },
            amount: formatDecimal(credit.amount),
        });
        return true;
    }

    reconcile(held: Map<string, bigint>, margins?: Map<string, bigint>, expectedClearing?: bigint) {
        const totals = new Map<string, Balance>();
        for (const entries of this.journal.values()) {
            if (entries[0].amount + entries[1].amount !== 0n) throw new Error("Unbalanced journal");
            for (const entry of entries) {
                const balance = totals.get(entry.accountId) ?? empty();
                balance[entry.bucket] += entry.amount;
                totals.set(entry.accountId, balance);
            }
        }
        if (
            expectedClearing !== undefined &&
            (this.balances.get(clearing)?.available ?? 0n) !== expectedClearing
        )
            throw new Error("PnL clearing mismatch");
        let net = 0n;
        for (const [id, balance] of this.balances) {
            net += balance.available + balance.reserved + balance.positionMargin;
            if (id !== treasury && id !== clearing && balance.available < 0n)
                throw new Error("Negative account balance");
            const total = totals.get(id);
            if (
                !total ||
                (margins && balance.positionMargin !== (margins.get(id) ?? 0n)) ||
                total.available !== balance.available ||
                total.reserved !== balance.reserved ||
                total.positionMargin !== balance.positionMargin ||
                balance.reserved !== (held.get(id) ?? 0n)
            ) {
                throw new Error("Account reconciliation failed");
            }
        }
        if (net !== 0n) throw new Error("Collateral not conserved");
        return this.journal.size;
    }
}
