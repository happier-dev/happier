-- The first stable Homes saved connected accounts without a revision, and 0.3 opens only revisioned ones.
-- 0.2 derived this value from the row id on every read.
UPDATE "ServiceAccountToken"
SET "metadata" = jsonb_set("metadata", '{credentialRevision}', to_jsonb('csr_' || translate(encode(
    sha256(convert_to('happier-connected-service-credential-revision-v1', 'UTF8') || '\x00'::bytea || convert_to("id", 'UTF8')), 'base64'), '+/=', '-_')))
WHERE "metadata"->>'v' IN ('2', '3') AND NOT "metadata" ? 'credentialRevision';
