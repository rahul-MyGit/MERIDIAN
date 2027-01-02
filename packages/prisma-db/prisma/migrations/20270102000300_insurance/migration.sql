CREATE TABLE "InsuranceMovement" (
    "transactionId" UUID PRIMARY KEY REFERENCES "LedgerTransaction"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "executionId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    amount DECIMAL(82,18) NOT NULL CHECK (amount <> 0 AND amount <> 'NaN'::numeric),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "InsuranceMovement_accountId_occurredAt_idx" ON "InsuranceMovement"("accountId","occurredAt");
