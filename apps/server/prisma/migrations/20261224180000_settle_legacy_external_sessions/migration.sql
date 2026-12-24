-- Conversations linked in 0.2 leave `legacy_external_unknown`, as 0.2 showed them: with stored
-- messages on this Home they are ordinary Sessions, without any the conversation is only on its computer.
-- The upgrade counted these as showing no message. Restore the owner's own read position first.
UPDATE "AccountSessionReadState"
SET "lastViewedSessionSeq" = LEAST(GREATEST(COALESCE("Session"."lastViewedSessionSeq", 0), 0), "Session"."seq"),
    "unreadSince" = CASE WHEN COALESCE("Session"."lastViewedSessionSeq", 0) < "Session"."seq" THEN "Session"."unreadSince" ELSE NULL END
FROM "Session"
WHERE "Session"."id" = "AccountSessionReadState"."sessionId"
  AND "Session"."accountId" = "AccountSessionReadState"."accountId"
  AND "Session"."currentStorageState" = 'legacy_external_unknown'
  AND EXISTS (SELECT 1 FROM "SessionMessage" WHERE "SessionMessage"."sessionId" = "Session"."id");

UPDATE "Session"
SET "currentStorageState" = CASE
    WHEN EXISTS (SELECT 1 FROM "SessionMessage" WHERE "SessionMessage"."sessionId" = "Session"."id") THEN 'hosted'
    ELSE 'machine_only'
END
WHERE "currentStorageState" = 'legacy_external_unknown';
