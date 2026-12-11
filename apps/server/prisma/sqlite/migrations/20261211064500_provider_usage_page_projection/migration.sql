ALTER TABLE "ProviderAccountUsageRecord" ADD COLUMN "pageProjection" JSONB;

UPDATE "ProviderAccountUsageRecord"
SET "pageProjection" = "metadata" -> '$.pageProjection'
WHERE json_type("metadata", '$.pageProjection') <> 'null';
