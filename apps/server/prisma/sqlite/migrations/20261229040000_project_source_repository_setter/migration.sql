ALTER TABLE "ProjectSource" ADD COLUMN "repositorySetByAccountId" TEXT
    REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
