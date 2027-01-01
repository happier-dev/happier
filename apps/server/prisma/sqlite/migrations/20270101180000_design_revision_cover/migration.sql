ALTER TABLE "ArtifactBlob" ADD COLUMN "coverBodyVersion" INTEGER;
CREATE UNIQUE INDEX "ArtifactBlob_artifactId_coverBodyVersion_key" ON "ArtifactBlob"("artifactId", "coverBodyVersion");
