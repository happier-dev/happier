CREATE TABLE "AlwaysOnAddOnChange" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "addOn" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "units" BIGINT NOT NULL,
    "phase" TEXT NOT NULL,
    "effect" JSONB,
    CONSTRAINT "AlwaysOnAddOnChange_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AlwaysOnAddOnChange_accountId_productId_key" ON "AlwaysOnAddOnChange"("accountId", "productId");
CREATE INDEX "AlwaysOnAddOnChange_phase_accountId_idx" ON "AlwaysOnAddOnChange"("phase", "accountId");

ALTER TABLE "AlwaysOnAddOnChange" ADD CONSTRAINT "AlwaysOnAddOnChange_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
