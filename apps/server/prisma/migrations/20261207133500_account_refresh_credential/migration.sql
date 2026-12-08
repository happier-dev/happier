ALTER TABLE "AccountSignIn"
    ADD COLUMN "refreshCredentialDigest" TEXT,
    ADD COLUMN "refreshCredentialGeneration" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "refreshCredentialHistory" JSONB,
    ADD COLUMN "refreshCredentialSwappedAt" TIMESTAMP(3),
    ADD COLUMN "refreshCredentialGraceSealed" BYTEA,
    ADD COLUMN "refreshCredentialContext" TEXT;
