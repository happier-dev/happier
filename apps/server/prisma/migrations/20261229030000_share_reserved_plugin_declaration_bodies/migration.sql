-- happier:postgres-rollback-witness SharedPluginDeclarationBody
-- Keep existing declaration rows as Account-scoped usage. The reserved namespace
-- comes from packages/protocol/src/plugins/pluginId.ts. Its usage manifest is {}.
CREATE TABLE IF NOT EXISTS "SharedPluginDeclarationBody" (
    "pluginId" TEXT NOT NULL,
    "declarationDigest" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    PRIMARY KEY ("pluginId", "declarationDigest")
);

CREATE INDEX IF NOT EXISTS "AccountPluginDeclarationBody_usage_idx" ON "AccountPluginDeclarationBody" ("pluginId", "declarationDigest");

INSERT INTO "SharedPluginDeclarationBody" ("pluginId", "declarationDigest", "manifest")
SELECT u."pluginId", u."declarationDigest", u."manifest"
FROM (
    SELECT "pluginId", "declarationDigest", MIN("accountId") AS "accountId"
    FROM "AccountPluginDeclarationBody"
    WHERE "pluginId" LIKE 'happier.%'
    GROUP BY "pluginId", "declarationDigest"
) chosen
JOIN "AccountPluginDeclarationBody" u ON u."accountId" = chosen."accountId"
    AND u."pluginId" = chosen."pluginId" AND u."declarationDigest" = chosen."declarationDigest"
WHERE u."manifest" <> '{}'::jsonb
ON CONFLICT ("pluginId", "declarationDigest") DO NOTHING;

UPDATE "AccountPluginDeclarationBody" AS u
SET "manifest" = '{}'::jsonb
WHERE u."pluginId" LIKE 'happier.%' AND u."manifest" <> '{}'::jsonb
    AND EXISTS (SELECT 1 FROM "SharedPluginDeclarationBody" s WHERE s."pluginId" = u."pluginId" AND s."declarationDigest" = u."declarationDigest");
