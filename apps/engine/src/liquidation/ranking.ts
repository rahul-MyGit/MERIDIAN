import { notional } from "@meridian/math";
import type { OpenPosition } from "../positions";
import { assess } from "../risk";

// Rank profitable counterparties by profit / isolated margin, without
// dividing rounded scores. UUID order breaks ties identically on replay.
export function rankCandidates(positions: OpenPosition[], target: OpenPosition, mark: bigint) {
    const candidates = [];
    for (const position of positions) {
        if (
            position.marketId !== target.marketId ||
            position.direction === target.direction ||
            assess(position, mark).unsafe
        )
            continue;
        const value = notional({ price: mark, quantity: position.quantity });
        const profit =
            position.direction === "long" ? value - position.cost : position.cost - value;
        if (profit > 0n) candidates.push({ position, profit });
    }
    candidates.sort((a, b) => {
        const diff = a.profit * b.position.margin - b.profit * a.position.margin;
        if (diff !== 0n) return diff > 0n ? -1 : 1;
        return a.position.accountId < b.position.accountId
            ? -1
            : a.position.accountId === b.position.accountId
              ? 0
              : 1;
    });
    return candidates.map((candidate) => candidate.position);
}
