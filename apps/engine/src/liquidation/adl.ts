import { formatDecimal } from "@meridian/math";
import { rankCandidates } from "./ranking";
import { assess } from "../risk";
import type { AccountManager } from "../accounts";
import { recordId, type Change } from "../events";
import type { MatchingEngine } from "../matching";
import type { OrderBook } from "../orderbook";
import { planPosition, type OpenPosition, type PositionManager } from "../positions";
import { deficit } from "./deficit";

function reduction(position: OpenPosition, quantity: bigint, mark: bigint) {
    return planPosition(
        position,
        {
            accountId: position.accountId,
            marketId: position.marketId,
            side: position.direction === "long" ? "sell" : "buy",
            quantity,
            price: mark,
        },
        0n,
        mark,
    );
}

export class Deleveraging {
    constructor(
        private readonly positions: PositionManager,
        private readonly accounts: AccountManager,
        private readonly matching: MatchingEngine,
    ) {}

    run(initial: OpenPosition, mark: bigint, liquidationId: string, book: OrderBook) {
        const changes: Change[] = [];
        let pnl = 0n;
        let quantity = 0n;
        const { marketId, accountId } = initial;
        const candidates = rankCandidates(this.positions.open(marketId), initial, mark);
        for (const candidate of candidates) {
            const target = this.positions.get(accountId, marketId);
            if (!target || assess(target, mark).equity >= 0n) break;
            const result = this.pair(target, candidate, mark, liquidationId, book);
            if (!result) continue;
            for (const change of result.changes) changes.push(change);
            pnl += result.pnl;
            quantity += result.quantity;
        }
        return { changes, pnl, quantity };
    }

    // Both legs close the same quantity at the mark. Only the profitable
    // leg's realized gain can absorb the loss left after insurance.
    private pair(
        target: OpenPosition,
        candidate: OpenPosition,
        mark: bigint,
        liquidationId: string,
        book: OrderBook,
    ) {
        const { marketId, accountId } = target;
        if (candidate.marketId !== marketId || candidate.direction === target.direction) return;
        const quantity =
            target.quantity < candidate.quantity ? target.quantity : candidate.quantity;
        const loss = reduction(target, quantity, mark);
        const gain = reduction(candidate, quantity, mark);
        const missing = deficit(loss.released, loss.pnl);
        const fund = this.accounts.insuranceAvailable();
        const covered = fund < missing ? fund : missing;
        const haircut = missing - covered;
        if (!missing || gain.pnl < haircut) return;
        const net = gain.pnl - haircut;
        if (!this.accounts.canSettle(candidate.accountId, gain.released + net, net)) return;

        const id = recordId(liquidationId, "adl/" + candidate.accountId);
        const changes: Change[] = [];
        for (const order of book.forAccount(candidate.accountId))
            changes.push(...this.matching.cancelResting(order, book));
        if (covered) changes.push(this.accounts.cover(accountId, marketId, id, covered));
        for (const [party, leg, pnl] of [
            [target, loss, loss.pnl + missing],
            [candidate, gain, net],
        ] as const) {
            this.accounts.settle(party.accountId, id, leg.released, pnl);
            this.positions.apply(party.accountId, marketId, leg.next);
            changes.push({
                type: "adl.executed",
                data: {
                    executionId: id,
                    marketId,
                    accountId: party.accountId,
                    role: party === target ? "bankrupt" : "counterparty",
                    quantity: formatDecimal(quantity),
                    markPrice: formatDecimal(mark),
                    realizedPnl: formatDecimal(leg.pnl),
                    netPnl: formatDecimal(pnl),
                    insurance: formatDecimal(covered),
                    haircut: formatDecimal(haircut),
                    remainingQuantity: formatDecimal(leg.next?.quantity ?? 0n),
                },
            });
            for (const data of leg.updates) changes.push({ type: "position.updated", data });
            changes.push({ type: "balance.updated", data: this.accounts.read(party.accountId) });
        }
        return { quantity, changes, pnl: loss.pnl };
    }
}
