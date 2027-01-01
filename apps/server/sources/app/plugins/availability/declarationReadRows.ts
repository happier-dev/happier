import { isReservedHappierPluginId, MAX_PLUGIN_IDENTIFIER_BYTES } from "@happier-dev/protocol/plugins/plugin-id";
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/**
 * MySQL form of the same storage projection (binary JSON column). A machine's
 * position is kept by aggregating in JSON_TABLE ordinality order.
 */
function mysqlReleaseLessDeclarationIdentitySql() {
    const prisma = getActivePrismaRuntime();
    const doc = "(CASE WHEN JSON_TYPE(i.`releaseLessDeclaration`) = 'OBJECT' THEN i.`releaseLessDeclaration` ELSE JSON_OBJECT() END)";
    // JSON_OBJECT keeps null members, like PostgreSQL's jsonb_build_object.
    const identityMembers = (value: string, path: string) => `
        'manifestDigestSha256', JSON_EXTRACT(${value}, '${path}.manifestDigestSha256'),
        'manifest', JSON_OBJECT(
            'schemaVersion', JSON_EXTRACT(${value}, '${path}.manifest.schemaVersion'),
            'id', JSON_EXTRACT(${value}, '${path}.manifest.id'),
            'version', JSON_EXTRACT(${value}, '${path}.manifest.version'),
            'contributes', CASE WHEN JSON_TYPE(JSON_EXTRACT(${value}, '${path}.manifest.contributes')) = 'OBJECT'
                THEN JSON_OBJECT() ELSE NULL END)`;
    const identity = (value: string, path: string) => `JSON_OBJECT(${identityMembers(value, path)})`;
    return prisma.sql`JSON_OBJECT(${prisma.raw(identityMembers(doc, '$'))},
        'schemaVersion', CASE WHEN JSON_EXTRACT(${prisma.raw(doc)}, '$.schemaVersion') = CAST(3 AS JSON)
            THEN CAST(2 AS JSON) ELSE JSON_EXTRACT(${prisma.raw(doc)}, '$.schemaVersion') END,
        'legacyDeclaration', ${prisma.raw(identity(doc, '$.legacyDeclaration'))},
        'machines', CASE WHEN JSON_TYPE(JSON_EXTRACT(${prisma.raw(doc)}, '$.machines')) = 'ARRAY'
            THEN COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(
                    'machineId', JSON_EXTRACT(e.value, '$.machineId'),
                    'machineInstallationId', JSON_EXTRACT(e.value, '$.machineInstallationId'),
                    'declaration', ${prisma.raw(identity('e.value', '$.declaration'))}))
                    OVER (ORDER BY e.ordinal ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
                FROM JSON_TABLE(JSON_EXTRACT(${prisma.raw(doc)}, '$.machines'), '$[*]'
                    COLUMNS (ordinal FOR ORDINALITY, value JSON PATH '$')) e LIMIT 1), JSON_ARRAY())
            ELSE NULL END)`;
}

/** SQLite form of the same storage projection, with Machine fields read from each array entry. */
function sqliteReleaseLessDeclarationIdentitySql() {
    const prisma = getActivePrismaRuntime();
    // SQLite drops the JSON subtype across the scalar subquery. Reparse the
    // aggregate so the outer json_object embeds an array instead of a string.
    const identityMembers = (value: string, path: string) => `
        'manifestDigestSha256', ${value} -> (${path} || '.manifestDigestSha256'),
        'manifest', json_object(
            'schemaVersion', ${value} -> (${path} || '.manifest.schemaVersion'),
            'id', ${value} -> (${path} || '.manifest.id'),
            'version', ${value} -> (${path} || '.manifest.version'),
            'contributes', CASE WHEN json_type(${value}, ${path} || '.manifest.contributes') = 'object'
                THEN json('{}') ELSE NULL END)`;
    // json_each exposes string elements as SQL text. Only objects can supply
    // fields, including when a string happens to contain JSON that parses.
    return prisma.sql`(
        SELECT json_object(${prisma.raw(identityMembers("d.v", "'$'"))},
            'schemaVersion', CASE WHEN CAST(d.v -> '$.schemaVersion' AS TEXT) = '3' THEN 2 ELSE d.v -> '$.schemaVersion' END,
            'legacyDeclaration', json_object(${prisma.raw(identityMembers("d.v", "'$.legacyDeclaration'"))}),
            'machines', json(CASE WHEN json_type(d.v, '$.machines') = 'array'
                THEN (SELECT json_group_array(json_object(
                    'machineId', e.v -> '$.machineId',
                    'machineInstallationId', e.v -> '$.machineInstallationId',
                    'declaration', json_object(${prisma.raw(identityMembers("e.v", "'$.declaration'"))})))
                    FROM (SELECT CASE WHEN type = 'object' THEN value ELSE '{}' END AS v
                        FROM json_each(d.v, '$.machines') ORDER BY key) e)
                ELSE NULL END))
        FROM (SELECT CASE WHEN json_valid(i."releaseLessDeclaration") AND json_type(i."releaseLessDeclaration") = 'object'
            THEN json(i."releaseLessDeclaration") ELSE json('{}') END AS v) d
    )`;
}

/** Storage-only identity projection. Currentness remains owned by currentDeclaration. */
export function releaseLessDeclarationIdentitySql() {
    const prisma = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'sqlite') return sqliteReleaseLessDeclarationIdentitySql();
    if (provider === 'mysql') return mysqlReleaseLessDeclarationIdentitySql();
    // This is a storage projection, not a declaration decision: preserve every
    // identity field and whether contributes is an object. The domain owner
    // applies the same envelope validation and consensus selection to it.
    const declarationIdentity = (digestExpression: string, manifestExpression: string) => {
        const digest = prisma.raw(digestExpression);
        const manifest = prisma.raw(manifestExpression);
        return prisma.sql`jsonb_build_object(
            'manifestDigestSha256', ${digest},
            'manifest', jsonb_build_object(
                'schemaVersion', ${manifest}->'schemaVersion',
                'id', ${manifest}->'id',
                'version', ${manifest}->'version',
                'contributes', CASE WHEN jsonb_typeof(${manifest}->'contributes') = 'object'
                    THEN '{}'::jsonb ELSE NULL END))`;
    };
    return prisma.sql`(
        SELECT ${declarationIdentity('d."manifestDigestSha256"', 'd.manifest')} || jsonb_build_object(
            'schemaVersion', CASE WHEN d."schemaVersion" = '3'::jsonb THEN '2'::jsonb ELSE d."schemaVersion" END,
            'legacyDeclaration', ${declarationIdentity('(d."legacyDeclaration"->\'manifestDigestSha256\')', '(d."legacyDeclaration"->\'manifest\')')},
            'machines', CASE WHEN jsonb_typeof(d.machines) = 'array'
                THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'machineId', e.value->'machineId',
                    'machineInstallationId', e.value->'machineInstallationId',
                    'declaration', ${declarationIdentity('(e.value->\'declaration\'->\'manifestDigestSha256\')', '(e.value->\'declaration\'->\'manifest\')')}) ORDER BY e.ordinality), '[]'::jsonb)
                    FROM jsonb_array_elements(d.machines) WITH ORDINALITY e(value, ordinality))
                ELSE NULL END)
        FROM jsonb_to_record(CASE WHEN jsonb_typeof(i."releaseLessDeclaration") = 'object'
            THEN i."releaseLessDeclaration" ELSE '{}'::jsonb END)
            AS d("schemaVersion" jsonb, machines jsonb, "legacyDeclaration" jsonb, "manifestDigestSha256" jsonb, manifest jsonb)
    )`;
}

export type DeclarationIntentIdentity = Readonly<{
    pluginId: string;
    enabled: boolean;
    desiredVersion: string | null;
    releaseLessDeclaration: unknown;
}>;

/** Fetch declaration identities without transferring any Machine manifest bodies. */
export async function readDeclarationIntentIdentitiesTx(tx: Tx, accountId: string, pluginIds: readonly string[]) {
    const rows: DeclarationIntentIdentity[] = [];
    const prisma = getActivePrismaRuntime();
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const identifier = (name: string) => prisma.raw(mysql ? `\`${name}\`` : `"${name}"`);
    for (const ids of portableQueryChunks({ values: pluginIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const projected = await tx.$queryRaw<Array<Readonly<{ pluginId: string; enabled: boolean | number;
            desiredVersion: string | null; releaseLessDeclaration: unknown }>>>(prisma.sql`
                SELECT i.${identifier('pluginId')} AS ${identifier('pluginId')}, i.enabled AS enabled,
                    i.${identifier('desiredVersion')} AS ${identifier('desiredVersion')},
                    CASE WHEN i.${identifier('desiredVersion')} IS NULL THEN ${releaseLessDeclarationIdentitySql()}
                        ELSE NULL END AS ${identifier('releaseLessDeclaration')}
                FROM ${identifier('AccountPluginIntent')} i
                WHERE i.${identifier('accountId')} = ${accountId} AND i.${identifier('pluginId')} IN (${prisma.join([...ids])})
            `);
        // SQLite returns the projection as JSON text and booleans as integers.
        rows.push(...projected.map(row => ({ pluginId: row.pluginId, enabled: row.enabled === true || row.enabled === 1,
            desiredVersion: row.desiredVersion, releaseLessDeclaration: typeof row.releaseLessDeclaration === 'string'
                ? JSON.parse(row.releaseLessDeclaration) as unknown : row.releaseLessDeclaration })));
    }
    return rows;
}

/**
 * Read only the manifests selected by the domain owner, in the caller's snapshot.
 * `member` projects one path inside each selected manifest (absent members read as null).
 */
export async function readSelectedDeclarationManifestsTx(tx: Tx, accountId: string,
    selected: readonly Readonly<{ key: string; pluginId: string; path: readonly string[]; declarationDigestSha256: string }>[],
    member: readonly string[] = []) {
    if (selected.length === 0) return new Map<string, unknown>();
    const prisma = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    // SQLite and MySQL share the JSON path syntax.
    const jsonPath = (segments: readonly string[]) => `$${segments.map((segment) => {
        if (/^\d+$/.test(segment)) return `[${segment}]`;
        if (segment.includes('"')) throw new Error('Unsupported declaration path segment');
        return `."${segment}"`;
    }).join('')}`;
    const requests = selected.map((entry, index) => ({ ...entry, key: String(index), sharedBody: isReservedHappierPluginId(entry.pluginId) ? 1 : 0 }));
    const pathRequests = () => JSON.stringify(requests.map((entry) => ({ key: entry.key, pluginId: entry.pluginId,
        digest: entry.declarationDigestSha256, sharedBody: entry.sharedBody, memberPath: jsonPath(member), bodyPath: jsonPath([...entry.path, ...member]),
        manifestsPath: jsonPath(['manifests', entry.declarationDigestSha256, ...member]),
        digestPath: jsonPath([...entry.path.slice(0, -1), 'manifestDigestSha256']) })));
    if (provider === 'mysql') {
        const rows = await tx.$queryRaw<Readonly<{ key: string; manifest: string | null }>[]>(prisma.sql`
            SELECT r.requestKey AS \`key\`, CAST(CASE JSON_EXTRACT(i.\`releaseLessDeclaration\`, '$.schemaVersion')
                    WHEN CAST(4 AS JSON) THEN JSON_EXTRACT(CASE WHEN r.sharedBody = 1 THEN s.manifest ELSE b.manifest END, r.memberPath)
                    WHEN CAST(3 AS JSON) THEN JSON_EXTRACT(i.\`releaseLessDeclaration\`, r.manifestsPath)
                    ELSE JSON_EXTRACT(i.\`releaseLessDeclaration\`, r.bodyPath) END AS CHAR) AS manifest
            FROM JSON_TABLE(CAST(${pathRequests()} AS JSON), '$[*]' COLUMNS (
                requestKey VARCHAR(16) PATH '$.key', pluginId VARCHAR(${prisma.raw(String(MAX_PLUGIN_IDENTIFIER_BYTES))}) PATH '$.pluginId', digest VARCHAR(255) PATH '$.digest',
                bodyPath TEXT PATH '$.bodyPath', manifestsPath TEXT PATH '$.manifestsPath', memberPath TEXT PATH '$.memberPath',
                digestPath TEXT PATH '$.digestPath', sharedBody TINYINT PATH '$.sharedBody')) r
            JOIN \`AccountPluginIntent\` i ON i.\`accountId\` = ${accountId} AND i.\`pluginId\` = r.pluginId
            LEFT JOIN \`AccountPluginDeclarationBody\` b ON b.\`accountId\` = i.\`accountId\` AND b.\`pluginId\` = i.\`pluginId\`
                AND b.\`declarationDigest\` = r.digest AND JSON_EXTRACT(i.\`releaseLessDeclaration\`, '$.schemaVersion') = CAST(4 AS JSON)
            LEFT JOIN \`SharedPluginDeclarationBody\` s ON r.sharedBody = 1
                AND s.\`pluginId\` = b.\`pluginId\` AND s.\`declarationDigest\` = b.\`declarationDigest\`
            -- ReadCommitted callers can observe a replacement between the identity and body reads.
            -- Never pair a replacement body with the previously selected declaration digest.
            WHERE JSON_UNQUOTE(JSON_EXTRACT(i.\`releaseLessDeclaration\`, r.digestPath)) = r.digest
                AND (NOT (JSON_EXTRACT(i.\`releaseLessDeclaration\`, '$.schemaVersion') <=> CAST(4 AS JSON))
                    OR (b.\`declarationDigest\` IS NOT NULL AND (r.sharedBody = 0 OR s.\`declarationDigest\` IS NOT NULL)))
        `);
        return new Map(rows.map(row => [selected[Number(row.key)]!.key,
            row.manifest === null ? null : JSON.parse(row.manifest) as unknown]));
    }
    if (provider === 'sqlite') {
        const requests = pathRequests();
        const rows = await tx.$queryRaw<Readonly<{ key: string; manifest: string | null }>[]>(prisma.sql`
            SELECT q.request ->> '$.key' AS key,
                CASE CAST(q.v -> '$.schemaVersion' AS TEXT)
                    WHEN '4' THEN (CASE WHEN q.request ->> '$.sharedBody' = 1 THEN s.manifest ELSE b.manifest END)
                        -> (q.request ->> '$.memberPath')
                    WHEN '3' THEN q.v -> (q.request ->> '$.manifestsPath')
                    ELSE q.v -> (q.request ->> '$.bodyPath') END AS manifest
            FROM (SELECT r.value AS request, i."accountId", i."pluginId", CASE WHEN json_valid(i."releaseLessDeclaration")
                    THEN json(i."releaseLessDeclaration") ELSE json('null') END AS v
                FROM json_each(${requests}) r
                JOIN "AccountPluginIntent" i ON i."accountId" = ${accountId} AND i."pluginId" = r.value ->> '$.pluginId') q
            LEFT JOIN "AccountPluginDeclarationBody" b ON b."accountId" = q."accountId" AND b."pluginId" = q."pluginId"
                AND b."declarationDigest" = q.request ->> '$.digest' AND CAST(q.v -> '$.schemaVersion' AS TEXT) = '4'
            LEFT JOIN "SharedPluginDeclarationBody" s ON q.request ->> '$.sharedBody' = 1
                AND s."pluginId" = b."pluginId" AND s."declarationDigest" = b."declarationDigest"
            -- ReadCommitted callers can observe a replacement between the identity and body reads.
            -- Never pair a replacement body with the previously selected declaration digest.
            WHERE q.v ->> (q.request ->> '$.digestPath') = q.request ->> '$.digest'
                AND (CAST(q.v -> '$.schemaVersion' AS TEXT) IS NOT '4'
                    OR (b."declarationDigest" IS NOT NULL AND (q.request ->> '$.sharedBody' = 0 OR s."declarationDigest" IS NOT NULL)))
        `);
        return new Map(rows.map(row => [selected[Number(row.key)]!.key,
            row.manifest === null ? null : JSON.parse(row.manifest) as unknown]));
    }
    const rows = await tx.$queryRaw<Readonly<{ key: string; manifest: unknown }>[]>(prisma.sql`
        SELECT r.key, (${selectedDeclarationBodySql(
            'i."releaseLessDeclaration" #> ARRAY(SELECT jsonb_array_elements_text(r.path))',
            'r."declarationDigestSha256"')}) #> ARRAY(SELECT jsonb_array_elements_text(CAST(${JSON.stringify(member)} AS jsonb))) AS manifest
        FROM jsonb_to_recordset(CAST(${JSON.stringify(requests.map((entry) => ({ ...entry, digestPath: [...entry.path.slice(0, -1), "manifestDigestSha256"] })))} AS jsonb)) AS r(key text, "pluginId" text, path jsonb, "digestPath" jsonb, "declarationDigestSha256" text, "sharedBody" int)
        JOIN "AccountPluginIntent" i ON i."accountId" = ${accountId} AND i."pluginId" = r."pluginId"
        LEFT JOIN "AccountPluginDeclarationBody" b ON b."accountId" = i."accountId" AND b."pluginId" = i."pluginId"
            AND b."declarationDigest" = r."declarationDigestSha256" AND i."releaseLessDeclaration"->>'schemaVersion' = '4'
        LEFT JOIN "SharedPluginDeclarationBody" s ON r."sharedBody" = 1
            AND s."pluginId" = b."pluginId" AND s."declarationDigest" = b."declarationDigest"
        -- ReadCommitted callers can observe a replacement between the identity and body reads.
        -- Never pair a replacement body with the previously selected declaration digest.
        WHERE i."releaseLessDeclaration" #>> ARRAY(SELECT jsonb_array_elements_text(r."digestPath")) = r."declarationDigestSha256"
            AND (i."releaseLessDeclaration"->>'schemaVersion' IS DISTINCT FROM '4' OR (b."declarationDigest" IS NOT NULL AND (r."sharedBody" = 0 OR s."declarationDigest" IS NOT NULL)))
    `);
    return new Map(rows.map(row => [selected[Number(row.key)]!.key, row.manifest]));
}

function selectedDeclarationBodySql(inlineExpression: string, digestExpression: string) {
    const prisma = getActivePrismaRuntime();
    return prisma.sql`CASE i."releaseLessDeclaration"->>'schemaVersion'
        WHEN '4' THEN CASE WHEN r."sharedBody" = 1 THEN s.manifest ELSE b.manifest END
        WHEN '3' THEN i."releaseLessDeclaration"->'manifests'->(${prisma.raw(digestExpression)})
        ELSE ${prisma.raw(inlineExpression)} END`;
}
