CREATE TABLE "ArtifactRevisionAcceptance" (
    "artifactId" TEXT NOT NULL,
    "bodyVersion" INTEGER NOT NULL,
    "acceptedBy" TEXT,
    "actorKind" TEXT,
    "actorId" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArtifactRevisionAcceptance_pkey" PRIMARY KEY ("artifactId", "bodyVersion"),
    CONSTRAINT "ArtifactRevisionAcceptance_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactRevisionAcceptance_acceptedBy_fkey" FOREIGN KEY ("acceptedBy") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ArtifactRevisionAcceptance_acceptedBy_idx" ON "ArtifactRevisionAcceptance"("acceptedBy");
