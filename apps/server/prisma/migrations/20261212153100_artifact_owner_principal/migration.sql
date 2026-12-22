-- DropForeignKey
ALTER TABLE "ArtifactGrant" DROP CONSTRAINT "ArtifactGrant_createdByAccountId_fkey";

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "ownerTeamId" TEXT,
ADD COLUMN     "teamEncryptionMode" TEXT,
ALTER COLUMN "accountId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ArtifactGrant" ALTER COLUMN "createdByAccountId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Artifact_ownerTeamId_kind_updatedAt_id_idx" ON "Artifact"("ownerTeamId", "kind", "updatedAt" DESC, "id");

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactGrant" ADD CONSTRAINT "ArtifactGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_owner_principal_check" CHECK (
        ("accountId" IS NOT NULL AND "ownerTeamId" IS NULL AND "teamEncryptionMode" IS NULL)
        OR ("accountId" IS NULL AND "ownerTeamId" IS NOT NULL AND "teamEncryptionMode" IS NOT NULL AND "teamEncryptionMode" IN ('plain', 'e2ee'))
);
