ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialDigest" TEXT;
ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialGeneration" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialHistory" JSONB;
ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialSwappedAt" DATETIME;
ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialGraceSealed" BLOB;
ALTER TABLE "AccountSignIn" ADD COLUMN "refreshCredentialContext" TEXT;
