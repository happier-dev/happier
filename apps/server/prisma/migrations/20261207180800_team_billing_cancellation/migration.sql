ALTER TABLE "Team" ADD COLUMN "planCancellationScheduled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "TeamBillingCancellation" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "immediate" BOOLEAN NOT NULL DEFAULT false,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "providerOutcome" TEXT,
    "lastProviderFailure" TEXT,
    CONSTRAINT "TeamBillingCancellation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TeamBillingCancellation_teamId_completedAt_idx" ON "TeamBillingCancellation"("teamId", "completedAt");

CREATE INDEX "TeamBillingCancellation_completedAt_requestedAt_id_idx" ON "TeamBillingCancellation"("completedAt", "requestedAt", "id");

-- Preserve cancellation intent for Teams that were archived before it was recorded.
INSERT INTO "TeamBillingCancellation" ("id", "teamId", "immediate")
SELECT "id", "id", true
FROM "Team"
WHERE "archivedAt" IS NOT NULL AND "paidSeats" > 0;
