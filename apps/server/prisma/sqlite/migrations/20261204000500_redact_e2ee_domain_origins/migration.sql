-- Keep verification while removing historical E2EE Domain addresses.
UPDATE "DeploymentDomain" AS domain
SET "capturedPlacements" = CASE json_type(domain."capturedPlacements")
    WHEN 'object' THEN json_set(json_remove(domain."capturedPlacements", '$.analyticsOrigin'), '$.publicHttpsVerified', json('true'))
    WHEN 'array' THEN (
        SELECT json_group_array(json(CASE WHEN json_type(domain."capturedPlacements", fullkey || '.analyticsOrigin') = 'text'
            THEN json_set(json_remove(value, '$.analyticsOrigin'), '$.publicHttpsVerified', json('true'))
            ELSE domain."capturedPlacements" -> fullkey END))
        FROM json_each(domain."capturedPlacements")
    )
END
WHERE domain."contentArtifactId" IN (
    SELECT artifact."id" FROM "Artifact" AS artifact JOIN "Account" AS account ON account."id" = artifact."accountId"
    WHERE account."encryptionMode" = 'e2ee'
) AND (
    json_type(domain."capturedPlacements", '$.analyticsOrigin') = 'text'
    OR (json_type(domain."capturedPlacements") = 'array' AND EXISTS (
        SELECT 1 FROM json_each(domain."capturedPlacements")
        WHERE json_type(domain."capturedPlacements", fullkey || '.analyticsOrigin') = 'text'
    ))
);
