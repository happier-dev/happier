ALTER TABLE "TeamCredentialResource" ALTER COLUMN "teamId" DROP NOT NULL;

CREATE TABLE "TeamCredentialAccountGrant" (
    "resourceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "deliveryMode" TEXT NOT NULL,
    PRIMARY KEY ("resourceId", "accountId"),
    CONSTRAINT "TeamCredentialAccountGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamCredentialAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TeamCredentialAccountGrant_accountId_resourceId_idx" ON "TeamCredentialAccountGrant" ("accountId", "resourceId");
