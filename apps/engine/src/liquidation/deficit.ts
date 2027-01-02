// Only the released portion of isolated margin is available to cover a loss.
export function deficit(released: bigint, pnl: bigint) {
    const proceeds = released + pnl;
    return proceeds < 0n ? -proceeds : 0n;
}
