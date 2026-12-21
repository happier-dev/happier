-- Partial and expression indexes for UsageEvent accounting lookup queries.
-- Plain migration-file transaction, following 20261213075000_session_message_tool_output_retention_index
-- (migrate:full:deploy and PGlite applyPostgresMigrations run inside BEGIN ... COMMIT).
CREATE INDEX "UsageEvent_account_retention_boundary_idx"
  ON "UsageEvent" ("accountId", "observedAt")
  WHERE "scope" = 'retention_boundary';

CREATE INDEX "UsageEvent_account_native_subject_idx"
  ON "UsageEvent" (
    "accountId",
    ("metadata" #>> '{accountingSubject,nativeSessionKey}'),
    ("metadata" #>> '{accountingSubject,sourceRootKey}')
  )
  WHERE jsonb_typeof("metadata") = 'object'
    AND ("metadata" #>> '{accountingSubject,sourceRootKey}') IS NOT NULL
    AND ("metadata" #>> '{accountingSubject,nativeSessionKey}') IS NOT NULL;

CREATE INDEX "UsageEvent_account_producer_key_idx"
  ON "UsageEvent" (
    "accountId",
    COALESCE(
      'key:' || ("metadata" #>> '{usageAccounting,nativeSessionKey}'),
      'id:' || regexp_replace("metadata" #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')
    )
  )
  WHERE jsonb_typeof("metadata") = 'object'
    AND (
      ("metadata" #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL
      OR ("metadata" #>> '{usageAccounting,nativeSessionId}') IS NOT NULL
    );

CREATE INDEX "UsageEvent_account_string_metadata_idx"
  ON "UsageEvent" ("accountId", "observedAt")
  WHERE jsonb_typeof("metadata") = 'string';
