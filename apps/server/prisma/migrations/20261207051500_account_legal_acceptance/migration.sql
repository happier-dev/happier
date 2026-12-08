ALTER TABLE "Account" ADD COLUMN "acceptedTermsVersion" TEXT;
ALTER TABLE "Account" ADD COLUMN "acceptedTermsAt" TIMESTAMP(3);

CREATE TABLE "AccountLegalAcceptance" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "context" TEXT NOT NULL,
    CONSTRAINT "AccountLegalAcceptance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountLegalAcceptance_accountId_termsVersion_context_key" ON "AccountLegalAcceptance"("accountId", "termsVersion", "context");
CREATE INDEX "AccountLegalAcceptance_accountId_acceptedAt_idx" ON "AccountLegalAcceptance"("accountId", "acceptedAt");
ALTER TABLE "AccountLegalAcceptance" ADD CONSTRAINT "AccountLegalAcceptance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
