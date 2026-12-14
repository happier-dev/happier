-- ProjectSource ownership, not creator attribution, decides its lifetime.
UPDATE "ProjectSource"
SET "owner" = jsonb_build_object('kind', 'account', 'accountId', "createdByAccountId")
WHERE "owner" IS NULL OR "owner" = 'null'::jsonb;

ALTER TABLE "ProjectSource" ALTER COLUMN "owner" SET NOT NULL;
ALTER TABLE "ProjectSource" DROP CONSTRAINT "ProjectSource_createdByAccountId_fkey";
ALTER TABLE "ProjectSource" ALTER COLUMN "createdByAccountId" DROP NOT NULL;
ALTER TABLE "ProjectSource" ADD CONSTRAINT "ProjectSource_createdByAccountId_fkey"
    FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
