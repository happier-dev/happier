-- The first stable Homes saved connected accounts without a revision, and 0.3 opens only revisioned ones.
-- 0.2 derived this value from the row id on every read.
UPDATE `ServiceAccountToken`
SET `metadata` = JSON_SET(`metadata`, '$.credentialRevision', CONCAT('csr_', REPLACE(REPLACE(REPLACE(
    TO_BASE64(UNHEX(SHA2(CONCAT('happier-connected-service-credential-revision-v1', CHAR(0), `id`), 256))), '+', '-'), '/', '_'), '=', '')))
WHERE JSON_EXTRACT(`metadata`, '$.v') IN (2, 3) AND JSON_CONTAINS_PATH(`metadata`, 'one', '$.credentialRevision') = 0;
