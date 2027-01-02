import { deficit } from "../liquidation/deficit";
import { fee, type FeeSchedule } from "../fees";
import { checkFill } from "../risk";
import { divide, scale, formatDecimal } from "@meridian/math";
import type { MarketId, Order } from "@meridian/types";
import type { AccountManager } from "../accounts";
import type { Change } from "../events";
import { closingQuantity, planPosition, type PositionManager } from "../positions";

export function margin(cost: bigint, leverage: number) {
    return divide(cost, scale * BigInt(leverage), "ceil");
}

interface Party {
    accountId: string;
    orderId: string;
    side: Order["side"];
    leverage: number;
}

interface Projection {
    next: ReturnType<PositionManager["get"]>;
    availableChange: bigint;
    pnl: bigint;
}

type Settlement = ReturnType<SettlementPlan["fill"]>;

// A sweep can hit several resting orders from the same account. Stage all
// changes so a later loss cannot leave the first fills committed.
export class SettlementPlan {
    violation: string | undefined;
    private coverage = 0n;
    private readonly projected = new Map<string, Projection>();
    private readonly steps: { accountId: string; availableChange: bigint; pnl: bigint }[] = [];
    private readonly costs = new Map<string, bigint>();

    constructor(
        private readonly positions: PositionManager,
        private readonly marketId: MarketId,
        private readonly mark: bigint,
        private readonly fees: FeeSchedule,
        private readonly liquidation: boolean,
    ) {}

    fill(party: Party, price: bigint, quantity: bigint, makerCost?: bigint) {
        const { accountId, orderId, side, leverage } = party;
        const forced = this.liquidation && makerCost === undefined;
        const takerFee =
            !forced && makerCost === undefined ? fee(price * quantity, this.fees.taker) : 0n;
        const makerFee = makerCost === undefined ? 0n : fee(price * quantity, this.fees.maker);
        const prior = this.projected.get(accountId);
        const current = prior ? prior.next : this.positions.get(accountId, this.marketId);
        const closed = closingQuantity(current, side, quantity);
        // Resting orders already hold their full margin. An immediate close
        // needs no new collateral, even if the trader has no free balance.
        const before = makerCost ?? this.costs.get(orderId) ?? 0n;
        const afterClose = before + (makerCost === undefined ? 0n : closed * price);
        const cost = afterClose + (quantity - closed) * price;
        const consumed = margin(cost, leverage) - margin(before, leverage);
        const opening = margin(cost, leverage) - margin(afterClose, leverage);
        const result = planPosition(
            current,
            { accountId, marketId: this.marketId, side, price, quantity },
            opening,
            this.mark,
        );
        const proceeds = result.released + result.pnl;
        const estimate = forced ? fee(price * quantity, this.fees.liquidation) : 0n;
        const liquidationFee = proceeds <= 0n ? 0n : estimate < proceeds ? estimate : proceeds;
        // Only a forced reduction at the mark or better may spend insurance.
        const eligible =
            forced &&
            closed === quantity &&
            (side === "sell" ? price >= this.mark : price <= this.mark);
        const coverage = eligible ? deficit(result.released, result.pnl) : 0n;
        this.coverage += coverage;
        const net = result.pnl + coverage;
        this.violation ??= checkFill(current, result.next, this.mark, result.released, net);
        const released = result.released + consumed - opening;
        this.costs.set(orderId, cost);
        const projection = {
            next: result.next,
            availableChange:
                (prior?.availableChange ?? 0n) + released + net - takerFee - liquidationFee,
            pnl: (prior?.pnl ?? 0n) + net,
        };
        this.projected.set(accountId, projection);
        this.steps.push({ accountId, ...projection });
        return {
            accountId,
            orderId,
            coverage,
            liquidationFee,
            makerFee,
            takerFee,
            cost,
            consumed,
            released,
            pnl: net,
            next: result.next,
            updates: result.updates,
        };
    }

    // Check the residual as if it filled at its limit immediately. Its hold
    // is still reserved in full because the account can change before execution.
    canRest(accounts: AccountManager, party: Party, price: bigint, quantity: bigint, hold: bigint) {
        const prior = this.projected.get(party.accountId);
        const current = prior ? prior.next : this.positions.get(party.accountId, this.marketId);
        const closed = closingQuantity(current, party.side, quantity);

        const cost = this.cost(party.orderId);
        const opening = hold - margin(cost + closed * price, party.leverage);
        const result = planPosition(
            current,
            { ...party, marketId: this.marketId, price, quantity },
            opening,
            this.mark,
        );
        this.violation ??= checkFill(current, result.next, this.mark, result.released, result.pnl);
        const retained = margin(cost, party.leverage) + opening;
        return accounts.canSettle(
            party.accountId,
            (prior?.availableChange ?? 0n) + result.released + result.pnl - retained,
            (prior?.pnl ?? 0n) + result.pnl,
        );
    }

    cost(orderId: string) {
        return this.costs.get(orderId) ?? 0n;
    }

    canSettle(accounts: AccountManager, takerId: string, hold: bigint) {
        if (this.coverage && this.coverage > accounts.insuranceAvailable()) return false;
        for (const state of this.steps) {
            const id = state.accountId;
            const reserved = id === takerId ? hold : 0n;
            if (!accounts.canSettle(id, state.availableChange - reserved, state.pnl)) return false;
        }
        return true;
    }

    apply(accounts: AccountManager, tradeId: string, fill: Settlement): Change[] {
        const { accountId, orderId, consumed, released, pnl, next, updates } = fill;
        if (consumed) accounts.reservations.consume(orderId, tradeId, consumed);
        accounts.settle(accountId, tradeId, released, pnl);
        this.positions.apply(accountId, this.marketId, next);
        const changes: Change[] = updates.map((data) => ({ type: "position.updated", data }));
        if (fill.coverage)
            changes.push(accounts.cover(accountId, this.marketId, tradeId, fill.coverage));
        if (fill.liquidationFee) {
            accounts.insure(accountId, tradeId, fill.liquidationFee);
            changes.push({
                type: "fee.charged",
                data: {
                    accountId,
                    tradeId,
                    role: "liquidation",
                    amount: formatDecimal(fill.liquidationFee),
                },
            });
        }
        if (fill.takerFee)
            changes.push(accounts.collect(accountId, tradeId, "taker", fill.takerFee));
        if (fill.makerFee) {
            accounts.reservations.releaseFee(orderId, tradeId, fill.makerFee);
            changes.push(accounts.collect(accountId, tradeId, "maker", fill.makerFee));
        }
        return changes;
    }
}
