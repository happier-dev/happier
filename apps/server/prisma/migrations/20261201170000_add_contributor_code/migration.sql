ALTER TABLE "ContributorRecord" ALTER COLUMN "accountId" DROP NOT NULL,
    ADD COLUMN "code" TEXT;

CREATE UNIQUE INDEX "ContributorRecord_code_key" ON "ContributorRecord"("code");
