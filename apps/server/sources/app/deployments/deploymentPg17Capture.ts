import type { Deployment, DeploymentDomain, DeploymentEnvironment, DeploymentTargetLink, DeploymentTargetLinkMachine, Prisma } from '@prisma/client';
import * as privacyKit from 'privacy-kit';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import type { DeploymentPendingDeployV1 } from '@happier-dev/protocol';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import type { AccountStatus } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import {
    SERVER_IDENTITY_CACHE_KEY,
    projectCurrentServerIdentityId,
    readCachedServerIdentityIdForHotPath,
} from '@/app/serverIdentity/serverIdentity';
import {
    projectSourceAccessCaptureSql,
    resolveProjectSourceAccessFromCapture,
    type ProjectSourceAccessCapture,
} from '@/app/projects/sources/projectSourceReadCapture';
import type { ProjectSourceAccessResult, ProjectSourceRow } from '@/app/projects/sources/projectSourceService';
import {
    artifactPageReadCaptureSql,
    materializeArtifactPageRead,
    type ArtifactPageReadCapture,
} from '@/app/artifacts/artifactPageReadCapture';
import { projectArtifactSourceReadersFromFacts } from '@/app/artifacts/artifactSourceReaders';
import { isHostedDeploymentArtifactStoredKind, isPlainArtifactDataKeyBytes } from '@/app/artifacts/artifactStoredContent';
import {
    deploymentFailure,
    projectDeploymentSourceAdmission,
    type AdmittedDeploymentMachineRow,
    type DeploymentAuthentication,
    type DeploymentFailure,
    type DeploymentSourceAdmission,
} from './deploymentAdmission';
import type { DeploymentEnvironmentPrincipalRow } from './deploymentEnvironmentDeployers';
import type { DeploymentEnvironmentRow } from './deploymentEnvironmentService';
import {
    projectDeploymentStoredContentAuthority,
    projectDeploymentStoredContentRevision,
    type DeploymentContentReference,
} from './deploymentStoredContent';
import { deploymentInProgressStates } from './deploymentAcceptedExecution';

export function isPostgresDeploymentDialect(): boolean {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres';
}

type JsonDates<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] extends Date ? number : number | null };

type CapturedEnvironmentCore = JsonDates<DeploymentEnvironmentRow, 'createdAt' | 'updatedAt' | 'deletedAt'>;
type CapturedTargetLinkCore = JsonDates<DeploymentTargetLink, 'createdAt' | 'updatedAt' | 'deletedAt' | 'detachedAt'> & {
    machines: DeploymentTargetLinkMachine[];
};
type CapturedDeploymentCore = JsonDates<Deployment, 'requestedAt' | 'startedAt' | 'settledAt' | 'cancelRequestedAt'>;
type CapturedDomainCore = JsonDates<DeploymentDomain, 'createdAt' | 'updatedAt' | 'deletedAt' | 'observedAt'>;
type CapturedProjectSourceCore = JsonDates<ProjectSourceRow, 'createdAt' | 'updatedAt' | 'deletedAt'>;

export type HydratedEnvironmentRow = DeploymentEnvironmentRow & {
    principals: DeploymentEnvironmentPrincipalRow[];
    previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
};

export type HydratedTargetLinkRow = DeploymentTargetLink & {
    machines: DeploymentTargetLinkMachine[];
};

const toDate = (value: number | string): Date => new Date(Number(value));
const toNullableDate = (value: number | string | null): Date | null => (value === null ? null : new Date(Number(value)));
const toBytes = (value: string): Uint8Array<ArrayBuffer> => privacyKit.decodeBase64(value.replaceAll('\n', ''));

function environmentDatesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`to_jsonb(${a}) || jsonb_build_object(
        'createdAt', EXTRACT(EPOCH FROM ${a}."createdAt") * 1000,
        'updatedAt', EXTRACT(EPOCH FROM ${a}."updatedAt") * 1000,
        'deletedAt', EXTRACT(EPOCH FROM ${a}."deletedAt") * 1000
    )`;
}

function targetLinkDatesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`to_jsonb(${a}) || jsonb_build_object(
        'createdAt', EXTRACT(EPOCH FROM ${a}."createdAt") * 1000,
        'updatedAt', EXTRACT(EPOCH FROM ${a}."updatedAt") * 1000,
        'deletedAt', EXTRACT(EPOCH FROM ${a}."deletedAt") * 1000,
        'detachedAt', EXTRACT(EPOCH FROM ${a}."detachedAt") * 1000
    )`;
}

function targetLinkWithMachinesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`${targetLinkDatesSql(alias)} || jsonb_build_object(
        'machines', COALESCE((
            SELECT jsonb_agg(to_jsonb(m) ORDER BY m."position" ASC)
            FROM "DeploymentTargetLinkMachine" m
            WHERE m."targetLinkId" = ${a}."id"
        ), '[]'::jsonb)
    )`;
}

function deploymentDatesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`to_jsonb(${a}) || jsonb_build_object(
        'requestedAt', EXTRACT(EPOCH FROM ${a}."requestedAt") * 1000,
        'startedAt', EXTRACT(EPOCH FROM ${a}."startedAt") * 1000,
        'settledAt', EXTRACT(EPOCH FROM ${a}."settledAt") * 1000,
        'cancelRequestedAt', EXTRACT(EPOCH FROM ${a}."cancelRequestedAt") * 1000
    )`;
}

function domainDatesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`to_jsonb(${a}) || jsonb_build_object(
        'createdAt', EXTRACT(EPOCH FROM ${a}."createdAt") * 1000,
        'updatedAt', EXTRACT(EPOCH FROM ${a}."updatedAt") * 1000,
        'deletedAt', EXTRACT(EPOCH FROM ${a}."deletedAt") * 1000,
        'observedAt', EXTRACT(EPOCH FROM ${a}."observedAt") * 1000
    )`;
}

function projectSourceDatesSql(alias: string): Prisma.Sql {
    const a = prismaRuntime.raw(alias);
    return prismaRuntime.sql`to_jsonb(${a}) || jsonb_build_object(
        'createdAt', EXTRACT(EPOCH FROM ${a}."createdAt") * 1000,
        'updatedAt', EXTRACT(EPOCH FROM ${a}."updatedAt") * 1000,
        'deletedAt', EXTRACT(EPOCH FROM ${a}."deletedAt") * 1000
    )`;
}

function principalsSubquerySql(environmentIdExpr: Prisma.Sql): Prisma.Sql {
    return prismaRuntime.sql`COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'purpose', dp."purpose",
            'principalKind', dp."principalKind",
            'principalId', dp."principalId",
            'principalTeamId', dp."principalTeamId"
        ))
        FROM "DeploymentEnvironmentDeployer" dp
        WHERE dp."environmentId" = ${environmentIdExpr}
    ), '[]'::jsonb)`;
}

function previewCompanionSubquerySql(companionIdExpr: Prisma.Sql): Prisma.Sql {
    return prismaRuntime.sql`(
        SELECT jsonb_build_object('previewTemplateEnvironmentId', parent."previewTemplateEnvironmentId")
        FROM "DeploymentEnvironment" parent
        WHERE parent."id" = ${companionIdExpr}
    )`;
}

function serverIdentityColumnSql(): Prisma.Sql {
    if (readCachedServerIdentityIdForHotPath(process.env) !== null) {
        return prismaRuntime.sql`NULL::text`;
    }
    return prismaRuntime.sql`(SELECT "value" FROM "SimpleCache" WHERE "key" = ${SERVER_IDENTITY_CACHE_KEY})`;
}

export function resolveCapturedServerIdentityId(captured: string | null): string | null {
    return projectCurrentServerIdentityId(captured, process.env);
}

/** Fast path for single-owner personal Sources with empty audience when the actor is already proven active. */
export function resolveKnownPersonalSourceAudience(
    source: DeploymentSourceAdmission['source'],
    owner: ProjectSourceOwnerV1,
    actorAccountId: string,
    actorActive: boolean,
): string[] | undefined {
    if (actorActive && owner.kind === 'account' && owner.accountId === actorAccountId && source.audience.length === 0) {
        return [actorAccountId];
    }
    return undefined;
}

export function materializeEnvironmentRow(row: CapturedEnvironmentCore): DeploymentEnvironmentRow {
    return {
        ...row,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
        deletedAt: toNullableDate(row.deletedAt),
    };
}

export function materializeTargetLinkRow(row: CapturedTargetLinkCore): HydratedTargetLinkRow {
    return {
        ...row,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
        deletedAt: toNullableDate(row.deletedAt),
        detachedAt: toNullableDate(row.detachedAt),
    };
}

export function materializeDeploymentRow(row: CapturedDeploymentCore): Deployment {
    return {
        ...row,
        requestedAt: toDate(row.requestedAt),
        startedAt: toNullableDate(row.startedAt),
        settledAt: toNullableDate(row.settledAt),
        cancelRequestedAt: toNullableDate(row.cancelRequestedAt),
    };
}

export function materializeDomainRow(row: CapturedDomainCore): DeploymentDomain {
    return {
        ...row,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
        deletedAt: toNullableDate(row.deletedAt),
        observedAt: toNullableDate(row.observedAt),
    };
}

export function materializeProjectSourceRow(row: CapturedProjectSourceCore): ProjectSourceRow {
    return {
        ...row,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
        deletedAt: toNullableDate(row.deletedAt),
    };
}

/** Checks whether a captured Artifact is a hosted plain artifact owned by an E2EE Account (needs incumbent fallback). */
function isHostedE2eeCapturedArtifact(capture: ArtifactPageReadCapture): boolean {
    return capture.account.encryptionMode === 'e2ee'
        && isHostedDeploymentArtifactStoredKind(capture.kind)
        && isPlainArtifactDataKeyBytes(toBytes(capture.dataEncryptionKey));
}

/**
 * Evaluates a PG17-captured Artifact through the canonical Artifact and Deployment content owners.
 * Returns `{ status: 'fallback' }` only for hosted-on-E2EE artifacts or empty/corrupt-body fixtures
 * where header-only fallback is required to preserve exact parity with `readArtifactHeadersForCallerInTx`.
 */
export function evaluateCapturedDeploymentContent(input: Readonly<{
    capture: ArtifactPageReadCapture | null;
    actorAccountId: string;
    actorStatus: AccountStatus;
    projectSourceId: string;
    admittedSource: Extract<ProjectSourceAccessResult, { ok: true }> | null;
    owner: ProjectSourceOwnerV1;
    reference: DeploymentContentReference;
    expectedStoredKind: string;
    access: 'read' | 'write';
    preserveOwnerMode?: true;
    pendingDeploy?: DeploymentPendingDeployV1;
    ownerAccountAdminGrant?: boolean;
}>):
    | Readonly<{ status: 'ok' }>
    | Readonly<{ status: 'failure'; failure: DeploymentFailure }>
    | Readonly<{ status: 'fallback' }> {
    const { capture, actorAccountId, actorStatus, projectSourceId, admittedSource, owner, reference, expectedStoredKind, access } = input;
    if (!capture) return { status: 'failure', failure: deploymentFailure('deployment_content_unavailable') };
    if (isHostedE2eeCapturedArtifact(capture)) return { status: 'fallback' };
    const readers = admittedSource
        ? projectArtifactSourceReadersFromFacts({
            artifact: capture,
            reference: { projectSourceId, contentArtifactId: reference.contentArtifactId, expectedStoredKind },
            admittedSource,
            readers: [{ accountId: actorAccountId, account: { status: actorStatus } }],
        })
        : [];
    const read = materializeArtifactPageRead(capture, { actorAccountId, sourceReaderAccounts: readers });
    if (!read.ok) {
        if (read.error === 'artifact_content_unavailable') return { status: 'fallback' };
        return { status: 'failure', failure: deploymentFailure('deployment_content_unavailable') };
    }
    const ownerControlsContent = owner.kind === 'team'
        ? capture.grants.some(grant => grant.principalKind === 'team'
            && grant.teamId === owner.teamId
            && grant.accessLevel === 'admin'
            && grant.team?.archivedAt === null)
        : read.artifact.ownerAccountId === owner.accountId
            || (expectedStoredKind === DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1
                && (input.ownerAccountAdminGrant === true
                    || capture.grants.some(grant => grant.principalKind === 'account'
                        && grant.accountId === owner.accountId
                        && grant.accessLevel === 'admin')));
    const authorityFailure = projectDeploymentStoredContentAuthority(read.artifact, owner, expectedStoredKind, access, ownerControlsContent);
    if (authorityFailure) return { status: 'failure', failure: authorityFailure };
    if (input.preserveOwnerMode && read.artifact.encryptionMode === 'plain' && capture.account.encryptionMode !== 'plain') {
        return { status: 'failure', failure: deploymentFailure('deployment_content_unavailable') };
    }
    if (input.pendingDeploy && (read.artifact.encryptionMode === 'plain') !== (input.pendingDeploy.t === 'plain')) {
        return { status: 'failure', failure: deploymentFailure('deployment_content_unavailable') };
    }
    const revisionFailure = projectDeploymentStoredContentRevision(read.artifact, reference);
    if (revisionFailure) return { status: 'failure', failure: revisionFailure };
    return { status: 'ok' };
}

/** Evaluates read-only header readability for an Environment or Link Artifact from PG17 capture. */
export function evaluateCapturedArtifactHeaderReadability(input: Readonly<{
    capture: ArtifactPageReadCapture | null;
    actorAccountId: string;
    actorStatus: AccountStatus;
    projectSourceId: string;
    admittedSource: Extract<ProjectSourceAccessResult, { ok: true }> | null;
    expectedStoredKind: string;
}>): 'ok' | 'denied' | 'fallback' {
    const { capture, actorAccountId, actorStatus, projectSourceId, admittedSource, expectedStoredKind } = input;
    if (!capture) return 'denied';
    if (isHostedE2eeCapturedArtifact(capture)) return 'fallback';
    const readers = admittedSource
        ? projectArtifactSourceReadersFromFacts({
            artifact: capture,
            reference: { projectSourceId, contentArtifactId: capture.id, expectedStoredKind },
            admittedSource,
            readers: [{ accountId: actorAccountId, account: { status: actorStatus } }],
        })
        : [];
    const read = materializeArtifactPageRead(capture, { actorAccountId, sourceReaderAccounts: readers });
    if (read.ok) return 'ok';
    return read.error === 'artifact_content_unavailable' ? 'fallback' : 'denied';
}

// ============================================================================
// 1. DEP-01: Single-statement PG17 Inventory Page Capture
// ============================================================================

type CapturedInventoryRuntimeLink = CapturedTargetLinkCore & {
    activeDeployment: CapturedDeploymentCore | null;
};

type CapturedInventoryCandidate = {
    environment: CapturedEnvironmentCore & {
        principals: DeploymentEnvironmentPrincipalRow[];
        previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
        deployments: CapturedDeploymentCore[];
        domains: CapturedDomainCore[];
        runtimeTargetLink: CapturedInventoryRuntimeLink | null;
    };
    dataTargetLinks: CapturedTargetLinkCore[];
    grantedLinks: Array<{ id: string; contentArtifactId: string }>;
};

type CapturedInventoryRow = {
    serverIdentity: string | null;
    sources: ProjectSourceAccessCapture;
    candidates: CapturedInventoryCandidate[];
    artifacts: Record<string, ArtifactPageReadCapture | null>;
};

export type MaterializedInventoryCandidate = {
    environment: HydratedEnvironmentRow & {
        deployments: Deployment[];
        domains: DeploymentDomain[];
        runtimeTargetLink: (HydratedTargetLinkRow & { activeDeployment: Deployment | null }) | null;
    };
    dataTargetLinks: HydratedTargetLinkRow[];
    grantedLinks: Array<{ id: string; contentArtifactId: string }>;
};

/**
 * Single PG17 CTE capturing the complete `GET /v1/deployments/environments` page:
 * visibility (Source + Link grants), hydrated environments, principals, latest deployment,
 * active domains, runtimeTargetLink (+ machines + activeDeployment), optional dataTargetLinks
 * (+ machines), Source access capture, and Artifact captures — zero `Artifact.body` leaks.
 */
export async function capturePostgresDeploymentEnvironmentInventoryPageInTx(
    tx: Tx,
    actorAccountId: string,
    input: Readonly<{
        projectSourceId?: string;
        includeDeleted?: boolean;
        dataTargetLinks?: boolean;
        cursor?: string;
        limit: number;
    }>,
    authentication: DeploymentAuthentication,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedInventoryRow[]>(sql`
        WITH actor_teams AS MATERIALIZED (
            SELECT m."teamId" FROM "TeamMembership" m
            JOIN "Team" t ON t."id" = m."teamId"
            JOIN "Account" a ON a."id" = m."accountId"
            WHERE m."accountId" = ${actorAccountId} AND m."status" = 'active'
                AND a."status" = 'active' AND t."archivedAt" IS NULL
        ), actor_groups AS MATERIALIZED (
            SELECT g."teamId", g."teamGroupId" FROM "TeamGroupMembership" g
            JOIN "TeamMembership" m ON m."id" = g."teamMembershipId" AND m."teamId" = g."teamId"
            JOIN actor_teams at ON at."teamId" = g."teamId"
            JOIN "TeamGroup" tg ON tg."id" = g."teamGroupId" AND tg."teamId" = g."teamId"
            WHERE m."accountId" = ${actorAccountId} AND m."status" = 'active' AND tg."archivedAt" IS NULL
        ), readable_sources AS MATERIALIZED (
            SELECT s."id" FROM "ProjectSource" s
            WHERE (
                (s."owner" IS NULL AND s."createdByAccountId" = ${actorAccountId})
                OR s."owner" @> jsonb_build_object('kind', 'account', 'accountId', ${actorAccountId}::text)
                OR s."audience" @> jsonb_build_array(jsonb_build_object('principal', jsonb_build_object('kind', 'account', 'accountId', ${actorAccountId}::text)))
                OR EXISTS (SELECT 1 FROM actor_teams t WHERE s."owner" @> jsonb_build_object('kind', 'team', 'teamId', t."teamId")
                    OR s."audience" @> jsonb_build_array(jsonb_build_object('principal', jsonb_build_object('kind', 'team', 'teamId', t."teamId"))))
                OR EXISTS (SELECT 1 FROM actor_groups g WHERE s."audience" @> jsonb_build_array(jsonb_build_object('principal', jsonb_build_object('kind', 'group', 'teamId', g."teamId", 'groupId', g."teamGroupId"))))
            )
            ${input.projectSourceId ? sql`AND s."id" = ${input.projectSourceId}` : sql``}
        ), granted_link_artifacts AS MATERIALIZED (
            SELECT DISTINCT g."artifactId" FROM "ArtifactGrant" g
            JOIN "Artifact" a ON a."id" = g."artifactId"
            WHERE a."deletedAt" IS NULL AND a."kind" = ${DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1}
                AND (
                    (g."principalKind" = 'account' AND g."accountId" = ${actorAccountId})
                    OR (g."principalKind" = 'team' AND g."teamId" IN (SELECT "teamId" FROM actor_teams))
                    OR (g."principalKind" = 'group' AND g."teamGroupId" IN (SELECT "teamGroupId" FROM actor_groups))
                )
        ), link_granted_envs AS MATERIALIZED (
            SELECT DISTINCT tl."environmentId" FROM "DeploymentTargetLink" tl
            JOIN granted_link_artifacts gla ON gla."artifactId" = tl."contentArtifactId"
            ${input.projectSourceId ? sql`JOIN "DeploymentEnvironment" de ON de."id" = tl."environmentId" AND de."projectSourceId" = ${input.projectSourceId}` : sql``}
        ), page_envs AS MATERIALIZED (
            SELECT e.* FROM "DeploymentEnvironment" e
            WHERE (
                e."projectSourceId" IN (SELECT "id" FROM readable_sources)
                OR e."id" IN (SELECT "environmentId" FROM link_granted_envs)
            )
            ${input.includeDeleted ? sql`` : sql`AND e."deletedAt" IS NULL`}
            ${input.projectSourceId ? sql`AND e."projectSourceId" = ${input.projectSourceId}` : sql``}
            ${input.cursor ? sql`AND e."id" < ${input.cursor}` : sql``}
            ORDER BY e."id" DESC
            LIMIT ${input.limit + 1}
        ), page_data_links AS MATERIALIZED (
            ${input.dataTargetLinks
                ? sql`SELECT tl."environmentId", tl."id", tl."contentArtifactId",
                        ${targetLinkWithMachinesSql('tl')} AS link_json
                    FROM "DeploymentTargetLink" tl
                    WHERE tl."environmentId" IN (SELECT "id" FROM page_envs)
                        AND tl."role" = 'data' AND tl."deletedAt" IS NULL AND tl."detachedAt" IS NULL
                    ORDER BY tl."id" ASC`
                : sql`SELECT NULL::text AS "environmentId", NULL::text AS "id", NULL::text AS "contentArtifactId", NULL::jsonb AS link_json WHERE FALSE`}
        ), page_link_grants AS MATERIALIZED (
            SELECT tl."environmentId", tl."id", tl."contentArtifactId"
            FROM "DeploymentTargetLink" tl
            JOIN granted_link_artifacts gla ON gla."artifactId" = tl."contentArtifactId"
            WHERE tl."environmentId" IN (SELECT "id" FROM page_envs)
                AND tl."environmentId" NOT IN (
                    SELECT pe."id" FROM page_envs pe WHERE pe."projectSourceId" IN (SELECT "id" FROM readable_sources)
                )
        ), needed_artifacts AS MATERIALIZED (
            SELECT DISTINCT "contentArtifactId" AS id FROM page_envs
            UNION
            SELECT DISTINCT "contentArtifactId" AS id FROM page_data_links
            UNION
            SELECT DISTINCT "contentArtifactId" AS id FROM page_link_grants
        ), needed_sources AS MATERIALIZED (
            SELECT DISTINCT "projectSourceId" AS id FROM page_envs
            ${input.projectSourceId ? sql`UNION SELECT ${input.projectSourceId}::text AS id` : sql``}
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${actorAccountId}`,
                sourceIds: sql`SELECT id FROM needed_sources`,
                env: authentication.env,
            })}) AS sources,
            COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'environment', ${environmentDatesSql('e')} || jsonb_build_object(
                        'principals', ${principalsSubquerySql(sql`e."id"`)},
                        'previewCompanionOfEnvironment', ${previewCompanionSubquerySql(sql`e."previewCompanionOfEnvironmentId"`)},
                        'deployments', COALESCE((
                            SELECT jsonb_agg(${deploymentDatesSql('d')})
                            FROM (
                                SELECT dep.* FROM "Deployment" dep
                                WHERE dep."environmentId" = e."id" AND dep."state" <> ${DEPLOYMENT_SKIPPED_STATE_V1}
                                ORDER BY dep."requestedAt" DESC, dep."id" DESC
                                LIMIT 1
                            ) d
                        ), '[]'::jsonb),
                        'domains', COALESCE((
                            SELECT jsonb_agg(${domainDatesSql('dom')} ORDER BY dom."id" ASC)
                            FROM "DeploymentDomain" dom
                            WHERE dom."environmentId" = e."id" AND dom."deletedAt" IS NULL
                        ), '[]'::jsonb),
                        'runtimeTargetLink', (
                            SELECT ${targetLinkWithMachinesSql('rtl')} || jsonb_build_object(
                                'activeDeployment', (
                                    SELECT ${deploymentDatesSql('ad')}
                                    FROM "Deployment" ad
                                    WHERE ad."id" = rtl."activeDeploymentId"
                                )
                            )
                            FROM "DeploymentTargetLink" rtl
                            WHERE rtl."id" = e."runtimeTargetLinkId"
                        )
                    ),
                    'dataTargetLinks', COALESCE((
                        SELECT jsonb_agg(pdl.link_json ORDER BY pdl."id" ASC)
                        FROM page_data_links pdl
                        WHERE pdl."environmentId" = e."id"
                    ), '[]'::jsonb),
                    'grantedLinks', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('id', plg."id", 'contentArtifactId', plg."contentArtifactId"))
                        FROM page_link_grants plg
                        WHERE plg."environmentId" = e."id"
                    ), '[]'::jsonb)
                ) ORDER BY e."id" DESC)
                FROM page_envs e
            ), '[]'::jsonb) AS candidates,
            COALESCE((
                SELECT jsonb_object_agg(na.id, art.capture)
                FROM needed_artifacts na
                LEFT JOIN LATERAL (${artifactPageReadCaptureSql({ actorAccountId, artifactId: sql`na.id` })}) art ON true
            ), '{}'::jsonb) AS artifacts
    `);
    const capture = rows[0]!;
    const sources = await resolveProjectSourceAccessFromCapture(tx, {
        actorAccountId,
        authentication,
        capture: capture.sources,
    });
    const actorStatus = (capture.sources.actor?.status ?? 'disabled') as AccountStatus;
    const candidates: MaterializedInventoryCandidate[] = capture.candidates.map(entry => ({
        environment: {
            ...materializeEnvironmentRow(entry.environment),
            principals: entry.environment.principals,
            previewCompanionOfEnvironment: entry.environment.previewCompanionOfEnvironment,
            deployments: entry.environment.deployments.map(materializeDeploymentRow),
            domains: entry.environment.domains.map(materializeDomainRow),
            runtimeTargetLink: entry.environment.runtimeTargetLink
                ? {
                    ...materializeTargetLinkRow(entry.environment.runtimeTargetLink),
                    activeDeployment: entry.environment.runtimeTargetLink.activeDeployment
                        ? materializeDeploymentRow(entry.environment.runtimeTargetLink.activeDeployment)
                        : null,
                }
                : null,
        },
        dataTargetLinks: entry.dataTargetLinks.map(materializeTargetLinkRow),
        grantedLinks: entry.grantedLinks,
    }));
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        actorStatus,
        candidates,
        artifacts: capture.artifacts,
    };
}

// ============================================================================
// 2. DEP-07: Single-statement PG17 Environment Access Read
// ============================================================================

type CapturedEnvironmentAccessRow = {
    serverIdentity: string | null;
    sources: ProjectSourceAccessCapture;
    environments: Array<{
        id: string;
        projectSourceId: string;
        deletedAt: number | null;
        deployerMode: string;
        principals: DeploymentEnvironmentPrincipalRow[];
    }>;
};

export async function capturePostgresDeploymentEnvironmentAccessInTx(
    tx: Tx,
    actorAccountId: string,
    environmentIds: readonly string[],
    authentication: DeploymentAuthentication,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedEnvironmentAccessRow[]>(sql`
        WITH envs AS MATERIALIZED (
            SELECT e."id", e."projectSourceId", e."deletedAt", e."deployerMode"
            FROM "DeploymentEnvironment" e
            WHERE e."id" = ANY(${[...environmentIds]}::text[])
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${actorAccountId}`,
                sourceIds: sql`SELECT DISTINCT "projectSourceId" FROM envs`,
                env: authentication.env,
            })}) AS sources,
            COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', e."id",
                    'projectSourceId', e."projectSourceId",
                    'deletedAt', EXTRACT(EPOCH FROM e."deletedAt") * 1000,
                    'deployerMode', e."deployerMode",
                    'principals', ${principalsSubquerySql(sql`e."id"`)}
                ))
                FROM envs e
            ), '[]'::jsonb) AS environments
    `);
    const capture = rows[0]!;
    const sources = await resolveProjectSourceAccessFromCapture(tx, {
        actorAccountId,
        authentication,
        capture: capture.sources,
    });
    const environments = new Map(capture.environments.map(row => [row.id, {
        ...row,
        deletedAt: toNullableDate(row.deletedAt),
    }]));
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        environments,
    };
}

// ============================================================================
// 3. DEP-08 / DEP-14 / DEP-17 / DEP-18: Single-statement PG17 Environment Load
// ============================================================================

type CapturedLoadedEnvironmentRow = {
    serverIdentity: string | null;
    sources: ProjectSourceAccessCapture;
    environment: (CapturedEnvironmentCore & {
        principals: DeploymentEnvironmentPrincipalRow[];
        previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
    }) | null;
};

export async function capturePostgresLoadedEnvironmentInTx(
    tx: Tx,
    actorAccountId: string,
    environmentId: string,
    authentication: DeploymentAuthentication,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedLoadedEnvironmentRow[]>(sql`
        WITH env AS MATERIALIZED (
            SELECT e.* FROM "DeploymentEnvironment" e WHERE e."id" = ${environmentId}
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${actorAccountId}`,
                sourceIds: sql`SELECT "projectSourceId" FROM env`,
                env: authentication.env,
            })}) AS sources,
            (
                SELECT ${environmentDatesSql('e')} || jsonb_build_object(
                    'principals', ${principalsSubquerySql(sql`e."id"`)},
                    'previewCompanionOfEnvironment', ${previewCompanionSubquerySql(sql`e."previewCompanionOfEnvironmentId"`)}
                )
                FROM env e
            ) AS environment
    `);
    const capture = rows[0]!;
    const sources = capture.environment
        ? await resolveProjectSourceAccessFromCapture(tx, {
            actorAccountId,
            authentication,
            capture: capture.sources,
        })
        : new Map<string, ProjectSourceAccessResult>();
    const row: HydratedEnvironmentRow | null = capture.environment
        ? {
            ...materializeEnvironmentRow(capture.environment),
            principals: capture.environment.principals,
            previewCompanionOfEnvironment: capture.environment.previewCompanionOfEnvironment,
        }
        : null;
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        actorStatus: (capture.sources.actor?.status ?? 'disabled') as AccountStatus,
        row,
    };
}

// ============================================================================
// 4. DEP-15 / DEP-16: Single-statement PG17 Receipt Read
// ============================================================================

type CapturedReceiptReadRow = {
    serverIdentity: string | null;
    sources: ProjectSourceAccessCapture;
    deployment: CapturedDeploymentCore | null;
    environment: (CapturedEnvironmentCore & {
        principals: DeploymentEnvironmentPrincipalRow[];
        previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
    }) | null;
    artifact: ArtifactPageReadCapture | null;
    ownerAccountAdminGrant: boolean;
};

export async function capturePostgresDeploymentReceiptReadInTx(
    tx: Tx,
    actorAccountId: string,
    deploymentId: string,
    authentication: DeploymentAuthentication,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedReceiptReadRow[]>(sql`
        WITH dep AS MATERIALIZED (
            SELECT d.* FROM "Deployment" d WHERE d."id" = ${deploymentId}
        ), env AS MATERIALIZED (
            SELECT e.* FROM "DeploymentEnvironment" e
            WHERE e."id" IN (SELECT "environmentId" FROM dep)
        ), src AS MATERIALIZED (
            SELECT s."id", s."owner" FROM "ProjectSource" s
            WHERE s."id" IN (SELECT "projectSourceId" FROM env)
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${actorAccountId}`,
                sourceIds: sql`SELECT "id" FROM src`,
                env: authentication.env,
            })}) AS sources,
            (SELECT ${deploymentDatesSql('d')} FROM dep d) AS deployment,
            (
                SELECT ${environmentDatesSql('e')} || jsonb_build_object(
                    'principals', ${principalsSubquerySql(sql`e."id"`)},
                    'previewCompanionOfEnvironment', ${previewCompanionSubquerySql(sql`e."previewCompanionOfEnvironmentId"`)}
                )
                FROM env e
            ) AS environment,
            (
                SELECT art.capture
                FROM dep d
                LEFT JOIN LATERAL (${artifactPageReadCaptureSql({ actorAccountId, artifactId: sql`d."contentArtifactId"` })}) art ON true
            ) AS artifact,
            EXISTS (
                SELECT 1 FROM dep d
                JOIN src s ON true
                JOIN "ArtifactGrant" g ON g."artifactId" = d."contentArtifactId"
                WHERE d."contentArtifactId" IS NOT NULL
                    AND g."principalKind" = 'account'
                    AND g."accessLevel" = 'admin'
                    AND s."owner" @> jsonb_build_object('kind', 'account', 'accountId', g."accountId")
            ) AS "ownerAccountAdminGrant"
    `);
    const capture = rows[0]!;
    const deployment = capture.deployment ? materializeDeploymentRow(capture.deployment) : null;
    const environment: HydratedEnvironmentRow | null = capture.environment
        ? {
            ...materializeEnvironmentRow(capture.environment),
            principals: capture.environment.principals,
            previewCompanionOfEnvironment: capture.environment.previewCompanionOfEnvironment,
        }
        : null;
    const sources = environment
        ? await resolveProjectSourceAccessFromCapture(tx, {
            actorAccountId,
            authentication,
            capture: capture.sources,
        })
        : new Map<string, ProjectSourceAccessResult>();
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        actorStatus: (capture.sources.actor?.status ?? 'disabled') as AccountStatus,
        deployment,
        environment,
        artifact: capture.artifact,
        ownerAccountAdminGrant: capture.ownerAccountAdminGrant,
    };
}

// ============================================================================
// 5. DEP-06: Batched Environments + Source Capture for Receipts Read-Batch
// ============================================================================

type CapturedBatchEnvsRow = {
    serverIdentity: string | null;
    sources: ProjectSourceAccessCapture;
    environments: Array<{ id: string; projectSourceId: string }>;
};

export async function capturePostgresBatchEnvironmentsInTx(
    tx: Tx,
    actorAccountId: string,
    environmentIds: readonly string[],
    authentication: DeploymentAuthentication,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedBatchEnvsRow[]>(sql`
        WITH envs AS MATERIALIZED (
            SELECT e."id", e."projectSourceId"
            FROM "DeploymentEnvironment" e
            WHERE e."id" = ANY(${[...environmentIds]}::text[])
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${actorAccountId}`,
                sourceIds: sql`SELECT DISTINCT "projectSourceId" FROM envs`,
                env: authentication.env,
            })}) AS sources,
            COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', e."id", 'projectSourceId', e."projectSourceId"))
                FROM envs e
            ), '[]'::jsonb) AS environments
    `);
    const capture = rows[0]!;
    const sources = capture.environments.length > 0
        ? await resolveProjectSourceAccessFromCapture(tx, {
            actorAccountId,
            authentication,
            capture: capture.sources,
        })
        : new Map<string, ProjectSourceAccessResult>();
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        environments: new Map(capture.environments.map(row => [row.id, row])),
    };
}

// ============================================================================
// 6. Write-TX Lock + Post-Lock Single-Statement Context Captures
// ============================================================================

/**
 * Acquires PostgreSQL `FOR UPDATE` row lock on `DeploymentEnvironment` and returns
 * the locked post-EPQ row in 1 statement (replaces separate lock + findUnique).
 */
export async function lockAndReadPostgresDeploymentEnvironmentInTx(
    tx: Tx,
    environmentId: string,
): Promise<DeploymentEnvironmentRow | null> {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<Array<{ environment: CapturedEnvironmentCore }>>(sql`
        SELECT ${environmentDatesSql('e')} AS environment
        FROM "DeploymentEnvironment" e
        WHERE e."id" = ${environmentId}
        FOR UPDATE
    `);
    return rows[0] ? materializeEnvironmentRow(rows[0].environment) : null;
}

// --- DEP-10: linkDeploymentTargetInTx post-lock capture ---

type CapturedTargetLinkWriteContextRow = {
    nowMs: number;
    serverIdentity: string | null;
    principals: DeploymentEnvironmentPrincipalRow[];
    previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
    sources: ProjectSourceAccessCapture;
    activeLinks: CapturedTargetLinkCore[];
    unlinkedPredecessor: { id: string; contentArtifactId: string } | null;
    repeatKey: { value: string; expiresAtMs: number } | null;
    busyDeploymentId: string | null;
    artifact: ArtifactPageReadCapture | null;
};

export async function capturePostgresTargetLinkWriteContextInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        environment: DeploymentEnvironmentRow;
        repeatKey: string;
        role: string;
        replacesLinkId?: string;
        contentArtifactId?: string;
        authentication: DeploymentAuthentication;
    }>,
) {
    const sql = prismaRuntime.sql;
    const checkUnlinked = input.role === 'runtime' && !input.replacesLinkId;
    const inProgress = [...deploymentInProgressStates()];
    const rows = await tx.$queryRaw<CapturedTargetLinkWriteContextRow[]>(sql`
        SELECT
            (EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::double precision AS "nowMs",
            ${serverIdentityColumnSql()} AS "serverIdentity",
            ${principalsSubquerySql(sql`${input.environment.id}`)} AS principals,
            ${input.environment.previewCompanionOfEnvironmentId
                ? previewCompanionSubquerySql(sql`${input.environment.previewCompanionOfEnvironmentId}`)
                : sql`NULL::jsonb`} AS "previewCompanionOfEnvironment",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${input.actorAccountId}`,
                sourceIds: sql`SELECT ${input.environment.projectSourceId}::text`,
                env: input.authentication.env,
            })}) AS sources,
            COALESCE((
                SELECT jsonb_agg(${targetLinkWithMachinesSql('tl')} ORDER BY tl."id" ASC)
                FROM "DeploymentTargetLink" tl
                WHERE tl."environmentId" = ${input.environment.id}
                    AND tl."deletedAt" IS NULL AND tl."detachedAt" IS NULL
            ), '[]'::jsonb) AS "activeLinks",
            ${checkUnlinked
                ? sql`(
                    SELECT jsonb_build_object('id', tl."id", 'contentArtifactId', tl."contentArtifactId")
                    FROM "DeploymentTargetLink" tl
                    WHERE tl."environmentId" = ${input.environment.id}
                        AND tl."role" = 'runtime'
                        AND (tl."deletedAt" IS NOT NULL OR tl."detachedAt" IS NOT NULL)
                        AND NOT EXISTS (
                            SELECT 1 FROM "DeploymentTargetLink" succ
                            WHERE succ."predecessorTargetLinkId" = tl."id" AND succ."role" = 'runtime'
                        )
                    ORDER BY tl."createdAt" DESC, tl."id" DESC
                    LIMIT 1
                )`
                : sql`NULL::jsonb`} AS "unlinkedPredecessor",
            (
                SELECT jsonb_build_object('value', rk."value", 'expiresAtMs', EXTRACT(EPOCH FROM rk."expiresAt") * 1000)
                FROM "RepeatKey" rk
                WHERE rk."key" = ${input.repeatKey}
            ) AS "repeatKey",
            ${input.replacesLinkId
                ? sql`(
                    SELECT d."id" FROM "Deployment" d
                    WHERE d."environmentId" = ${input.environment.id}
                        AND d."state" = ANY(${inProgress}::text[])
                    LIMIT 1
                )`
                : sql`NULL::text`} AS "busyDeploymentId",
            ${input.contentArtifactId
                ? sql`(${artifactPageReadCaptureSql({ actorAccountId: input.actorAccountId, artifactId: sql`${input.contentArtifactId}` })})`
                : sql`NULL::jsonb`} AS artifact
    `);
    const capture = rows[0]!;
    const sources = await resolveProjectSourceAccessFromCapture(tx, {
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
        capture: capture.sources,
    });
    const nowMs = Number(capture.nowMs);
    const now = toDate(nowMs);
    const repeatValue = capture.repeatKey && Number(capture.repeatKey.expiresAtMs) > nowMs ? capture.repeatKey.value : null;
    return {
        now,
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        actorStatus: (capture.sources.actor?.status ?? 'disabled') as AccountStatus,
        environment: {
            ...input.environment,
            principals: capture.principals,
            previewCompanionOfEnvironment: capture.previewCompanionOfEnvironment,
        } satisfies HydratedEnvironmentRow,
        activeLinks: capture.activeLinks.map(materializeTargetLinkRow),
        unlinkedPredecessor: capture.unlinkedPredecessor,
        repeatValue,
        busyDeploymentId: capture.busyDeploymentId,
        artifact: capture.artifact,
    };
}

// --- DEP-11: createDeploymentInTx post-lock capture ---

type CapturedMachineRow = {
    id: string;
    installationId: string | null;
    installationPublicKey: string | null;
    revokedAt: number | null;
    replacedByMachineId: string | null;
};

type CapturedDeploymentCreateContextRow = {
    serverIdentity: string | null;
    principals: DeploymentEnvironmentPrincipalRow[];
    previewCompanionOfEnvironment: { previewTemplateEnvironmentId: string | null } | null;
    sources: ProjectSourceAccessCapture;
    repeated: CapturedDeploymentCore | null;
    reviewedDuplicate: boolean;
    link: CapturedTargetLinkCore | null;
    busyDeploymentId: string | null;
    rollbackSource: CapturedDeploymentCore | null;
    lineageRows: Array<{ id: string; environmentId: string; predecessorTargetLinkId: string | null }>;
    machines: CapturedMachineRow[];
    receiptArtifact: ArtifactPageReadCapture | null;
    receiptOwnerAccountAdminGrant: boolean;
    envArtifact: ArtifactPageReadCapture | null;
};

export async function capturePostgresDeploymentCreateContextInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        environment: DeploymentEnvironmentRow;
        requestKey: string;
        targetLinkId: string;
        reviewedArtifactId?: string;
        rollbackOfDeploymentId: string | null;
        receiptArtifactId?: string;
        includeEnvArtifact: boolean;
        authentication: DeploymentAuthentication;
    }>,
) {
    const sql = prismaRuntime.sql;
    const inProgress = [...deploymentInProgressStates()];
    const envMachineIds = [
        ...(input.environment.controllerMachineId ? [input.environment.controllerMachineId] : []),
        ...(input.environment.buildMachineId ? [input.environment.buildMachineId] : []),
    ];
    const rows = await tx.$queryRaw<CapturedDeploymentCreateContextRow[]>(sql`
        WITH link_row AS MATERIALIZED (
            SELECT tl.* FROM "DeploymentTargetLink" tl
            WHERE tl."id" = ${input.targetLinkId} AND tl."environmentId" = ${input.environment.id}
        ), link_machines AS MATERIALIZED (
            SELECT m.* FROM "DeploymentTargetLinkMachine" m
            WHERE m."targetLinkId" IN (SELECT "id" FROM link_row)
            ORDER BY m."position" ASC
        ), needed_machine_ids AS MATERIALIZED (
            SELECT unnest(${envMachineIds}::text[]) AS id
            UNION
            SELECT "machineId" AS id FROM link_row WHERE "machineId" IS NOT NULL
            UNION
            SELECT "machineId" AS id FROM link_machines
        ), src AS MATERIALIZED (
            SELECT s."id", s."owner" FROM "ProjectSource" s
            WHERE s."id" = ${input.environment.projectSourceId}
        )
        SELECT
            ${serverIdentityColumnSql()} AS "serverIdentity",
            ${principalsSubquerySql(sql`${input.environment.id}`)} AS principals,
            ${input.environment.previewCompanionOfEnvironmentId
                ? previewCompanionSubquerySql(sql`${input.environment.previewCompanionOfEnvironmentId}`)
                : sql`NULL::jsonb`} AS "previewCompanionOfEnvironment",
            (${projectSourceAccessCaptureSql({
                actorAccountId: sql`${input.actorAccountId}`,
                sourceIds: sql`SELECT "id" FROM src`,
                env: input.authentication.env,
            })}) AS sources,
            (
                SELECT ${deploymentDatesSql('d')}
                FROM "Deployment" d
                WHERE d."environmentId" = ${input.environment.id} AND d."requestKey" = ${input.requestKey}
            ) AS repeated,
            ${input.reviewedArtifactId
                ? sql`EXISTS (SELECT 1 FROM "Deployment" d WHERE d."contentArtifactId" = ${input.reviewedArtifactId})`
                : sql`FALSE`} AS "reviewedDuplicate",
            (
                SELECT ${targetLinkDatesSql('tl')} || jsonb_build_object(
                    'machines', COALESCE((SELECT jsonb_agg(to_jsonb(lm) ORDER BY lm."position" ASC) FROM link_machines lm), '[]'::jsonb)
                )
                FROM link_row tl
            ) AS link,
            (
                SELECT d."id" FROM "Deployment" d
                WHERE d."environmentId" = ${input.environment.id} AND d."state" = ANY(${inProgress}::text[])
                LIMIT 1
            ) AS "busyDeploymentId",
            ${input.rollbackOfDeploymentId
                ? sql`(
                    SELECT ${deploymentDatesSql('rs')}
                    FROM "Deployment" rs
                    WHERE rs."id" = ${input.rollbackOfDeploymentId} AND rs."environmentId" = ${input.environment.id}
                )`
                : sql`NULL::jsonb`} AS "rollbackSource",
            ${input.rollbackOfDeploymentId
                ? sql`COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'id', tl."id",
                        'environmentId', tl."environmentId",
                        'predecessorTargetLinkId', tl."predecessorTargetLinkId"
                    ))
                    FROM "DeploymentTargetLink" tl
                    WHERE tl."environmentId" = ${input.environment.id}
                ), '[]'::jsonb)`
                : sql`'[]'::jsonb`} AS "lineageRows",
            COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', m."id",
                    'installationId', m."installationId",
                    'installationPublicKey', replace(encode(m."installationPublicKey", 'base64'), chr(10), ''),
                    'revokedAt', EXTRACT(EPOCH FROM m."revokedAt") * 1000,
                    'replacedByMachineId', m."replacedByMachineId"
                ))
                FROM "Machine" m
                WHERE m."id" IN (SELECT id FROM needed_machine_ids)
            ), '[]'::jsonb) AS machines,
            ${input.receiptArtifactId
                ? sql`(${artifactPageReadCaptureSql({ actorAccountId: input.actorAccountId, artifactId: sql`${input.receiptArtifactId}` })})`
                : sql`NULL::jsonb`} AS "receiptArtifact",
            ${input.receiptArtifactId
                ? sql`EXISTS (
                    SELECT 1 FROM src s
                    JOIN "ArtifactGrant" g ON g."artifactId" = ${input.receiptArtifactId}
                    WHERE g."principalKind" = 'account'
                        AND g."accessLevel" = 'admin'
                        AND s."owner" @> jsonb_build_object('kind', 'account', 'accountId', g."accountId")
                )`
                : sql`FALSE`} AS "receiptOwnerAccountAdminGrant",
            ${input.includeEnvArtifact
                ? sql`(${artifactPageReadCaptureSql({ actorAccountId: input.actorAccountId, artifactId: sql`${input.environment.contentArtifactId}` })})`
                : sql`NULL::jsonb`} AS "envArtifact"
    `);
    const capture = rows[0]!;
    const sources = await resolveProjectSourceAccessFromCapture(tx, {
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
        capture: capture.sources,
    });
    const preloadedMachines = new Map<string, AdmittedDeploymentMachineRow>(capture.machines.map(machine => [
        machine.id,
        {
            installationId: machine.installationId,
            installationPublicKey: machine.installationPublicKey === null ? null : toBytes(machine.installationPublicKey),
            revokedAt: toNullableDate(machine.revokedAt),
            replacedByMachineId: machine.replacedByMachineId,
        },
    ]));
    return {
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        sources,
        actorStatus: (capture.sources.actor?.status ?? 'disabled') as AccountStatus,
        environment: {
            ...input.environment,
            principals: capture.principals,
            previewCompanionOfEnvironment: capture.previewCompanionOfEnvironment,
        } satisfies HydratedEnvironmentRow,
        repeated: capture.repeated ? materializeDeploymentRow(capture.repeated) : null,
        reviewedDuplicate: capture.reviewedDuplicate,
        link: capture.link ? materializeTargetLinkRow(capture.link) : null,
        busyDeploymentId: capture.busyDeploymentId,
        rollbackSource: capture.rollbackSource ? materializeDeploymentRow(capture.rollbackSource) : null,
        lineageRows: capture.lineageRows,
        preloadedMachines,
        receiptArtifact: capture.receiptArtifact,
        receiptOwnerAccountAdminGrant: capture.receiptOwnerAccountAdminGrant,
        envArtifact: capture.envArtifact,
    };
}

// --- DEP-12 / DEP-13: transitionDeploymentInTx post-lock capture ---

type CapturedTransitionContextRow = {
    nowMs: number;
    serverIdentity: string | null;
    deployment: CapturedDeploymentCore | null;
    targetLink: CapturedTargetLinkCore | null;
    environment: CapturedEnvironmentCore | null;
    projectSource: CapturedProjectSourceCore | null;
    machine: {
        installationId: string | null;
        installationPublicKey: string | null;
        revokedAt: number | null;
        replacedByMachineId: string | null;
    } | null;
    ownerAccountActive: boolean;
};

export async function capturePostgresDeploymentTransitionContextInTx(
    tx: Tx,
    input: Readonly<{
        deploymentId: string;
        environmentId: string;
        machineId: string;
    }>,
) {
    const sql = prismaRuntime.sql;
    const rows = await tx.$queryRaw<CapturedTransitionContextRow[]>(sql`
        WITH dep AS MATERIALIZED (
            SELECT d.* FROM "Deployment" d
            WHERE d."id" = ${input.deploymentId} AND d."environmentId" = ${input.environmentId}
        ), env AS MATERIALIZED (
            SELECT e.* FROM "DeploymentEnvironment" e
            WHERE e."id" IN (SELECT "environmentId" FROM dep)
        ), src AS MATERIALIZED (
            SELECT s.* FROM "ProjectSource" s
            WHERE s."id" IN (SELECT "projectSourceId" FROM env)
        )
        SELECT
            (EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::double precision AS "nowMs",
            ${serverIdentityColumnSql()} AS "serverIdentity",
            (SELECT ${deploymentDatesSql('d')} FROM dep d) AS deployment,
            (
                SELECT ${targetLinkWithMachinesSql('tl')}
                FROM "DeploymentTargetLink" tl
                WHERE tl."id" IN (SELECT "targetLinkId" FROM dep)
            ) AS "targetLink",
            (SELECT ${environmentDatesSql('e')} FROM env e) AS environment,
            (SELECT ${projectSourceDatesSql('s')} FROM src s) AS "projectSource",
            (
                SELECT jsonb_build_object(
                    'installationId', m."installationId",
                    'installationPublicKey', replace(encode(m."installationPublicKey", 'base64'), chr(10), ''),
                    'revokedAt', EXTRACT(EPOCH FROM m."revokedAt") * 1000,
                    'replacedByMachineId', m."replacedByMachineId"
                )
                FROM "Machine" m
                WHERE m."id" = ${input.machineId}
            ) AS machine,
            EXISTS (
                SELECT 1 FROM src s
                JOIN "Account" a ON a."id" = COALESCE(s."owner"->>'accountId', s."createdByAccountId")
                WHERE a."status" = 'active'
            ) AS "ownerAccountActive"
    `);
    const capture = rows[0]!;
    if (!capture.deployment || !capture.targetLink || !capture.environment || !capture.projectSource) {
        return {
            now: toDate(capture.nowMs),
            serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
            row: null,
            machine: null,
            ownerAccountActive: false,
        };
    }
    const row = {
        ...materializeDeploymentRow(capture.deployment),
        targetLink: materializeTargetLinkRow(capture.targetLink),
        environment: {
            ...materializeEnvironmentRow(capture.environment),
            projectSource: materializeProjectSourceRow(capture.projectSource),
        },
    };
    const machine = capture.machine
        ? {
            installationId: capture.machine.installationId,
            installationPublicKey: capture.machine.installationPublicKey === null ? null : toBytes(capture.machine.installationPublicKey),
            revokedAt: toNullableDate(capture.machine.revokedAt),
            replacedByMachineId: capture.machine.replacedByMachineId,
        }
        : null;
    return {
        now: toDate(capture.nowMs),
        serverIdentity: resolveCapturedServerIdentityId(capture.serverIdentity),
        row,
        machine,
        ownerAccountActive: capture.ownerAccountActive,
    };
}
