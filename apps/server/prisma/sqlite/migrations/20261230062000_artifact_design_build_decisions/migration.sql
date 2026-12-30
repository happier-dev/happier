ALTER TABLE "ArtifactDesignBuild" ADD COLUMN "decisions" BLOB;
ALTER TABLE "ArtifactDesignBuild" ADD COLUMN "decisionVersion" INTEGER NOT NULL DEFAULT 0;
