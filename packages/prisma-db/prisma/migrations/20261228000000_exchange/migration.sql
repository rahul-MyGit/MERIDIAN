BEGIN;
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Side" AS ENUM ('buy', 'sell');

-- CreateEnum
CREATE TYPE "Direction" AS ENUM ('long', 'short');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('limit', 'market');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('open', 'partially_filled', 'filled', 'cancelled');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('active', 'consumed', 'released');

-- CreateEnum
CREATE TYPE "AccountKind" AS ENUM ('trader', 'insurance', 'treasury', 'fees');

-- CreateEnum
CREATE TYPE "BalanceBucket" AS ENUM ('available', 'reserved', 'position_margin');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "kind" "AccountKind" NOT NULL DEFAULT 'trader',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Balance" (
    "accountId" UUID NOT NULL,
    "available" DECIMAL(82,18) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(82,18) NOT NULL DEFAULT 0,
    "positionMargin" DECIMAL(82,18) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Balance_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "Market" (
    "id" TEXT NOT NULL,
    "tickSize" DECIMAL(82,18) NOT NULL,
    "lotSize" DECIMAL(82,18) NOT NULL,
    "maxLeverage" INTEGER NOT NULL,

    CONSTRAINT "Market_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "clientOrderId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "marketId" TEXT NOT NULL,
    "side" "Side" NOT NULL,
    "type" "OrderType" NOT NULL,
    "price" DECIMAL(82,18),
    "slippageBps" INTEGER,
    "leverage" INTEGER NOT NULL,
    "quantity" DECIMAL(82,18) NOT NULL,
    "remainingQuantity" DECIMAL(82,18) NOT NULL,
    "status" "OrderStatus" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Fill" (
    "tradeId" UUID NOT NULL,
    "marketId" TEXT NOT NULL,
    "makerOrderId" UUID NOT NULL,
    "takerOrderId" UUID NOT NULL,
    "takerSide" "Side" NOT NULL,
    "price" DECIMAL(82,18) NOT NULL,
    "quantity" DECIMAL(82,18) NOT NULL,
    "executedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Fill_pkey" PRIMARY KEY ("tradeId")
);

-- CreateTable
CREATE TABLE "Position" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "marketId" TEXT NOT NULL,
    "direction" "Direction" NOT NULL,
    "quantity" DECIMAL(82,18) NOT NULL,
    "entryPrice" DECIMAL(82,18) NOT NULL,
    "margin" DECIMAL(82,18) NOT NULL,
    "realizedPnl" DECIMAL(82,18) NOT NULL DEFAULT 0,
    "unrealizedPnl" DECIMAL(82,18) NOT NULL DEFAULT 0,
    "openedAt" TIMESTAMPTZ(3) NOT NULL,
    "closedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Position_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarginReservation" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "amount" DECIMAL(82,18) NOT NULL,
    "remaining" DECIMAL(82,18) NOT NULL,
    "status" "ReservationStatus" NOT NULL,

    CONSTRAINT "MarginReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerTransaction" (
    "id" UUID NOT NULL,
    "entryCount" INTEGER NOT NULL DEFAULT 2 CHECK ("entryCount" >= 2),
    "idempotencyKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "transactionId" UUID NOT NULL,
    "line" INTEGER NOT NULL,
    "accountId" UUID NOT NULL,
    "bucket" "BalanceBucket" NOT NULL,
    "amount" DECIMAL(82,18) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("transactionId","line")
);

-- CreateTable
CREATE TABLE "FundingSettlement" (
    "marketId" TEXT NOT NULL,
    "settlementTime" TIMESTAMPTZ(3) NOT NULL,
    "rate" DECIMAL(82,18) NOT NULL,
    "markPrice" DECIMAL(82,18) NOT NULL,

    CONSTRAINT "FundingSettlement_pkey" PRIMARY KEY ("marketId","settlementTime")
);

-- CreateTable
CREATE TABLE "FundingPayment" (
    "positionId" UUID NOT NULL,
    "marketId" TEXT NOT NULL,
    "settlementTime" TIMESTAMPTZ(3) NOT NULL,
    "amount" DECIMAL(82,18) NOT NULL,
    "transactionId" UUID NOT NULL,

    CONSTRAINT "FundingPayment_pkey" PRIMARY KEY ("positionId","marketId","settlementTime")
);

-- CreateTable
CREATE TABLE "Liquidation" (
    "id" UUID NOT NULL,
    "positionId" UUID NOT NULL,
    "marketId" TEXT NOT NULL,
    "markPrice" DECIMAL(82,18) NOT NULL,
    "quantity" DECIMAL(82,18) NOT NULL,
    "realizedPnl" DECIMAL(82,18) NOT NULL,
    "transactionId" UUID NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Liquidation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EngineSnapshot" (
    "stream" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "streamId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "location" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngineSnapshot_pkey" PRIMARY KEY ("stream","sequence")
);

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "consumer" TEXT NOT NULL,
    "eventId" UUID NOT NULL,
    "sequence" BIGINT NOT NULL,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("consumer","eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX "Order_accountId_marketId_status_createdAt_idx" ON "Order"("accountId", "marketId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_accountId_clientOrderId_key" ON "Order"("accountId", "clientOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_marketId_key" ON "Order"("id", "marketId");

-- CreateIndex
CREATE INDEX "Fill_marketId_executedAt_tradeId_idx" ON "Fill"("marketId", "executedAt", "tradeId");

-- CreateIndex
CREATE INDEX "Fill_makerOrderId_idx" ON "Fill"("makerOrderId");

-- CreateIndex
CREATE INDEX "Fill_takerOrderId_idx" ON "Fill"("takerOrderId");

-- CreateIndex
CREATE INDEX "Position_accountId_marketId_openedAt_idx" ON "Position"("accountId", "marketId", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Position_id_marketId_key" ON "Position"("id", "marketId");

-- CreateIndex
CREATE UNIQUE INDEX "MarginReservation_orderId_key" ON "MarginReservation"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerTransaction_idempotencyKey_key" ON "LedgerTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "LedgerEntry_accountId_createdAt_idx" ON "LedgerEntry"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "FundingPayment_marketId_settlementTime_idx" ON "FundingPayment"("marketId", "settlementTime");

-- CreateIndex
CREATE INDEX "FundingPayment_transactionId_idx" ON "FundingPayment"("transactionId");

-- CreateIndex
CREATE INDEX "Liquidation_marketId_occurredAt_idx" ON "Liquidation"("marketId", "occurredAt");

-- CreateIndex
CREATE INDEX "Liquidation_positionId_occurredAt_idx" ON "Liquidation"("positionId", "occurredAt");

-- CreateIndex
CREATE INDEX "Liquidation_transactionId_idx" ON "Liquidation"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "EngineSnapshot_stream_streamId_key" ON "EngineSnapshot"("stream", "streamId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessedEvent_consumer_sequence_key" ON "ProcessedEvent"("consumer", "sequence");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Balance" ADD CONSTRAINT "Balance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fill" ADD CONSTRAINT "Fill_makerOrderId_marketId_fkey" FOREIGN KEY ("makerOrderId", "marketId") REFERENCES "Order"("id", "marketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fill" ADD CONSTRAINT "Fill_takerOrderId_marketId_fkey" FOREIGN KEY ("takerOrderId", "marketId") REFERENCES "Order"("id", "marketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarginReservation" ADD CONSTRAINT "MarginReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "LedgerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingSettlement" ADD CONSTRAINT "FundingSettlement_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingPayment" ADD CONSTRAINT "FundingPayment_positionId_marketId_fkey" FOREIGN KEY ("positionId", "marketId") REFERENCES "Position"("id", "marketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingPayment" ADD CONSTRAINT "FundingPayment_marketId_settlementTime_fkey" FOREIGN KEY ("marketId", "settlementTime") REFERENCES "FundingSettlement"("marketId", "settlementTime") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingPayment" ADD CONSTRAINT "FundingPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "LedgerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Liquidation" ADD CONSTRAINT "Liquidation_positionId_marketId_fkey" FOREIGN KEY ("positionId", "marketId") REFERENCES "Position"("id", "marketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Liquidation" ADD CONSTRAINT "Liquidation_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "LedgerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A trader belongs to a user. System accounts have no login.
ALTER TABLE "Account" ADD CONSTRAINT account_owner CHECK (
    (kind = 'trader') = ("userId" IS NOT NULL)
);

ALTER TABLE "Balance" ADD CONSTRAINT collateral_nonnegative CHECK (
    available >= 0 AND reserved >= 0 AND "positionMargin" >= 0
);

ALTER TABLE "Market" ADD CONSTRAINT market_limits CHECK (
    "tickSize" > 0 AND "lotSize" > 0 AND "maxLeverage" >= 1
);

ALTER TABLE "Order"
    ADD CONSTRAINT order_terms CHECK (
        (type = 'limit' AND price IS NOT NULL AND price > 0 AND "slippageBps" IS NULL)
        OR (type = 'market' AND price IS NULL AND "slippageBps" IS NOT NULL AND "slippageBps" BETWEEN 0 AND 10000)
    ),
    ADD CONSTRAINT order_quantity CHECK (
        leverage >= 1 AND quantity > 0 AND "remainingQuantity" BETWEEN 0 AND quantity AND (
            (status = 'open' AND "remainingQuantity" = quantity)
            OR (status = 'partially_filled' AND "remainingQuantity" > 0 AND "remainingQuantity" < quantity)
            OR (status = 'filled' AND "remainingQuantity" = 0)
            OR (status = 'cancelled' AND "remainingQuantity" > 0)
        )
    );

ALTER TABLE "Fill" ADD CONSTRAINT fill_terms CHECK (
    price > 0 AND quantity > 0 AND "makerOrderId" <> "takerOrderId"
);

CREATE UNIQUE INDEX one_open_position ON "Position" ("accountId", "marketId")
    WHERE "closedAt" IS NULL;
ALTER TABLE "Position" ADD CONSTRAINT position_terms CHECK (
    "entryPrice" > 0 AND margin >= 0 AND (
        ("closedAt" IS NULL AND quantity > 0)
        OR ("closedAt" IS NOT NULL AND "closedAt" >= "openedAt" AND quantity = 0 AND margin = 0)
    )
);

ALTER TABLE "MarginReservation" ADD CONSTRAINT reservation_terms CHECK (
    amount > 0 AND remaining BETWEEN 0 AND amount AND (status = 'active') = (remaining > 0)
);
ALTER TABLE "FundingSettlement" ADD CONSTRAINT funding_price CHECK ("markPrice" > 0);
ALTER TABLE "Liquidation" ADD CONSTRAINT liquidation_terms CHECK ("markPrice" > 0 AND quantity > 0);
ALTER TABLE "EngineSnapshot" ADD CONSTRAINT snapshot_sequence CHECK (sequence >= 0 AND version > 0);
ALTER TABLE "ProcessedEvent" ADD CONSTRAINT event_sequence CHECK (sequence > 0);

-- PostgreSQL considers numeric NaN greater than ordinary numbers.
DO $$
DECLARE
    field record;
BEGIN
    FOR field IN SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type = 'numeric'
        AND table_name IN ('Market', 'Balance', 'Order', 'Fill', 'MarginReservation',
                           'Position', 'LedgerEntry', 'FundingSettlement', 'FundingPayment', 'Liquidation')
    LOOP
        EXECUTE format('ALTER TABLE %I ADD CHECK (%I <> ''NaN''::numeric)', field.table_name, field.column_name);
    END LOOP;
END $$;

ALTER TABLE "LedgerEntry" ADD CONSTRAINT posting_amount CHECK (amount <> 0 AND line > 0);

-- Each transaction declares its final line count. Unique line numbers fill
-- slots 1..entryCount at commit, leaving no room for later additions.
CREATE FUNCTION check_entry_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.line > (SELECT "entryCount" FROM "LedgerTransaction" WHERE id = NEW."transactionId") THEN
        RAISE EXCEPTION 'Ledger line exceeds declared entry count' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER check_entry BEFORE INSERT ON "LedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION check_entry_line();

CREATE FUNCTION check_postings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "LedgerEntry" WHERE "transactionId" = NEW.id
        HAVING count(*) = NEW."entryCount" AND sum(amount) = 0
    ) THEN
        RAISE EXCEPTION 'Unbalanced ledger transaction %', NEW.id USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER check_journal AFTER INSERT ON "LedgerTransaction"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_postings();

CREATE FUNCTION prevent_ledger_edits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Ledger history is immutable. Post a correcting transaction.';
END $$;

CREATE TRIGGER immutable_transactions BEFORE UPDATE OR DELETE ON "LedgerTransaction"
    FOR EACH ROW EXECUTE FUNCTION prevent_ledger_edits();
CREATE TRIGGER immutable_postings BEFORE UPDATE OR DELETE ON "LedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION prevent_ledger_edits();

-- Initial paper trading settings.
INSERT INTO "Market" (id, "tickSize", "lotSize", "maxLeverage") VALUES
    ('BTCUSD', 0.10, 0.001, 10),
    ('ETHUSD', 0.01, 0.01, 10),
    ('SOLUSD', 0.001, 0.1, 10);

COMMIT;
