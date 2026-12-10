CREATE TABLE "PlanSubscriberOccupancy" (
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3),

    CONSTRAINT "PlanSubscriberOccupancy_pkey" PRIMARY KEY ("subjectKind", "subjectId", "planId")
);
CREATE INDEX "PlanSubscriberOccupancy_planId_endsAt_idx" ON "PlanSubscriberOccupancy"("planId", "endsAt");
