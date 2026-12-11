ALTER TABLE "ProviderAccountUsageRecord" ADD COLUMN "pageProjection" JSONB;

UPDATE "ProviderAccountUsageRecord"
SET "pageProjection" = "metadata" -> 'pageProjection'
WHERE ("metadata" -> 'pageProjection') <> 'null'::jsonb;
