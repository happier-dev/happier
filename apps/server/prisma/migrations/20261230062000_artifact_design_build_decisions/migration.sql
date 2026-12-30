ALTER TABLE "ArtifactDesignBuild" ADD COLUMN "decisions" BYTEA;
ALTER TABLE "ArtifactDesignBuild" ADD COLUMN "decisionVersion" INTEGER NOT NULL DEFAULT 0;
