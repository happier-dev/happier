-- Rows a released 0.2 Home can hold and 0.3 does not take. The server is stopped, so nothing changes them meanwhile.

-- 0.2 cannot have a connected account like these. Refuse before the first change.
CREATE TEMPORARY TABLE "_ReleasedRowsUnknownAccount" ("ok" INTEGER NOT NULL
    CONSTRAINT "A connected account has a service or sign-in kind this version does not know. Nothing was changed. Remove that account in Happier 0.2, then start the upgrade again." CHECK ("ok" = 1));
INSERT INTO "_ReleasedRowsUnknownAccount" SELECT 0 WHERE EXISTS (
    SELECT 1 FROM "ServiceAccountToken" WHERE json_extract("metadata", '$.kind') NOT IN ('oauth', 'token')
    UNION ALL SELECT 1 FROM (SELECT "vendor" FROM "ServiceAccountToken" UNION SELECT "vendor" FROM "ConnectedServiceAuthGroup")
        WHERE "vendor" NOT IN (/* known services */));
DROP TABLE "_ReleasedRowsUnknownAccount";
CREATE TEMPORARY TABLE "_ReleasedRowsMismatch" ("ok" INTEGER NOT NULL
    CONSTRAINT "The connected accounts in this database do not fit together. Nothing was changed. Ask for help before you start the upgrade again." CHECK ("ok" = 1));
INSERT INTO "_ReleasedRowsMismatch" SELECT 0 WHERE EXISTS (
    SELECT 1 FROM "ConnectedServiceAuthGroupMember" member JOIN "ConnectedServiceAuthGroup" auth_group ON auth_group."id" = member."groupDbId"
    WHERE (member."accountId", member."vendor", member."groupId") <> (auth_group."accountId", auth_group."vendor", auth_group."groupId")
    UNION ALL SELECT 1 FROM "ConnectedServiceUsageSource" source WHERE NOT EXISTS (
        SELECT 1 FROM "ServiceAccountToken" credential WHERE credential."accountId" = source."accountId"
          AND credential."vendor" = source."serviceId" AND credential."profileId" = source."profileId"));
DROP TABLE "_ReleasedRowsMismatch";

-- A Run that had begun ends here. Runs that only wait, or were claimed without a start, stay and run after the upgrade.
UPDATE "AutomationRun" SET "state" = 'failed',
    "finishedAt" = CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER),
    "updatedAt" = CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER),
    "errorCode" = 'interrupted_by_update', "errorMessage" = 'Interrupted by the update to 0.3'
WHERE "state" = 'running' OR ("state" IN ('queued', 'claimed') AND (
    "startedAt" IS NOT NULL OR "finishedAt" IS NOT NULL
    OR "producedSessionId" IS NOT NULL OR "summaryCiphertext" IS NOT NULL
    OR EXISTS (SELECT 1 FROM "AutomationRunEvent" event WHERE event."runId" = "AutomationRun"."id" AND event."type" = 'run_started')));

-- Clearing connected accounts can leave a group on an account it lost. Choose the next one as 0.2 does.
UPDATE "ConnectedServiceAuthGroup" SET "activeProfileId" = (
    SELECT member."profileId" FROM "ConnectedServiceAuthGroupMember" member
    WHERE member."groupDbId" = "ConnectedServiceAuthGroup"."id" AND member."enabled"
    ORDER BY member."priority", member."profileId" LIMIT 1
) WHERE "activeProfileId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ConnectedServiceAuthGroupMember" member
    WHERE member."groupDbId" = "ConnectedServiceAuthGroup"."id" AND member."profileId" = "ConnectedServiceAuthGroup"."activeProfileId"
);

-- A Session shared back to its owner carries a second key. The owner's own key counts.
UPDATE "SessionShare" SET "encryptedDataKey" = (
    SELECT session."dataEncryptionKey" FROM "Session" session WHERE session."id" = "SessionShare"."sessionId"
) WHERE "encryptedDataKey" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "Session" session WHERE session."id" = "SessionShare"."sessionId"
      AND session."accountId" = "SessionShare"."sharedWithUserId"
      AND session."dataEncryptionKey" <> "SessionShare"."encryptedDataKey"
);
