-- A pending attempt may have no execution or associated posting.
ALTER TABLE "Liquidation"
    ADD COLUMN summary JSONB,
    ALTER COLUMN "transactionId" DROP NOT NULL,
    DROP CONSTRAINT liquidation_terms,
    ADD CONSTRAINT liquidation_terms CHECK ("markPrice" > 0 AND quantity >= 0
        AND (quantity > 0 OR (summary->>'status' = 'pending') IS TRUE));
