CREATE TABLE "TeamComputeProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teamId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "entry" JSONB NOT NULL,
    "encryptedSecrets" BYTEA NOT NULL,
    "revision" INTEGER NOT NULL,
    CONSTRAINT "TeamComputeProvider_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TeamComputeProvider_teamId_position_idx" ON "TeamComputeProvider"("teamId", "position");
