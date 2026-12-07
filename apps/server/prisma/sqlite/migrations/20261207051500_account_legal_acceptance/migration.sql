ALTER TABLE "Account" ADD COLUMN "acceptedTermsVersion" TEXT;
ALTER TABLE "Account" ADD COLUMN "acceptedTermsAt" DATETIME;

CREATE TABLE "AccountLegalAcceptance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "acceptedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "context" TEXT NOT NULL,
    CONSTRAINT "AccountLegalAcceptance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AccountLegalAcceptance_accountId_termsVersion_context_key" ON "AccountLegalAcceptance"("accountId", "termsVersion", "context");
CREATE INDEX "AccountLegalAcceptance_accountId_acceptedAt_idx" ON "AccountLegalAcceptance"("accountId", "acceptedAt");
