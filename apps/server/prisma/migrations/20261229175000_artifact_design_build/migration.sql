CREATE TABLE "ArtifactDesignBuild" (
    "artifactId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "requestId" TEXT NOT NULL,
    "manifest" BYTEA NOT NULL,
    "blobIds" JSONB NOT NULL,
    "storedSizeBytes" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "ArtifactDesignBuild_pkey" PRIMARY KEY ("artifactId", "number"),
    CONSTRAINT "ArtifactDesignBuild_artifactId_requestId_key" UNIQUE ("artifactId", "requestId"),
    CONSTRAINT "ArtifactDesignBuild_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
