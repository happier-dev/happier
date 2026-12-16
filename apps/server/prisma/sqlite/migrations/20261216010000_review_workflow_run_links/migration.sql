CREATE TABLE "ReviewWorkflowRun" (
    "reviewId" TEXT NOT NULL,
    "roundOrdinal" INTEGER NOT NULL,
    "runId" TEXT NOT NULL,
    PRIMARY KEY ("reviewId", "roundOrdinal"),
    CONSTRAINT "ReviewWorkflowRun_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ReviewMetadata"("artifactId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ReviewWorkflowRun_runId_idx" ON "ReviewWorkflowRun"("runId");

INSERT INTO "ReviewWorkflowRun" ("reviewId", "roundOrdinal", "runId")
SELECT "artifactId", 1, "workflowRunId"
FROM "ReviewMetadata"
WHERE "workflowRunId" IS NOT NULL;
