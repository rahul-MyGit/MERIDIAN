import type { Database } from "./store";

// Compare independent projections in one PostgreSQL snapshot. Keep all
// arithmetic in NUMERIC, including the comparison of signed postings.
export async function reconcile(db: Database) {
    const [report] = await db.$queryRaw<
        {
            sequence: string;
            mismatchedAccounts: string[];
            unbalancedMarkets: string[];
            ledgerNet: string;
            insuranceDelta: string;
            quarantined: number;
        }[]
    >`
    WITH totals AS (
        SELECT "accountId",
            sum(amount) FILTER (WHERE bucket='available') available,
            sum(amount) FILTER (WHERE bucket='reserved') reserved,
            sum(amount) FILTER (WHERE bucket='position_margin') margin
        FROM "LedgerEntry" GROUP BY "accountId"
    ), holds AS (
        SELECT "accountId",sum(remaining) held FROM "MarginReservation"
        JOIN "Order" ON "Order".id="orderId" GROUP BY "accountId"
    ), margins AS (
        SELECT "accountId",sum(margin) locked FROM "Position"
        WHERE "closedAt" IS NULL GROUP BY "accountId"
    ), mismatch AS (
        SELECT a.id FROM "Account" a
        LEFT JOIN "Balance" b ON b."accountId"=a.id
        LEFT JOIN totals t ON t."accountId"=a.id
        LEFT JOIN holds h ON h."accountId"=a.id
        LEFT JOIN margins m ON m."accountId"=a.id
        WHERE a.kind IN ('paper','trader') AND (
            (b."accountId" IS NULL AND t."accountId" IS NOT NULL)
            OR coalesce(b.available,0)<>coalesce(t.available,0)
            OR coalesce(b.reserved,0)<>coalesce(t.reserved,0)
            OR coalesce(b."positionMargin",0)<>coalesce(t.margin,0)
            OR coalesce(b.reserved,0)<>coalesce(h.held,0)
            OR coalesce(b."positionMargin",0)<>coalesce(m.locked,0)
        )
    )
    SELECT
        (SELECT coalesce(max(sequence),0)::text FROM "ProcessedEvent" WHERE consumer='postgres') AS sequence,
        ARRAY(SELECT id::text FROM mismatch ORDER BY id) AS "mismatchedAccounts",
        ARRAY(SELECT "marketId" FROM "Position" WHERE "closedAt" IS NULL GROUP BY "marketId"
            HAVING sum(CASE WHEN direction='long' THEN quantity ELSE -quantity END)<>0
            ORDER BY "marketId") AS "unbalancedMarkets",
        (SELECT trim_scale(coalesce(sum(amount),0))::text FROM "LedgerEntry") AS "ledgerNet",
        trim_scale((SELECT coalesce(sum(amount),0) FROM "InsuranceMovement")-
            (SELECT coalesce(sum(amount),0) FROM "LedgerEntry" JOIN "Account" ON id="accountId"
            WHERE kind='insurance'))::text AS "insuranceDelta",
        (SELECT count(*)::int FROM "QuarantinedEvent" WHERE consumer='postgres') AS quarantined
    `;
    if (!report) throw new Error("Missing reconciliation report");
    const ok =
        !report.mismatchedAccounts.length &&
        !report.unbalancedMarkets.length &&
        report.ledgerNet === "0" &&
        report.insuranceDelta === "0" &&
        !report.quarantined;
    return { ok, ...report };
}
