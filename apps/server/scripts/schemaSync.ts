import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { MYSQL_USER_KV_KEY_MAX_CHARACTERS } from '../sources/app/kv/userKvKeyStorage';

export function normalizeSchemaText(input: string): string {
    return input.replace(/\r\n/g, '\n').trimEnd() + '\n';
}

function normalizeGeneratedTs(input: string): string {
    return input.replace(/\r\n/g, '\n').trimEnd() + '\n';
}

type EnumDef = { name: string; values: string[] };

function parseEnums(schemaText: string): EnumDef[] {
    const text = schemaText.replace(/\r\n/g, '\n');
    const out: EnumDef[] = [];
    const enumRe = /^\s*enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?)^\s*\}\s*$/gm;
    let m: RegExpExecArray | null;
    while ((m = enumRe.exec(text))) {
        const name = m[1]!;
        const body = m[2] ?? '';
        const values = body
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('//'))
            // Each enum member is an identifier, optionally with attributes like @map(...)
            .map((l) => l.split(/\s+/)[0])
            .filter(Boolean);
        out.push({ name, values });
    }
    return out;
}

export function generateEnumsTsFromPostgres(postgresSchema: string): string {
    const enums = parseEnums(postgresSchema);
    if (enums.length === 0) {
        throw new Error('Failed to find any enum blocks in prisma/schema.prisma');
    }

    const header = [
        '// AUTO-GENERATED FILE - DO NOT EDIT.',
        '// Source: prisma/schema.prisma',
        '// Regenerate: yarn schema:sync',
        '',
    ].join('\n');

    const chunks: string[] = [header];
    for (const e of enums) {
        chunks.push(`export const ${e.name} = {`);
        for (const v of e.values) {
            const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v) ? v : JSON.stringify(v);
            chunks.push(`    ${key}: "${v}",`);
        }
        chunks.push('} as const;');
        chunks.push('');
        chunks.push(`export type ${e.name} = (typeof ${e.name})[keyof typeof ${e.name}];`);
        chunks.push('');
    }

    return normalizeGeneratedTs(chunks.join('\n'));
}

export function generateSqliteSchemaFromPostgres(postgresSchema: string): string {
    return generateProviderSchemaFromPostgres(postgresSchema, {
        provider: "sqlite",
        output: "../../generated/sqlite-client",
        previewFeatures: [],
    });
}

export function generateMySqlSchemaFromPostgres(postgresSchema: string): string {
    return generateProviderSchemaFromPostgres(postgresSchema, {
        provider: "mysql",
        output: "../../generated/mysql-client",
        previewFeatures: ["relationJoins"],
    });
}

function generateProviderSchemaFromPostgres(
    postgresSchema: string,
    opts: { provider: "sqlite" | "mysql"; output: string; previewFeatures: string[] },
): string {
    const schema = postgresSchema.replace(/\r\n/g, '\n');

    const datasource = /(^|\n)\s*datasource\s+db\s*{[\s\S]*?\n}\s*\n/m;
    const match = schema.match(datasource);
    if (!match || match.index == null) {
        throw new Error('Failed to find `datasource db { ... }` block in prisma/schema.prisma');
    }

    const bodyStart = match.index + match[0].length;
    const rawBody = schema.slice(bodyStart);

    let body = normalizeSchemaText(rawBody)
        .replace(/^\s+/, '')
        .replace(/(\w+)\(\s*sort\s*:\s*\w+\s*\)/g, '$1');

    body = stripBlockIdMapArgument(body);

    if (opts.provider === "sqlite") {
        body = stripRelationMapArguments(body);
        // SQLite String already maps to TEXT and has no native @db.Text annotation.
        body = body.replace(/[ \t]+@db\.Text\b/g, "");
        body = body.replace(/^model\s+UsageAccountingProjection\s+\{[\s\S]*?^\}/gm,
            model => model.replace(/[ \t]+@db\.VarChar\(\d+\)/g, "").replace(/[ \t]+$/gm, ""));
    }

    if (opts.provider === "mysql") {
        // Publication documents follow the admitted transport/query size, not VARCHAR or TEXT limits.
        body = body.replace(/^model\s+(?:AccountPublicProfile|CommunityIndexListing|CommunityIndexVersion|CommunityIndexReport)\s+\{[\s\S]*?^\}/gm,
            model => model.replace(/@db\.Text\b/g, "@db.LongText"));
        // Projection payloads retain full native identities and exact accounting operands.
        body = body.replace(/^model\s+UsageAccountingProjection\s+\{[\s\S]*?^\}/gm,
            model => model.replace(/@db\.Text\b/g, "@db.LongText"));
        // Match the MySQL migration for member-owned usage names.
        body = body.replace(/^model\s+TeamMembership\s+\{[\s\S]*?^\}/gm,
            model => model.replace(/^([ \t]*(?:usageProjectNames|usageSessionTitles)\s+String\?[ \t]+)@db\.Text\b/gm, "$1@db.LongText"));
        // Preserve the String API and full Account/key identity index. Column
        // collation is enforced by the MySQL migration, not expressible in Prisma.
        body = body.replace(/^model\s+UserKVStore\s+\{[\s\S]*?^\}/gm,
            (model) => model.replace(/^([ \t]*key\s+String)(?![^\n]*@db\.)/m,
                `$1 @db.VarChar(${MYSQL_USER_KV_KEY_MAX_CHARACTERS})`));
        // Artifact migrations use LONGBLOB for stored content and wrapped keys;
        // Prisma's default Bytes mapping is BLOB and would disagree with that storage contract.
        body = body.replace(/^model\s+(?:Artifact|ArtifactRevision|ArtifactKeyEnvelope|CommunityIndexVersion|CommunityIndexListingMedia)\s+\{[\s\S]*?^\}/gm,
            (model) => model.replace(/^([ \t]*\w+\s+Bytes\??)(?!\?)(?![^\n]*@db\.)/gm, "$1 @db.LongBlob"));
        // Stored-content byte siblings retain the existing text/JSON document capacity.
        body = body.replace(/^([ \t]*\w+Bytes\s+Bytes\?)(?![^\n]*@db\.)/gm, "$1 @db.LongBlob");
        // Personal Follow policy and accepted one-shot source references are
        // serialized documents, not VARCHAR(191) identifiers.
        body = body.replace(/^model\s+AccountSessionFollow\s+\{[\s\S]*?^\}/gm,
            (model) => model
                .replace(/^([ \t]*(?:followPolicy|notifyOnce)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText")
                .replace(/^([ \t]*sourceKey\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(202)"));
        // Preserve the full VARCHAR(191) resource id plus the longest domain prefix, discussion:.
        body = body.replace(/^model\s+SessionFollowEdge\s+\{[\s\S]*?^\}/gm,
            (model) => model.replace(/^([ \t]*sourceKey\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(202)"));

        // MySQL cannot create UNIQUE/INDEX keys on BLOB/TEXT columns without a key length.
        // `PublicSessionShare.tokenHash` stores a sha256 digest (32 bytes) and must be indexed.
        body = body.replace(/^(\s*tokenHash\s+Bytes\s+)@unique\b/gm, "$1@db.VarBinary(32) @unique");

        // `recordId` already owns the canonical account-scoped provider-usage identity. The
        // expanded semantic key is redundant and exceeds InnoDB's utf8mb4 key-size limit.
        body = body.replace(/^\s*@@unique\(\[accountId, providerId, accountSubjectId, quotaScope, quotaScopeIdKey\], map: "paur_scope_key"\)\s*$/m, "");

        body = annotateMySqlQualifiedConnectedAccountFields(body);

        body = annotateMySqlAccountApiTokenFields(body);

        body = annotateMySqlAccountDirectoryFields(body);

        body = annotateMySqlAccountAuthFields(body);

        body = annotateMySqlTeamFields(body);

        // The attribution primary key and grant lookups include several text fields.
        // Bound their domain-sized components so the composite keys fit InnoDB utf8mb4.
        body = body.replace(/^model\s+(?:HostedUsageAttribution|UsageGrant)\s+\{[\s\S]*?^\}/gm,
            model => model
                .replace(/^([ \t]*(?:ownerKind|period|metric|meter)\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(64)")
                .replace(/^([ \t]*status\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(32)"));

	        // MySQL defaults `String` to VARCHAR(191), which is too small for our encrypted state blobs.
	        body = body.replace(/^(\s*metadata\s+String\b)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*ownerMetadata\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*displayProjectionV1\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*agentState\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*daemonState\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*settings\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*settingsDbValue\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*deliveryMutes\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*policyJson\s+String\b)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*stateJson\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
            body = body.replace(/^(\s*workspaceJson\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
            body = body.replace(/^(\s*(?:runLifecycleConfigurationJson|causeRunLifecycleEvidenceJson|causeActionEvidenceJson|causePluginEventEvidenceJson|actionIdsJson)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*workflowAcceptedSnapshotEnvelope\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*workflowCheckpointEnvelope\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*workflowDisplaySummaryEnvelope\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*(?:workflowInvocationJson|automationLifecycleFactsJson)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*contentEnvelope\s+String\b)(?![^\n]*@db\.)/gm, "$1 @db.LongText");
	        body = body.replace(/^(\s*accountRefreshEnvelope\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText");

        body = annotateMySqlCacheValueFields(body);

        body = annotateMySqlSessionSubagentCustodyFields(body);

        body = annotateMySqlSessionSystemRecordFields(body);

        body = annotateMySqlPluginPermissionIndexes(body);

        body = annotateMySqlPluginCollectionFields(body);

        body = annotateMySqlAccountEncryptionTransitionFields(body);

        body = annotateMySqlPluginAvailabilityFields(body);

        body = annotateMySqlEventAutomationFields(body);

        body = annotateMySqlPluginWebhookIngressFields(body);

        body = annotateMySqlSessionOrganizationFields(body);

        body = annotateMySqlVoiceIdentityFields(body);

        body = annotateMySqlMachineCollectionFields(body);
	    }

    const header = [
        '// AUTO-GENERATED FILE - DO NOT EDIT.',
        '// Source: prisma/schema.prisma',
        '// Regenerate: yarn schema:sync',
        '',
        '// This is your Prisma schema file,',
        '// learn more about it in the docs: https://pris.ly/d/prisma-schema',
    ].join('\n');

    const generatorClient = [
        'generator client {',
        '    provider        = "prisma-client-js"',
        ...(opts.previewFeatures.length > 0
            ? [`    previewFeatures = [${opts.previewFeatures.map((v) => JSON.stringify(v)).join(", ")}]`]
            : []),
        `    output          = "${opts.output}"`,
        '}',
    ].join('\n');

    const datasourceDb = [
        'datasource db {',
        `    provider = "${opts.provider}"`,
        '}',
    ].join('\n');

    return normalizeSchemaText([header, '', generatorClient, '', datasourceDb, '', body].join('\n'));
}

function annotateMySqlTeamFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+IdentityProviderInstance\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*displayName\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*lastSuccessfulTestRuntimeFingerprint\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(1024)"),
        )
        .replace(
            /^model\s+GitHubAppRegistration\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*githubHost\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*githubClientId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*githubAppSlug\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*githubOwnerLogin\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+GitHubAppInstallation\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^([ \t]*githubOrganizationLogin\s+String)(?![^\n]*@db\.)/m,
                "$1 @db.VarChar(256)",
            ),
        )
        .replace(
            /^model\s+TeamDirectorySource\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*displayName\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*externalSourceKey\s+String\s+@unique)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^([ \t]*eventCursor\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*activeReconcileRunId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)")
                .replace(/^([ \t]*lastErrorCode\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)"),
        )
        .replace(
            /^model\s+TeamProvisionedIdentity\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*externalUserId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*externalSubjectId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*normalizedEmail\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*displayName\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*externalLogin\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*lastSeenReconcileRunId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)"),
        )
        .replace(
            /^model\s+TeamDirectoryGroup\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*externalGroupId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*externalDisplayName\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^([ \t]*lastSeenReconcileRunId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)"),
        )
        .replace(
            /^model\s+TeamDirectoryGroupMember\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*externalGroupId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*externalUserId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*lastSeenReconcileRunId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)"),
        )
        .replace(
            /^model\s+TeamExternalGroupBinding\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*externalGroupId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+TeamCredentialActivityEvent\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*subjectDisplayName\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+(?:Team|TeamGroup)\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*description\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+TeamGroup\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*name\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+TeamCredentialResource\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                // Resource ids are caller-supplied by the V1 contract up to 256 characters.
                .replace(/^([ \t]*id\s+String\s+@id\s+@default\(cuid\(\)\))(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*(?:displayName|sourceBindingJson|directSourceVersionsJson|requestPolicyJson|disclosureCeiling)\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+(?:TeamCredentialExternalApiKey|TeamCredentialRecipientMaterial|TeamCredentialActivityEvent|TeamCredentialGroupGrant|TeamCredentialMemberGrant|SessionTeamCredentialBinding)\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*resourceId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+SessionTeamCredentialBinding\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*nativeDeliveryJson\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+TeamCredentialExternalApiKey\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*label\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+TeamCredentialRecipientMaterial\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                // The protocol emits a fixed 43-character canonical digest for source-member identity.
                .replace(/^([ \t]*sourceMemberKey\s+String)(?![^\n]*@db\.)/m, "$1 @db.Char(43)")
                // The accepted source-version contract is bounded at 256 characters.
                .replace(/^([ \t]*sourceVersion\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*recipientContentPublicKeyFingerprint\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                // Direct material can contain the protocol's multi-megabyte encrypted envelope.
                .replace(/^([ \t]*storedMaterial\s+Bytes)(?![^\n]*@db\.)/m, "$1 @db.LongBlob"),
        )
        .replace(
            /^model\s+SavedSecretResource\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^([ \t]*storedContent\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+SavedSecretResourceKeyEnvelope\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^([ \t]*encryptedDataKey\s+Bytes)(?![^\n]*@db\.)/m,
                "$1 @db.LongBlob",
            ),
        )
        .replace(
            /^model\s+SessionTeamCredentialBinding\s+\{[\s\S]*?^\}\s*$/gm,
            // Prefixed canonical slot key (encodeSessionTeamCredentialSlotKeyV1):
            // 25-char kind literal, 13 delimiter bytes (2 brackets, 8 quotes,
            // 3 commas), two ASCII ids at their 256-byte cap, and a 128-unit
            // purpose at six JSON-escape bytes per unit = 1318 bytes. The width
            // keeps the compound primary key within InnoDB's 3072-byte limit.
            (model) => model.replace(/^([ \t]*slotKey\s+Bytes)(?![^\n]*@db\.)/m, "$1 @db.VarBinary(1536)"),
        )
        .replace(
            /^model\s+(?:SessionTurn|UsageEvent)\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^([ \t]*teamCredentialResourceId\s+String\?)(?![^\n]*@db\.)/m,
                "$1 @db.VarChar(256)",
            ),
        )
        .replace(
            /^model\s+TeamCredentialUsageLimit\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^([ \t]*resourceId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^([ \t]*subjectKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^([ \t]*period\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)")
                .replace(/^([ \t]*metric\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                // Canonical decimals are deliberately not product-limited to MySQL's default 191 characters.
                .replace(/^([ \t]*maximum\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+TeamInvitation\s+\{[\s\S]*?^\}\s*$/gm,
            // Lane 02's normalized mailbox contract is the same 320-character locator as AccountEmail.
            (model) => model.replace(/^([ \t]*recipientEmailNormalized\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(320)"),
        );
}

/**
 * Pool display text is unindexed administrative content with no product length ceiling, so MySQL
 * must not infer its VARCHAR(191) default for it.
 */
function annotateMySqlMachineCollectionFields(schemaBody: string): string {
    return schemaBody.replace(
        /^model\s+(?:MachinePool|ManagedMachinePreset)\s+\{[\s\S]*?^\}\s*$/gm,
        (model) => model
            .replace(/^([ \t]*name\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^([ \t]*description\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
    );
}

function annotateMySqlCacheValueFields(schemaBody: string): string {
    return schemaBody.replace(
        /^model\s+(?:RepeatKey|SimpleCache)\s+\{[\s\S]*?^\}\s*$/gm,
        (model) => model.replace(
            /^(\s*value\s+String)(?![^\n]*@db\.)/m,
            "$1 @db.LongText",
        ),
    );
}

function annotateMySqlSessionSystemRecordFields(schemaBody: string): string {
    return schemaBody.replace(
        /^model\s+SessionSystemRecord\s+\{[\s\S]*?^\}\s*$/gm,
        (model) => model
            .replace(/^(\s*namespace\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
            .replace(/^(\s*kind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
            .replace(/^(\s*permissionTurnId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(191)")
            .replace(/^(\s*permissionRequestId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
            .replace(/^(\s*ownerKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)")
            .replace(/^(\s*pluginId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*namespaceAddressKey\s+Bytes)(?![^\n]*@db\.)/m, "$1 @db.Binary(32)")
            .replace(/^(\s*recordAddressKey\s+Bytes)(?![^\n]*@db\.)/m, "$1 @db.Binary(32)"),
    );
}

function annotateMySqlPluginPermissionIndexes(schemaBody: string): string {
    const scopeIndex = [
        "accountId",
        "pluginId",
        "capability",
        "scopeKind",
        "scopeProjectId",
        "scopeWorkspaceId",
        "authorityKind",
        "authorityMachineId",
        "authorityInstallationId",
        "status",
    ].map((field) => `${field}(length: 64)`);
    scopeIndex.push("updatedAt");

    const eventIndex = ["accountId", "pluginId", "capability", "eventKind"]
        .map((field) => `${field}(length: 64)`);
    eventIndex.push("createdAt");

    return schemaBody
        .replace(
            /@@index\(\[accountId, pluginId, capability, scopeKind, scopeProjectId, scopeWorkspaceId, authorityKind, authorityMachineId, authorityInstallationId, status, updatedAt\], map: "(plugin_permission_(?:grants|requests)_scope_idx)"\)/g,
            (_match, mapName: string) => `@@index([${scopeIndex.join(", ")}], map: "${mapName}")`,
        )
        .replace(
            /@@index\(\[accountId, pluginId, capability, eventKind, createdAt\], map: "plugin_permission_events_kind_idx"\)/g,
            `@@index([${eventIndex.join(", ")}], map: "plugin_permission_events_kind_idx")`,
        );
}

function annotateMySqlPluginCollectionFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+(?:PluginCollectionGrant|PluginCollectionKeyEnvelope)\s+\{[\s\S]*?^\}\s*$/gm,
            model => model.replace(/^(\s*rowDbId\s+String)(?![^\n]*@db\.)/m, '$1 @db.VarChar(25)'),
        )
        .replace(
            /^model\s+PluginCollectionUsage\s+\{[\s\S]*?^\}\s*$/gm,
            model => model.replace(/^(\s*(?:pluginId|collectionId)\s+String)(?![^\n]*@db\.)/gm, '$1 @db.VarChar(256)'),
        )
        .replace(
            /^model\s+PluginCollectionContractUsage\s+\{[\s\S]*?^\}\s*$/gm,
            model => model.replace(/^(\s*contractId\s+String)(?![^\n]*@db\.)/m, '$1 @db.VarChar(25)'),
        )
        .replace(
            /^model\s+PluginCollectionContract\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*collectionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*contractDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(43)"),
        )
        .replace(
            /^model\s+PluginCollectionRow\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*collectionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*rowId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*contractId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*contractDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(43)"),
        )
        .replace(
            /^model\s+PluginCollectionProjection\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*rowDbId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*collectionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*rowId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*fieldId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*typedEncodedValue\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+PluginCollectionIndexState\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*collectionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*indexId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*contractId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*contractDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(43)")
                .replace(/^(\s*buildState\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)"),
        )
        .replace(
            /^model\s+PluginCollectionIndexEntry\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*indexStateId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*encodedSortKey\s+Bytes)(?![^\n]*@db\.)/m, "$1 @db.VarBinary(2318)")
                .replace(/^(\s*rowId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+PluginCollectionRelation\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*sourceRowDbId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*(?:sourcePluginId|sourceCollectionId|sourceRowId|relationId)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)")
                .replace(/^(\s*targetKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*(?:targetPluginId|targetCollectionId|targetRowId)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)"),
        );
}

function annotateMySqlAccountEncryptionTransitionFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+AccountEncryptionTransition\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)")
                // Both fields are Account ids: retain the same MySQL width as Account.id.
                .replace(/^(\s*(?:accountId|activeAccountId)\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(191)")
                .replace(/^(\s*(?:fromEncryptionMode|toEncryptionMode|status)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(16)")
                .replace(/^(\s*(?:sourceSigningKeyFingerprint|sourceContentKeyFingerprint|targetSigningKeyFingerprint|targetContentKeyFingerprint)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(49)")
                .replace(/^(\s*targetAccountPublicKey\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)"),
        )
        .replace(
            /^model\s+AccountEncryptionTransitionCollectionStage\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*transitionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)")
                .replace(/^(\s*(?:pluginId|collectionId|rowId)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)")
                .replace(/^(\s*contractDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(43)"),
        )
        .replace(
            /^model\s+AccountEncryptionTransitionAutomationStageState\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*transitionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)"),
        )
        .replace(
            /^model\s+AccountEncryptionTransitionAutomationStage\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)")
                .replace(/^(\s*transitionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(36)")
                .replace(/^(\s*participantKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^(\s*(?:participantId|automationId)\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)")
                // Staged Automation facts hold whole retained private-content
                // envelopes, far past MySQL's VARCHAR(191) default for String.
                .replace(/^(\s*sourceContent\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText")
                .replace(/^(\s*targetContent\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        );
}

function annotateMySqlPluginAvailabilityFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+AccountPluginIntent\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*desiredVersion\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+AccountPluginDeclarationBody\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*declarationDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+AccountPluginRelease\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*version\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*archiveDigestSha256\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+AccountPluginUiArtifact\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*releaseId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*contributionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*tier\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^(\s*platform\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)")
                .replace(/^(\s*artifactDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+PluginMachineMaterialization\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*serverIdentityId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*materializationId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*pluginId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*version\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*sourceClass\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^(\s*archiveDigestSha256\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)")
                .replace(/^(\s*trustState\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)"),
        );
}

function annotateMySqlEventAutomationFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+AutomationTrigger\s+\{[\s\S]*?^\}\s*$/gm,
            // Qualified Action ids and saved filters can exceed VARCHAR(191).
            (model) => model.replace(/^(\s*(?:actionId|schedulePolicyEnvelope)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+Automation\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                // Workflow reference grammar exceeds VARCHAR(191); the prefix
                // narrows only this non-unique index, never the stored value.
                .replace(/^(\s*workflowDefinitionId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText")
                .replace(
                    /@@index\(\[accountId, workflowDefinitionId\], map: "Automation_account_workflow_idx"\)/u,
                    '@@index([accountId, workflowDefinitionId(length: 191)], map: "Automation_account_workflow_idx")',
                ),
        )
        .replace(
            /^model\s+AutomationRun\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*occurrenceKey\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.Char(43)")
                .replace(
                    /^(\s*(?:triggerEvidenceEnvelope|executionInputEnvelope|resultEnvelope|replyContextEnvelope)\s+String\?)(?![^\n]*@db\.)/gm,
                    "$1 @db.LongText",
                ),
        )
        .replace(
            /^model\s+AutomationWorkerClaimReceipt\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(
                    /^(\s*id\s+String\s+@id)(?![^\n]*@db\.)/m,
                    "$1 @db.VarChar(64)",
                )
                .replace(
                    /^(\s*claimResultJson\s+String)(?![^\n]*@db\.)/m,
                    "$1 @db.LongText",
                ),
        )
        .replace(
            /^model\s+AutomationEventSourceCatalogStatus\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(
                    /^(\s*eventPluginId\s+String)(?![^\n]*@db\.)/m,
                    "$1 @db.VarChar(256)",
                )
                .replace(
                    /^(\s*reporterMaterializationId\s+String)(?![^\n]*@db\.)/m,
                    "$1 @db.VarChar(256)",
                )
                .replace(
                    /^(\s*scopeKey\s+String)(?![^\n]*@db\.)/m,
                    "$1 @db.VarChar(40)",
                )
                .replace(
                    /^(\s*reporterImmutableGenerationId\s+String)(?![^\n]*@db\.)/m,
                    "$1 @db.VarChar(256)",
                ),
        )
        .replace(
            /^model\s+AutomationEventSourceStatus\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^(\s*reporterImmutableGenerationId\s+String)(?![^\n]*@db\.)/m,
                "$1 @db.VarChar(256)",
            ),
        );
}

function annotateMySqlPluginWebhookIngressFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+PluginWebhookRoute\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*opaqueRouteId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(128)")
                .replace(/^(\s*(?:verifierKind|routingKind)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(64)")
                .replace(/^(\s*operatorPluginId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*operatorWebhookContributionId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(128)")
                .replace(/^(\s*accountEndpointId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(28)")
                .replace(/^(\s*(?:currentCredentialId|previousCredentialId)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(25)"),
        )
        .replace(
            /^model\s+PluginWebhookEndpoint\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(28)")
                .replace(/^(\s*pluginId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*(?:webhookContributionId|handlerActionId|sourceInstanceId|ensureIdempotencyKey)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(128)")
                .replace(/^(\s*checkId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(2000)")
                .replace(/^(\s*checkIdDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
                .replace(/^(\s*ensureRequestFingerprint\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
                .replace(/^(\s*setupKind\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*routingKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*routeId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*providerInstallationId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*(?:target|previousTarget).*\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)"),
        )
        .replace(
            /^model\s+PluginWebhookEndpointOperation\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*endpointId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(28)")
                .replace(/^(\s*operationKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)")
                .replace(/^(\s*idempotencyKey\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(128)")
                .replace(/^(\s*resultKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(
                    /^(\s*(?:requestTargetMachineId|requestTargetMaterializationId|requestTargetPluginId|resultPreviousTargetMachineId|resultPreviousTargetMaterializationId|resultPreviousTargetPluginId|resultTargetMachineId|resultTargetMaterializationId|resultTargetPluginId)\s+String\?)(?![^\n]*@db\.)/gm,
                    "$1 @db.VarChar(256)",
                ),
        )
        .replace(
            /^model\s+PluginWebhookCredential\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*routeId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*credentialVersionId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*(?:verifierKind|state)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(64)"),
        )
        .replace(
            /^model\s+PluginWebhookDelivery\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*id\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*endpointId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(28)")
                .replace(/^(\s*routeId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(25)")
                .replace(/^(\s*deliveryIdentityDigest\s+String)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
                .replace(/^(\s*verifierKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*target.*\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)")
                .replace(/^(\s*payloadKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)")
                .replace(/^(\s*state\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^(\s*(?:leaseId|claimedByMachineId|claimedByMachineInstallationId)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(256)")
                .replace(/^(\s*(?:lastErrorCode|terminalDisposition|discardReasonCode)\s+String\?)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(128)"),
        )
        .replace(
            /@@index\(\[targetMachineId, targetMachineInstallationId, targetMaterializationId, state, nextAttemptAt\], map: "([^"]+)"\)/g,
            (_match, mapName: string) => `@@index([targetMachineId(length: 64), targetMachineInstallationId(length: 64), targetMaterializationId(length: 64), state(length: 32), nextAttemptAt], map: "${mapName}")`,
        );
}

function annotateMySqlSessionOrganizationFields(schemaBody: string): string {
    return schemaBody
        .replace(/^(\s*displayDbValue\s+String\??)(?![^\n]*@db\.)/gm, "$1 @db.LongText")
        .replace(
            /^model\s+SessionOrganizationFolder\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*folderHash\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)")
                .replace(/^(\s*parentHash\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+SessionOrganizationTag\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*tagHash\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+SessionOrganizationOrderEntry\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*scopeKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*scopeHash\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)")
                .replace(/^(\s*itemKind\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(64)")
                .replace(/^(\s*itemHash\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        )
        .replace(
            /^model\s+SessionOrganizationLabel\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*scopeHash\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(71)"),
        );
}

function annotateMySqlSessionSubagentCustodyFields(schemaBody: string): string {
    return schemaBody.replace(
        /(^model\s+SessionSubagentCustody\s+\{[\s\S]*?^\}\s*$)|(^model\s+SessionSubagentCustodyReceipt\s+\{[\s\S]*?^\}\s*$)/gm,
        (model) => model
            .replace(/^(\s*subagentId\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*groupId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*resultSubagentId\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*resultGroupId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*subagentKey\s+String)(?![^\n]*@db\.)/m, "$1 @db.Char(64)"),
    );
}

function annotateMySqlVoiceIdentityFields(schemaBody: string): string {
    return schemaBody.replace(
        /(^model\s+VoiceSessionLease\s+\{[\s\S]*?^\}\s*$)|(^model\s+VoiceConversation\s+\{[\s\S]*?^\}\s*$)/gm,
        (model) => model
            .replace(/^(\s*sessionId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
            // The prepare/activate release retains the predecessor raw indexes.
            // VARCHAR(512) would exceed InnoDB's key limit for the lease index.
            .replace(/^(\s*providerConversationId\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.VarChar(191)")
            // Old writers omit this value until the later contract release.
            .replace(
                /^(\s*providerConversationKey\s+String\?)(?![^\n]*@db\.)/m,
                "$1 @db.Char(64)",
            ),
    );
}

function annotateMySqlQualifiedConnectedAccountFields(schemaBody: string): string {
    return schemaBody.replace(
        /(^model\s+ServiceAccountToken\s+\{[\s\S]*?^\}\s*$)|(^model\s+ConnectedServiceUsageSource\s+\{[\s\S]*?^\}\s*$)|(^model\s+ConnectedServiceAuthGroup\s+\{[\s\S]*?^\}\s*$)|(^model\s+ConnectedServiceAuthGroupMember\s+\{[\s\S]*?^\}\s*$)/gm,
        (model) => model
            .replace(/^(\s*servicePluginId\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*serviceLocalId\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*connectedAccountId\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.LongText")
            .replace(/^(\s*qualifiedServiceDigest\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
            .replace(/^(\s*qualifiedIdentityDigest\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
            .replace(/^(\s*qualifiedGroupDigest\s+String\??)(?![^\n]*@db\.)/m, "$1 @db.Char(64)")
            .replace(/^(\s*activeConnectedAccountId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
    );
}

function annotateMySqlAccountApiTokenFields(schemaBody: string): string {
    return schemaBody.replace(
        /^model\s+AccountApiToken\s+\{[\s\S]*?^\}\s*$/gm,
        (model) => model.replace(/^\s*(label\s+String)(?![^\n]*@db\.)/m, "    $1 @db.LongText"),
    );
}

function annotateMySqlAccountDirectoryFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+AccountHomeDirectoryEntry\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*canonicalServerUrl\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^(\s*label\s+String)(?![^\n]*@db\.)/m, "$1 @db.LongText"),
        )
        .replace(
            /^model\s+AccountDirectoryLink\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^(\s*issuerSubjectId\s+String)(?![^\n]*@db\.)/m,
                "$1 @db.VarChar(256)",
            ),
        )
        .replace(
            /^model\s+AuthPairingSession\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*flow\s+String\s+@default\("direct_qr"\))(?![^\n]*@db\.)/m, "$1 @db.VarChar(32)")
                .replace(/^(\s*requesterIssuerSubjectId\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(256)")
                .replace(/^(\s*approvalStatus\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(16)"),
        );
}

function annotateMySqlAccountAuthFields(schemaBody: string): string {
    return schemaBody
        .replace(
            /^model\s+AccountIdentity\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model
                .replace(/^(\s*providerUserId\s+String)(?![^\n]*@db\.)/m, "$1 @db.VarChar(512)")
                .replace(/^(\s*providerLogin\s+String\?)(?![^\n]*@db\.)/m, "$1 @db.VarChar(320)"),
        )
        .replace(
            /^model\s+AccountEmail\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(/^(\s*(?:address|normalizedEmail)\s+String)(?![^\n]*@db\.)/gm, "$1 @db.VarChar(320)"),
        )
        .replace(
            /^model\s+AccountAuthRequest\s+\{[\s\S]*?^\}\s*$/gm,
            (model) => model.replace(
                /^(\s*tokenEncrypted\s+String\?)(?![^\n]*@db\.)/m,
                "$1 @db.Text",
            ),
        );
}

/**
 * Neither SQLite nor MySQL can name a primary-key constraint, so Prisma rejects
 * `@@id([...], map: "...")` for those providers even though PostgreSQL accepts it.
 * The canonical PostgreSQL schema keeps the constraint name (its migrations create
 * it); the derived provider schemas drop only that argument. `@@unique`/`@@index`
 * names stay intact — both providers can name those.
 */
function stripBlockIdMapArgument(schemaBody: string): string {
    const marker = "@@id(";
    let out = "";
    let cursor = 0;

    for (;;) {
        const start = schemaBody.indexOf(marker, cursor);
        if (start === -1) break;

        const argsStart = start + marker.length;
        const argsEnd = findMatchingCloseParen(schemaBody, argsStart);
        if (argsEnd === -1) break;

        const keptArgs = splitTopLevelArgs(schemaBody.slice(argsStart, argsEnd))
            .filter((arg) => !/^\s*map\s*:/.test(arg))
            .map((arg) => arg.trim());
        out += schemaBody.slice(cursor, start) + `${marker}${keptArgs.join(", ")})`;
        cursor = argsEnd + 1;
    }

    return out + schemaBody.slice(cursor);
}

/** Index of the `)` closing the argument list that starts at `argsStart`, or -1. */
function findMatchingCloseParen(text: string, argsStart: number): number {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = argsStart; i < text.length; i += 1) {
        const ch = text[i]!;
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === "(") depth += 1;
        else if (ch === ")") {
            if (depth === 0) return i;
            depth -= 1;
        }
    }
    return -1;
}

function stripRelationMapArguments(schemaBody: string): string {
    return schemaBody.replace(/@relation\(([^)]*)\)/g, (_match, args: string) => {
        const keptArgs = splitTopLevelArgs(args).filter((arg) => !/^\s*map\s*:/.test(arg));
        return `@relation(${keptArgs.map((arg) => arg.trim()).join(", ")})`;
    });
}

function splitTopLevelArgs(args: string): string[] {
    const out: string[] = [];
    let start = 0;
    let bracketDepth = 0;
    let inString = false;
    let escaped = false;

    for (let i = 0; i < args.length; i += 1) {
        const ch = args[i]!;
        if (inString) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === "\\") {
                escaped = true;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            escaped = false;
            continue;
        }
        if (ch === "[") {
            bracketDepth += 1;
            continue;
        }
        if (ch === "]") {
            bracketDepth = Math.max(0, bracketDepth - 1);
            continue;
        }
        if (ch === "," && bracketDepth === 0) {
            out.push(args.slice(start, i));
            start = i + 1;
        }
    }

    out.push(args.slice(start));
    return out.filter((arg) => arg.trim().length > 0);
}

function resolveRepoRoot(): string {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);
    return join(__dirname, '..');
}

async function writeIfChanged(path: string, next: string, normalize: (s: string) => string): Promise<boolean> {
    let existing = '';
    try {
        existing = await readFile(path, 'utf-8');
    } catch {
        // ignore
    }
    if (normalize(existing) === normalize(next)) {
        return false;
    }
    await mkdir(dirname(path), { recursive: true });
    // A captured revision can share this file with its base. Replace it, never write through.
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, next, 'utf-8');
    await rename(temporary, path);
    return true;
}

async function main(args: string[]): Promise<void> {
    const check = args.includes('--check');
    const quiet = args.includes('--quiet');

    const root = resolveRepoRoot();
    const masterPath = join(root, 'prisma', 'schema.prisma');
    const sqlitePath = join(root, 'prisma', 'sqlite', 'schema.prisma');
    const mysqlPath = join(root, 'prisma', 'mysql', 'schema.prisma');
    const enumsTsPath = join(root, 'sources', 'storage', 'enums.generated.ts');

    const master = await readFile(masterPath, 'utf-8');
    const generatedSqlite = generateSqliteSchemaFromPostgres(master);
    const generatedMysql = generateMySqlSchemaFromPostgres(master);
    const enumsTs = generateEnumsTsFromPostgres(master);

    if (check) {
        let existing = '';
        try {
            existing = await readFile(sqlitePath, 'utf-8');
        } catch {
            // ignore
        }
        if (normalizeSchemaText(existing) !== normalizeSchemaText(generatedSqlite)) {
            console.error('[schema] prisma/sqlite/schema.prisma is out of date.');
            console.error('[schema] Run: yarn schema:sync');
            process.exit(1);
        }

        let existingMysql = '';
        try {
            existingMysql = await readFile(mysqlPath, 'utf-8');
        } catch {
            // ignore
        }
        if (normalizeSchemaText(existingMysql) !== normalizeSchemaText(generatedMysql)) {
            console.error('[schema] prisma/mysql/schema.prisma is out of date.');
            console.error('[schema] Run: yarn schema:sync');
            process.exit(1);
        }

        let existingEnums = '';
        try {
            existingEnums = await readFile(enumsTsPath, 'utf-8');
        } catch {
            // ignore
        }
        if (normalizeGeneratedTs(existingEnums) !== normalizeGeneratedTs(enumsTs)) {
            console.error('[schema] sources/storage/enums.generated.ts is out of date.');
            console.error('[schema] Run: yarn schema:sync');
            process.exit(1);
        }

        if (!quiet) {
            console.log('[schema] prisma/sqlite/schema.prisma is up to date.');
            console.log('[schema] prisma/mysql/schema.prisma is up to date.');
            console.log('[schema] sources/storage/enums.generated.ts is up to date.');
        }
        return;
    }

    if (!quiet) {
        const wroteSqlite = await writeIfChanged(sqlitePath, generatedSqlite, normalizeSchemaText);
        const wroteMysql = await writeIfChanged(mysqlPath, generatedMysql, normalizeSchemaText);
        const wroteEnums = await writeIfChanged(enumsTsPath, enumsTs, normalizeGeneratedTs);
        if (wroteSqlite) console.log('[schema] Wrote prisma/sqlite/schema.prisma');
        if (wroteMysql) console.log('[schema] Wrote prisma/mysql/schema.prisma');
        if (wroteEnums) console.log('[schema] Wrote sources/storage/enums.generated.ts');
        if (!wroteSqlite && !wroteMysql && !wroteEnums) console.log('[schema] No changes.');
    } else {
        await writeIfChanged(sqlitePath, generatedSqlite, normalizeSchemaText);
        await writeIfChanged(mysqlPath, generatedMysql, normalizeSchemaText);
        await writeIfChanged(enumsTsPath, enumsTs, normalizeGeneratedTs);
    }
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;
if (isMain) {
    // eslint-disable-next-line no-void
    void main(process.argv.slice(2)).catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
