ALTER TABLE "ProjectSource"
    ADD COLUMN "repositorySetByAccountId" TEXT,
    ADD CONSTRAINT "ProjectSource_repositorySetByAccountId_fkey"
        FOREIGN KEY ("repositorySetByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
