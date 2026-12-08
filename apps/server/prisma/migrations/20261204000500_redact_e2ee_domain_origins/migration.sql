-- Keep verification while removing historical E2EE Domain addresses.
UPDATE "DeploymentDomain" AS domain
SET "capturedPlacements" = CASE jsonb_typeof(domain."capturedPlacements")
    WHEN 'object' THEN jsonb_set(domain."capturedPlacements" - 'analyticsOrigin', '{publicHttpsVerified}', 'true')
    WHEN 'array' THEN (
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(value->'analyticsOrigin') = 'string'
            THEN jsonb_set(value - 'analyticsOrigin', '{publicHttpsVerified}', 'true')
            ELSE value END ORDER BY ordinal)
        FROM jsonb_array_elements(domain."capturedPlacements") WITH ORDINALITY AS captures(value, ordinal)
    )
END
FROM "Artifact" AS artifact JOIN "Account" AS account ON account."id" = artifact."accountId"
WHERE domain."contentArtifactId" = artifact."id" AND account."encryptionMode" = 'e2ee'
    AND (jsonb_typeof(domain."capturedPlacements"->'analyticsOrigin') = 'string'
        OR (jsonb_typeof(domain."capturedPlacements") = 'array'
            AND domain."capturedPlacements" @? '$[*].analyticsOrigin ? (@.type() == "string")'));
