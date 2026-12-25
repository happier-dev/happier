-- Records from now on when an Account or Team starts and stops paying for a plan, by month and without a purchase id.
CREATE TABLE "PlanSubscriberPeriod" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT,
    "planId" TEXT NOT NULL,
    "startedMonth" TEXT,
    "startedByChange" BOOLEAN NOT NULL DEFAULT false,
    "endedMonth" TEXT,
    "endedByChange" BOOLEAN NOT NULL DEFAULT false,
    "recordedMonth" TEXT NOT NULL,

    CONSTRAINT "PlanSubscriberPeriod_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlanSubscriberPeriod_subjectKind_subjectId_idx" ON "PlanSubscriberPeriod"("subjectKind", "subjectId");
