CREATE TABLE "QuarantinedEvent" (
    consumer TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    raw TEXT NOT NULL,
    reason TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (consumer, "streamId")
);
