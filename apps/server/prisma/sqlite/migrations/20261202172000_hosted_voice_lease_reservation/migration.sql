PRAGMA foreign_keys=OFF;

DROP TRIGGER "VoiceSessionLease_preserve_conversation_grant";
CREATE TABLE "new_VoiceSessionLease" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT,
    "periodKey" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "providerBindingRef" TEXT,
    "reservedSeconds" INTEGER NOT NULL,
    "providerId" TEXT,
    "providerConversationId" TEXT,
    "providerConversationKey" TEXT,
    "providerBindingNonce" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VoiceSessionLease_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_VoiceSessionLease" (
    "id", "accountId", "sessionId", "periodKey", "grantedBy", "providerBindingRef", "reservedSeconds",
    "providerId", "providerConversationId", "providerConversationKey", "providerBindingNonce", "expiresAt", "createdAt"
)
SELECT "id", "accountId", "sessionId", "periodKey", "grantedBy", "elevenLabsAgentId",
    CAST(MAX(0, ROUND(
        CASE WHEN typeof("expiresAt") IN ('integer', 'real') THEN "expiresAt" / 1000.0
            ELSE (julianday("expiresAt") - 2440587.5) * 86400 END
        - CASE WHEN typeof("createdAt") IN ('integer', 'real') THEN "createdAt" / 1000.0
            ELSE (julianday("createdAt") - 2440587.5) * 86400 END
    )) AS INTEGER),
    "providerId", "providerConversationId", "providerConversationKey", "providerBindingNonce", "expiresAt", "createdAt"
FROM "VoiceSessionLease";

DROP TABLE "VoiceSessionLease";
ALTER TABLE "new_VoiceSessionLease" RENAME TO "VoiceSessionLease";

CREATE UNIQUE INDEX "VoiceSessionLease_providerBindingNonce_key" ON "VoiceSessionLease"("providerBindingNonce");
CREATE INDEX "VoiceSessionLease_accountId_expiresAt_idx" ON "VoiceSessionLease"("accountId", "expiresAt");
CREATE INDEX "VoiceSessionLease_accountId_periodKey_idx" ON "VoiceSessionLease"("accountId", "periodKey");
CREATE INDEX "VoiceSessionLease_expiresAt_idx" ON "VoiceSessionLease"("expiresAt");
CREATE INDEX "VoiceSessionLease_provider_binding_lookup_idx" ON "VoiceSessionLease"("accountId", "providerId", "providerConversationId");
CREATE INDEX "VoiceSessionLease_provider_binding_key_lookup_idx" ON "VoiceSessionLease"("accountId", "providerId", "providerConversationKey");

CREATE TRIGGER "VoiceSessionLease_preserve_conversation_grant"
BEFORE DELETE ON "VoiceSessionLease"
FOR EACH ROW
BEGIN
    UPDATE "VoiceConversation"
    SET "grantedBy" = COALESCE("grantedBy", OLD."grantedBy"),
        "grantPeriodKey" = COALESCE("grantPeriodKey", OLD."periodKey")
    WHERE "leaseId" = OLD."id"
      AND ("grantedBy" IS NULL OR "grantPeriodKey" IS NULL);
END;

PRAGMA foreign_keys=ON;
