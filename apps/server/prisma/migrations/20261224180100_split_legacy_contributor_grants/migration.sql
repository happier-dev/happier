-- Imported Contributor numbers did not advance the sequence. Move it past them, so the numbers below are free.
SELECT setval(pg_get_serial_sequence('"ContributorRecord"', 'number'),
    GREATEST((SELECT MAX("number") FROM "ContributorRecord"), (SELECT last_value FROM "ContributorRecord_number_seq")))
WHERE EXISTS (SELECT 1 FROM "ContributorRecord");

-- 0.2.24 stored a merged-pull-request grant in "SupporterRecord". Attached grants already have a "ContributorRecord".
-- Give each detached one its own Contributor number under the same code.
INSERT INTO "ContributorRecord" ("code", "githubLogin", "createdAt", "updatedAt")
SELECT s."code", s."githubLogin", COALESCE(s."grantedAt", s."createdAt"), s."updatedAt"
FROM "SupporterRecord" s
WHERE s."accountId" IS NULL AND (s."contributor" = true OR s."kind" = 'contributor')
    AND NOT EXISTS (SELECT 1 FROM "ContributorRecord" c WHERE c."code" = s."code")
ORDER BY COALESCE(s."grantedAt", s."createdAt"), s."id";

-- 0.3 reads a numbered, unrevoked row as financial support. A contributor-only row never was: keep its code, pending.
UPDATE "SupporterRecord" SET "number" = NULL, "kind" = NULL, "grantedAt" = NULL, "recurringActive" = false, "recurringSince" = NULL
WHERE "kind" = 'contributor';
