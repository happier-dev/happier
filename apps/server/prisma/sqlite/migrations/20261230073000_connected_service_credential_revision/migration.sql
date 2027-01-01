-- The first stable Homes saved connected accounts without a revision, and 0.3 opens only revisioned ones.
-- 0.2 derived one from the row id with SHA-256, which SQLite lacks, so these rows get a random one.
UPDATE "ServiceAccountToken"
SET "metadata" = json_set("metadata", '$.credentialRevision', 'csr_' || lower(hex(randomblob(24))))
WHERE json_extract("metadata", '$.v') IN (2, 3) AND json_type("metadata", '$.credentialRevision') IS NULL;
