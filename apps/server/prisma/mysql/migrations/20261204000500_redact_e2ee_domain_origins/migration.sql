-- Keep verification while removing historical E2EE Domain addresses.
UPDATE `DeploymentDomain` AS domain
JOIN `Artifact` AS artifact ON artifact.`id` = domain.`contentArtifactId`
JOIN `Account` AS owner_account ON owner_account.`id` = artifact.`accountId`
SET domain.`capturedPlacements` = JSON_SET(JSON_REMOVE(domain.`capturedPlacements`, '$.analyticsOrigin'), '$.publicHttpsVerified', CAST('true' AS JSON))
WHERE owner_account.`encryptionMode` = 'e2ee'
    AND JSON_TYPE(JSON_EXTRACT(domain.`capturedPlacements`, '$.analyticsOrigin')) = 'STRING';

WITH captures AS (
    SELECT domain.`id`, ordinal.position,
        JSON_EXTRACT(domain.`capturedPlacements`, CONCAT('$[', ordinal.position - 1, ']')) AS placement
    FROM `DeploymentDomain` AS domain
    JOIN `Artifact` AS artifact ON artifact.`id` = domain.`contentArtifactId`
    JOIN `Account` AS owner_account ON owner_account.`id` = artifact.`accountId`
    JOIN JSON_TABLE(CASE WHEN JSON_TYPE(domain.`capturedPlacements`) = 'ARRAY'
        AND owner_account.`encryptionMode` = 'e2ee'
        AND JSON_CONTAINS_PATH(domain.`capturedPlacements`, 'one', '$[*].analyticsOrigin')
        THEN domain.`capturedPlacements` ELSE JSON_ARRAY() END,
        '$[*]' COLUMNS (position FOR ORDINALITY)) AS ordinal
), classified AS (
    SELECT *, JSON_TYPE(JSON_EXTRACT(placement, '$.analyticsOrigin')) = 'STRING' AS legacy
    FROM captures
), converted AS (
    SELECT `id`, ROW_NUMBER() OVER (PARTITION BY `id` ORDER BY position) AS first_capture,
        MAX(legacy) OVER (PARTITION BY `id`) AS has_legacy,
        JSON_ARRAYAGG(CAST(CASE WHEN legacy
            THEN JSON_SET(JSON_REMOVE(placement, '$.analyticsOrigin'), '$.publicHttpsVerified', CAST('true' AS JSON))
            ELSE placement END AS JSON)) OVER (PARTITION BY `id` ORDER BY position
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS placements
    FROM classified
)
UPDATE `DeploymentDomain` AS domain JOIN converted ON domain.`id` = converted.`id`
SET domain.`capturedPlacements` = converted.placements
WHERE converted.first_capture = 1 AND converted.has_legacy = 1;
