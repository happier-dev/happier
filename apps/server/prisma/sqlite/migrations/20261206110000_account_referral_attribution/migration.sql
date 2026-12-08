-- CreateTable
CREATE TABLE "AccountReferralAttribution" (
    "accountId" TEXT NOT NULL PRIMARY KEY,
    "referralCode" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccountReferralAttribution_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
