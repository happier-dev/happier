CREATE TABLE "SandboxCreditEntry" (
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SandboxCreditEntry_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "SandboxCreditEntry_accountId_bucket_idx" ON "SandboxCreditEntry"("accountId", "bucket");
ALTER TABLE "SandboxCreditEntry" ADD CONSTRAINT "SandboxCreditEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "HostedSandboxLease" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "managedMachineId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "resourceTier" TEXT NOT NULL,
    "providerResourceId" TEXT,
    "resource" JSONB,
    "reservedCredits" INTEGER NOT NULL,
    "includedReservedCredits" INTEGER NOT NULL,
    "settledCredits" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "hibernatedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "fenceToken" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HostedSandboxLease_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "HostedSandboxLease_managedMachineId_key" ON "HostedSandboxLease"("managedMachineId");
CREATE INDEX "HostedSandboxLease_accountId_status_idx" ON "HostedSandboxLease"("accountId", "status");
CREATE INDEX "HostedSandboxLease_status_expiresAt_idx" ON "HostedSandboxLease"("status", "expiresAt");
ALTER TABLE "HostedSandboxLease" ADD CONSTRAINT "HostedSandboxLease_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
