import { readEffectiveMachineDriveReachInTx, readMachineDriveRefusalInTx, type MachineDriveCaller, type VerifiedMachineDriveReach } from '@/app/machines/machineDriveReach';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { requiresPaidTeamSeat } from "@/app/teams/memberships/teamGrowth";
import type { TeamRole } from "@/storage/enums.generated";
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { resolveResourceGrantMatchedContributionsFromFacts, projectResourceGrantRows, type ResourceGrantPrincipalFacts } from '@/app/teams/resourceGrantAccess';
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { Prisma } from "@prisma/client";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { readRuntimeHomeBaseEnv } from "@/app/home/settings/startupHomeEnv";
import { isSessionTranscriptShareable, SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { buildSessionReadableAccountWhereInTx } from "./sessionAccessWhere";
import type { SessionCollectiveAccessSnapshot } from "./sessionAccessWhere";
import { verifyCurrentMaterializedRunnerPrincipalInTx } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import { mayInjectSessionContextInTx } from './sessionContextInjection';
import {
    backgroundDeliveryAuthentication,
    qualifySessionTeamAuthenticationsInTx,
    resolveQualifiedSessionTeamIdsByAccountInTx,
    type SessionAccessAuthentication,
} from "./sessionAccessAuthentication";

import { SESSION_CAPABILITY_RULES, SESSION_ACCESS_LEVEL_ORDER, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { TEAM_PRINCIPAL_ROLES_V1, isTeamPrincipalRoleV1 } from '@happier-dev/protocol/teams';
import type { EffectiveSessionAccessLevelV1, SessionCapabilityV1, SessionAccessSourceV1, SessionEffectiveAccessV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { evaluateApiTokenGrantV1, resolveApiTokenSessionCapabilityCeilingV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
export { SESSION_CAPABILITY_RULES, SESSION_ACCESS_LEVEL_ORDER };
export type SessionAccessLevel = EffectiveSessionAccessLevelV1;
export type SessionCapability = SessionCapabilityV1;
export type SessionAccessSource = SessionAccessSourceV1;
export const SESSION_GROUP_TEAM_SELECT = { authenticationPolicy: true, paidSeats: true, planEndsAt: true } as const;

/** A paid Team guest retains the capabilities of a view grant. */
export function sessionGroupCapabilityRequiresSeat(capability: SessionCapability): boolean {
    return SESSION_CAPABILITY_RULES[capability].level !== "view";
}

export interface EffectiveSessionAccess {
    readonly accountId: string;
    readonly sessionId: string;
    readonly level: SessionAccessLevel;
    readonly sources: readonly SessionAccessSource[];
    readonly audienceContext: SessionEffectiveAccessV1['audienceContext'];
    readonly primaryTeamId?: string | null;
    /** All applicable relationships for private Follow preferences, not grant authority. */
    readonly relationshipKinds: readonly ("direct" | "team" | "group")[];
    readonly capabilities: Readonly<Record<SessionCapability, boolean>>;
}
/** The transport projection excludes server-only Account and Session identity. */
export function projectSessionEffectiveAccessV1(access: EffectiveSessionAccess): SessionEffectiveAccessV1 {
    return { v: 1, level: access.level, sources: [...access.sources], capabilities: { ...access.capabilities },
        audienceContext: access.audienceContext,
        ...(access.primaryTeamId !== undefined ? { primaryTeamId: access.primaryTeamId } : {}),
    };
}
export type SessionAccessReader = Pick<Tx, "session">;
/** A projection reader also answers the same-transaction Team membership existence read. */
export type SessionAccessProjectionReader = Pick<Tx, "session" | "teamMembership">;
// Session-major projections stay below the existing conservative SQLite bind boundary.
export const SESSION_ACCESS_SESSION_BATCH_SIZE = 200;
/**
 * Team and Group access, responsibility and atomic initial access are Session
 * sharing: they are served wherever `sharing.session` is enabled, with no
 * separate server-only collaboration switch. Direct Account shares stay
 * effective either way, so 0.2-created shares remain readable.
 */
export function isSessionCollaborationEnabled(): boolean {
    const frozenBase = readRuntimeHomeBaseEnv();
    return isServerFeatureEnabledForRequest("sharing.session", frozenBase ?? process.env);
}

/** Lane 01 owns minting the cutoff; this owner alone interprets it. */
export function isGrantAfterMembershipHorizon(effectiveAt: Date, startsAt: Date | null): boolean {
    return startsAt === null || effectiveAt.getTime() > startsAt.getTime();
}

export function buildCurrentSessionAccessMembershipWhere(includeGuests: boolean): Prisma.TeamMembershipWhereInput {
    return {
        status: "active", account: { status: "active" },
        ...(includeGuests ? {} : { role: { in: [...TEAM_PRINCIPAL_ROLES_V1] } }),
    };
}

export function buildSessionAccessMembershipWhere(accountIds: readonly string[], includeGuests: boolean): Prisma.TeamMembershipWhereInput {
    return {
        ...buildCurrentSessionAccessMembershipWhere(includeGuests),
        accountId: { in: [...accountIds] },
    };
}

export interface SessionAccessProjectionContext {
    readonly mode?: "effective_access_v1" | "legacy_owner_or_direct";
    /** Membership facts captured by the access owner in this same read snapshot. */
    readonly collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot;
    /** No requested Account holds a Team membership in this same read (`readSessionAccessProjectionContextInTx`). */
    readonly withoutTeamMemberships?: boolean;
}

/**
 * Request-shape context for one projection read in the caller's transaction. An
 * Account without any Team membership row can match no Team or Group grant, so one
 * indexed existence read lets its projection leave their relation filters out: the
 * engine compiles each of them against the wide Team, Membership and Account types,
 * which costs more CPU than the read itself (P03-SERVER-CPU-2).
 */
export async function readSessionAccessProjectionContextInTx(
    reader: Pick<Tx, "teamMembership">,
    accountIds: readonly string[],
): Promise<SessionAccessProjectionContext> {
    if (accountIds.length === 0 || !isSessionCollaborationEnabled()) return {};
    const uniqueAccountIds = [...new Set(accountIds)];
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const membership = await reader.teamMembership.findFirst({
            where: { accountId: { in: [...chunk] } },
            select: { id: true },
        });
        if (membership) return {};
    }
    return { withoutTeamMemberships: true };
}

export function buildSessionAccessProjectionSelectForAccounts(accountIds: readonly string[], context: SessionAccessProjectionContext = {}) {
    const snapshot = context.collectiveAccessSnapshot;
    if (snapshot && (accountIds.length !== 1 || snapshot.accountId !== accountIds[0])) {
        throw new Error("Session access projection snapshot belongs to another Account");
    }
    const membershipIdentity = snapshot ? { id: { in: snapshot.memberships.map(membership => membership.id) } } : {};
    const teamMembership = { ...buildSessionAccessMembershipWhere(accountIds, false), ...membershipIdentity };
    const groupMembership = { teamMembership: { ...buildSessionAccessMembershipWhere(accountIds, true), ...membershipIdentity } };
    const collectiveEnabled = context.mode !== "legacy_owner_or_direct" && !context.withoutTeamMemberships && isSessionCollaborationEnabled();
    const teamIds = !collectiveEnabled ? [] : snapshot
        ? [...new Set(snapshot.memberships.filter(membership => isTeamPrincipalRoleV1(membership.role)).map(membership => membership.teamId))]
        : undefined;
    const groupIds = !collectiveEnabled ? [] : snapshot
        ? [...new Set(snapshot.memberships.flatMap(membership => membership.groupMemberships.map(group => group.teamGroupId)))]
        : undefined;
    return {
        id: true,
        primaryTeamId: true,
        ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
        account: { select: { status: true } },
        grants: {
            // A known-empty principal set matches no grant: its branch, and the relation
            // filters the engine would compile for it, stay out of the request.
            where: { OR: [
                { principalKind: 'account', accountId: { in: [...accountIds] }, account: { status: 'active' } },
                ...(teamIds?.length === 0 ? [] : [{ principalKind: 'team', ...(teamIds ? { teamId: { in: teamIds } } : {}), team: { archivedAt: null,
                    ...(snapshot || !collectiveEnabled ? {} : { memberships: { some: teamMembership } }) } }]),
                ...(groupIds?.length === 0 ? [] : [{ principalKind: 'group', ...(groupIds ? { teamGroupId: { in: groupIds } } : {}),
                    teamGroup: { archivedAt: null, team: { archivedAt: null },
                        ...(snapshot || !collectiveEnabled ? {} : { memberships: { some: groupMembership } }) } }]),
            ] },
            select: {
                id: true, principalKind: true, accountId: true, teamId: true, teamGroupId: true,
                effectiveAt: true, accessLevel: true, canApprovePermissions: true, requiredByTeamPolicy: true,
                account: { select: { status: true } },
                team: { select: { authenticationPolicy: true, memberships: { where: teamMembership,
                    select: { accountId: true, role: true, sessionAccessStartsAt: true } } } },
                teamGroup: { select: { teamId: true, team: { select: SESSION_GROUP_TEAM_SELECT }, memberships: {
                    where: groupMembership, select: { sessionAccessStartsAt: true, teamMembership: { select: { accountId: true, role: true } } },
                } } },
            },
        },
    } as const satisfies Prisma.SessionSelect;
}

export function buildSessionAccessProjectionSelect(accountId: string, context: SessionAccessProjectionContext = {}) {
    return buildSessionAccessProjectionSelectForAccounts([accountId], context);
}
export type SessionAccessProjectionRow = Prisma.SessionGetPayload<{ select: ReturnType<typeof buildSessionAccessProjectionSelect> }>;

type SessionAccessPlacement = Readonly<{ archivedAt: Date | null; runtimeMachineTarget: unknown }>;
type SessionAccessAdmissionRow = SessionAccessProjectionRow & Partial<SessionAccessPlacement>;
type SessionAccessRouting = 'owner' | 'placement';
export type AdmittedSessionRoutingFacts = Readonly<{ id: string; accountId: string; placement?: SessionAccessPlacement }>;

/** The access projection a Session delivery decides from, with the layout its payload projects to. */
export function buildSessionDeliveryAccessSelect(accountIds: readonly string[], context: SessionAccessProjectionContext = {}) {
    return { ...buildSessionAccessProjectionSelectForAccounts(accountIds, context), metadataLayoutVersion: true } as const;
}
export type SessionDeliveryAccessRow = SessionAccessProjectionRow & Readonly<{ metadataLayoutVersion: number }>;
export type SessionAccessTranscriptProjectionRow = SessionAccessProjectionRow & Readonly<{
    latestTurnId: string | null;
    updatedAt: Date;
}>;

type PostgresSessionAccessGrantJson = Readonly<{
    id: string;
    principalKind: string;
    accountId: string | null;
    teamId: string | null;
    teamGroupId: string | null;
    effectiveAt: string | null;
    accessLevel: SessionAccessProjectionRow['grants'][number]['accessLevel'];
    canApprovePermissions: boolean;
    requiredByTeamPolicy: boolean;
    account: Readonly<{ status: SessionAccessProjectionRow['account']['status'] }> | null;
    team: Readonly<{
        authenticationPolicy: Prisma.JsonValue | null;
        memberships: readonly Readonly<{
            accountId: string;
            role: NonNullable<SessionAccessProjectionRow['grants'][number]['team']>['memberships'][number]['role'];
            sessionAccessStartsAt: string | null;
        }>[];
    }> | null;
    teamGroup: Readonly<{
        teamId: string;
        team: Readonly<{ authenticationPolicy: Prisma.JsonValue | null; paidSeats: number; planEndsAt: string | null }>;
        memberships: readonly Readonly<{
            sessionAccessStartsAt: string | null;
            teamMembership: Readonly<{ accountId: string; role: TeamRole }>;
        }>[];
    }> | null;
}>;

export type PostgresSessionAccessRawRow = Readonly<{
    id: string;
    primaryTeamId: string | null;
    accountId: string;
    seq: number;
    currentStorageState: string;
    acceptedThroughServerSeq: number | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | null;
    metadataLayoutVersion: number;
    latestTurnId: string | null;
    updatedAt: Date | string;
    accountStatus: SessionAccessProjectionRow['account']['status'];
    archivedAt?: Date | string | null;
    runtimeMachineTarget?: unknown;
    grants: readonly PostgresSessionAccessGrantJson[] | string | null;
}>;

export type PostgresSessionPageAccessRawRow = PostgresSessionAccessRawRow & Readonly<{
    needsTeamAuthQualification: boolean;
}>;

function buildPostgresSessionAccessProjectionSql(includePlacement: boolean, includePageQualification = false): string {
    return `SELECT
    s."id",
    s."primaryTeamId",
    s."accountId",${includePlacement ? '\n    s."archivedAt", s."runtimeMachineTarget",' : ''}
    s."seq",
    s."currentStorageState",
    s."acceptedThroughServerSeq",
    s."materializationPublicationId",
    s."materializedThroughSourceAt",
    s."publishedThroughServerSeq",
    s."metadataLayoutVersion",
    s."latestTurnId",
    s."updatedAt",
    CAST(owner_acc."status" AS TEXT) AS "accountStatus",
    grant_agg."grants" AS "grants"${includePageQualification ? `,
    s."accountId" <> ($2::text[])[1] AND grant_agg."hasCollectiveGrant" AS "needsTeamAuthQualification"` : ''}
FROM "Session" s
INNER JOIN "Account" owner_acc ON owner_acc."id" = s."accountId"
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(grant_row), '[]'::jsonb) AS "grants"${includePageQualification ? `,
        COALESCE(bool_or(grant_row->>'principalKind' IN ('team', 'group')), FALSE) AS "hasCollectiveGrant"` : ''}
    FROM (
        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', jsonb_build_object('status', CAST(ga."status" AS TEXT)),
                'team', NULL,
                'teamGroup', NULL
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "Account" ga ON ga."id" = g."sharedWithUserId" AND ga."status" = 'active'
        WHERE g."sessionId" = s."id"
          AND g."principalKind" = 'account'
          AND g."sharedWithUserId" = ANY($2::text[])

        UNION ALL

        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', NULL,
                'team', jsonb_build_object(
                    'authenticationPolicy', t."authenticationPolicy",
                    'memberships', tm_agg."memberships"
                ),
                'teamGroup', NULL
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "Team" t ON t."id" = g."teamId" AND t."archivedAt" IS NULL
        INNER JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                'accountId', tm."accountId",
                'role', CAST(tm."role" AS TEXT),
                'sessionAccessStartsAt', to_char(tm."sessionAccessStartsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )) AS "memberships"
            FROM "TeamMembership" tm
            INNER JOIN "Account" tma ON tma."id" = tm."accountId" AND tma."status" = 'active'
            WHERE tm."teamId" = t."id"
              AND tm."status" = 'active'
              AND CAST(tm."role" AS TEXT) = ANY($4::text[])
              AND tm."accountId" = ANY($2::text[])
        ) tm_agg ON tm_agg."memberships" IS NOT NULL
        WHERE $3::boolean
          AND g."sessionId" = s."id"
          AND g."principalKind" = 'team'

        UNION ALL

        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', NULL,
                'team', NULL,
                'teamGroup', jsonb_build_object(
                    'teamId', tg."teamId",
                    'team', jsonb_build_object(
                        'authenticationPolicy', t."authenticationPolicy",
                        'paidSeats', t."paidSeats",
                        'planEndsAt', to_char(t."planEndsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ),
                    'memberships', tgm_agg."memberships"
                )
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "TeamGroup" tg ON tg."id" = g."teamGroupId" AND tg."archivedAt" IS NULL
        INNER JOIN "Team" t ON t."id" = tg."teamId" AND t."archivedAt" IS NULL
        INNER JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                'sessionAccessStartsAt', to_char(tgm."sessionAccessStartsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'teamMembership', jsonb_build_object('accountId', tm."accountId", 'role', CAST(tm."role" AS TEXT))
            )) AS "memberships"
            FROM "TeamGroupMembership" tgm
            INNER JOIN "TeamMembership" tm ON tm."id" = tgm."teamMembershipId" AND tm."teamId" = tgm."teamId"
            INNER JOIN "Account" tma ON tma."id" = tm."accountId" AND tma."status" = 'active'
            WHERE tgm."teamGroupId" = tg."id"
              AND tgm."teamId" = tg."teamId"
              AND tm."status" = 'active'
              AND tm."accountId" = ANY($2::text[])
        ) tgm_agg ON tgm_agg."memberships" IS NOT NULL
        WHERE $3::boolean
          AND g."sessionId" = s."id"
          AND g."principalKind" = 'group'
    ) grant_rows
) grant_agg ON TRUE
WHERE s."id" = ANY($1::text[])`;
}

export const POSTGRES_SESSION_ACCESS_PROJECTION_SQL = buildPostgresSessionAccessProjectionSql(false);
// Page callers supply one requester and qualify collective grants through the portable reader.
export const POSTGRES_SESSION_PAGE_ACCESS_PROJECTION_SQL = buildPostgresSessionAccessProjectionSql(false, true);
const POSTGRES_SESSION_ACCESS_WITH_PLACEMENT_SQL = buildPostgresSessionAccessProjectionSql(true);


function getPostgresSessionAccessRawReader(reader: unknown): Pick<Tx, "$queryRawUnsafe"> | null {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && typeof reader === "object"
        && reader !== null
        && typeof (reader as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function"
        ? reader as Pick<Tx, "$queryRawUnsafe">
        : null;
}

function parseNullableDate(value: string | Date | null): Date | null {
    if (value === null) return null;
    return value instanceof Date ? value : new Date(value);
}

const EMPTY_SESSION_GRANTS = Object.freeze([]) as unknown as SessionAccessProjectionRow["grants"];
const EMPTY_APPLICABLE_GRANTS: readonly ApplicableSessionGrant[] = Object.freeze([]);

function parseRawGrants(raw: PostgresSessionAccessRawRow["grants"]): SessionAccessProjectionRow["grants"] {
    if (raw === null) return EMPTY_SESSION_GRANTS;
    const parsed: readonly PostgresSessionAccessGrantJson[] = typeof raw === "string"
        ? (JSON.parse(raw) as PostgresSessionAccessGrantJson[])
        : raw;
    if (parsed.length === 0) return EMPTY_SESSION_GRANTS;
    return parsed.map(grant => ({
        id: grant.id,
        principalKind: grant.principalKind,
        accountId: grant.accountId,
        teamId: grant.teamId,
        teamGroupId: grant.teamGroupId,
        effectiveAt: parseNullableDate(grant.effectiveAt),
        accessLevel: grant.accessLevel,
        canApprovePermissions: grant.canApprovePermissions,
        requiredByTeamPolicy: grant.requiredByTeamPolicy,
        account: grant.account ? { status: grant.account.status } : null,
        team: grant.team ? {
            authenticationPolicy: grant.team.authenticationPolicy,
            memberships: grant.team.memberships.map(member => ({
                accountId: member.accountId,
                role: member.role,
                sessionAccessStartsAt: parseNullableDate(member.sessionAccessStartsAt),
            })),
        } : null,
        teamGroup: grant.teamGroup ? {
            teamId: grant.teamGroup.teamId,
            team: { ...grant.teamGroup.team, planEndsAt: parseNullableDate(grant.teamGroup.team.planEndsAt) },
            memberships: grant.teamGroup.memberships.map(member => ({
                sessionAccessStartsAt: parseNullableDate(member.sessionAccessStartsAt),
                teamMembership: { ...member.teamMembership },
            })),
        } : null,
    }));
}

export function parsePostgresSessionAccessRawRow(
    row: PostgresSessionAccessRawRow,
): SessionDeliveryAccessRow & SessionAccessTranscriptProjectionRow & Partial<SessionAccessPlacement> {
    return {
        id: row.id,
        primaryTeamId: row.primaryTeamId,
        accountId: row.accountId,
        seq: Number(row.seq),
        currentStorageState: row.currentStorageState,
        acceptedThroughServerSeq: row.acceptedThroughServerSeq === null ? null : Number(row.acceptedThroughServerSeq),
        materializationPublicationId: row.materializationPublicationId,
        materializedThroughSourceAt: row.materializedThroughSourceAt === null
            ? null
            : typeof row.materializedThroughSourceAt === "bigint"
                ? row.materializedThroughSourceAt
                : BigInt(row.materializedThroughSourceAt),
        publishedThroughServerSeq: row.publishedThroughServerSeq === null ? null : Number(row.publishedThroughServerSeq),
        metadataLayoutVersion: Number(row.metadataLayoutVersion),
        latestTurnId: row.latestTurnId,
        updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
        account: { status: row.accountStatus },
        grants: parseRawGrants(row.grants),
        ...(row.archivedAt !== undefined ? {
            archivedAt: parseNullableDate(row.archivedAt), runtimeMachineTarget: row.runtimeMachineTarget,
        } : {}),
    };
}

async function readSessionAccessProjectionRowsPostgresInTx(
    reader: Pick<Tx, "$queryRawUnsafe">,
    sessionIds: readonly string[],
    accountIds: readonly string[],
    includePlacement = false,
): Promise<(SessionDeliveryAccessRow & SessionAccessTranscriptProjectionRow & Partial<SessionAccessPlacement>)[]> {
    if (sessionIds.length === 0 || accountIds.length === 0) return [];
    const rows = await reader.$queryRawUnsafe<PostgresSessionAccessRawRow[]>(
        includePlacement ? POSTGRES_SESSION_ACCESS_WITH_PLACEMENT_SQL : POSTGRES_SESSION_ACCESS_PROJECTION_SQL,
        [...sessionIds],
        [...accountIds],
        isSessionCollaborationEnabled(),
        [...TEAM_PRINCIPAL_ROLES_V1],
    );
    return rows.map(parsePostgresSessionAccessRawRow);
}

/**
 * Loads one Session's canonical access projection row. On PostgreSQL, a single
 * indexed query replaces the separate TeamMembership existence check plus wide
 * Prisma relation compilation while preserving exact grant and horizon semantics.
 */
export async function readSessionAccessProjectionRowInTx(
    reader: SessionAccessProjectionReader,
    sessionId: string,
    accountId: string,
    includePlacement = false,
): Promise<SessionAccessAdmissionRow | null> {
    const pgReader = getPostgresSessionAccessRawReader(reader);
    if (pgReader) {
        const rows = await readSessionAccessProjectionRowsPostgresInTx(pgReader, [sessionId], [accountId], includePlacement);
        return rows[0] ?? null;
    }
    return readSessionAccessPrismaProjectionRowInTx(reader, sessionId, accountId, includePlacement);
}

async function readSessionAccessPrismaProjectionRowInTx(reader: SessionAccessProjectionReader,
    sessionId: string, accountId: string, includePlacement: boolean,
): Promise<SessionAccessAdmissionRow | null> {
    return reader.session.findUnique({
        where: { id: sessionId },
        select: withSessionContentSelect({
            ...buildSessionAccessProjectionSelect(accountId, await readSessionAccessProjectionContextInTx(reader, [accountId])),
            ...(includePlacement ? { archivedAt: true, runtimeMachineTarget: true } as const : {}),
        }),
    }).then(decodeSessionStoredContent);
}

/** Loads bounded Session access projection rows with transcript headers in one query on PostgreSQL. */
export async function readSessionAccessTranscriptRowsInTx(
    reader: SessionAccessProjectionReader,
    sessionIds: readonly string[],
    accountId: string,
): Promise<SessionAccessTranscriptProjectionRow[]> {
    if (sessionIds.length === 0) return [];
    const pgReader = getPostgresSessionAccessRawReader(reader);
    if (pgReader) {
        return readSessionAccessProjectionRowsPostgresInTx(pgReader, sessionIds, [accountId]);
    }
    const select = withSessionContentSelect({
        ...buildSessionAccessProjectionSelect(accountId, await readSessionAccessProjectionContextInTx(reader, [accountId])),
        latestTurnId: true,
        updatedAt: true,
    });
    const uniqueSessionIds = [...new Set(sessionIds)];
    const chunks = portableQueryChunks({ values: uniqueSessionIds, bindingsPerValue: 1, fixedBindings: 10 });
    if (chunks.length === 1) {
        return reader.session.findMany({
            where: { id: { in: [...chunks[0]!] } },
            select,
        }).then(decodeSessionStoredContent);
    }
    const rows: SessionAccessTranscriptProjectionRow[] = [];
    for (const ids of chunks) {
        rows.push(...await reader.session.findMany({
            where: { id: { in: [...ids] } },
            select,
        }).then(decodeSessionStoredContent));
    }
    return rows;
}

/**
 * A committed write's access facts for its recipients, by Account: each row was read inside the
 * write's transaction after its Session lock (the lock a grant change takes too), so it is the
 * state the write commits with. The local fan-out decides each recipient socket's delivery from it
 * instead of reading the Session again (OWNER-RULINGS 2026-11-16 "Remove overbuilt re-reads");
 * an access change committed later reaches clients through its own access-loss push.
 */
export type SessionDeliveryAccess = ReadonlyMap<string, SessionDeliveryAccessRow>;

// Keep Account-set filters within the portable bind budget.
const SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE = 100;

async function readSessionDeliveryAccessRowInTx(tx: Tx, sessionId: string, accountIds: readonly string[]) {
    const pgReader = getPostgresSessionAccessRawReader(tx);
    if (pgReader) {
        const rows = await readSessionAccessProjectionRowsPostgresInTx(pgReader, [sessionId], accountIds);
        return rows[0] ?? null;
    }
    return tx.session.findUnique({ where: { id: sessionId },
        select: withSessionContentSelect(buildSessionDeliveryAccessSelect(accountIds,
            await readSessionAccessProjectionContextInTx(tx, accountIds))) }).then(decodeSessionStoredContent);
}

/**
 * Completes a write's delivery access for its recipients in the write's transaction: Accounts the
 * writer's own locked read already covers are reused, every other recipient shares one read.
 */
export async function readSessionDeliveryAccessInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    recipientAccountIds: readonly string[];
    known: SessionDeliveryAccess;
}>): Promise<SessionDeliveryAccess> {
    const missing = [...new Set(input.recipientAccountIds)].filter(accountId => !input.known.has(accountId));
    if (missing.length === 0) return input.known;
    const access = new Map(input.known);
    for (let offset = 0; offset < missing.length; offset += SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE) {
        const batch = missing.slice(offset, offset + SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE);
        const row = await readSessionDeliveryAccessRowInTx(tx, input.sessionId, batch);
        if (!row) return input.known;
        for (const accountId of batch) access.set(accountId, row);
    }
    return access;
}

export interface ApplicableSessionGrant {
    readonly source: SessionAccessSource;
    readonly accessLevel: Exclude<SessionAccessLevel, "owner">;
    readonly canApprovePermissions: boolean;
}

function sourceKey(source: SessionAccessSource): string {
    if (source.kind === "direct") return `direct:${source.shareId}`;
    if (source.kind === "team") return `team:${source.teamId}`;
    if (source.kind === "group") return `group:${source.teamId}:${source.groupId}`;
    return "owner";
}

const OWNER_ONLY_SOURCES: readonly SessionAccessSource[] = Object.freeze([{ kind: "owner" }]);
const EMPTY_RELATIONSHIP_KINDS: readonly ("direct" | "team" | "group")[] = Object.freeze([]);
const EMPTY_TEAM_QUALIFICATIONS: SessionTeamQualifications = new Map();
let cachedOwnerOnlyCapabilities: Readonly<Record<SessionCapability, boolean>> | null = null;
function getOwnerOnlyCapabilities(): Readonly<Record<SessionCapability, boolean>> {
    if (cachedOwnerOnlyCapabilities === null) {
        cachedOwnerOnlyCapabilities = Object.freeze(projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }));
    }
    return cachedOwnerOnlyCapabilities;
}

/**
 * Whom a Session is shared with, as its rows name it. Independent of strongest-level explanations: exact
 * Group wins over Team, with immutable ids deciding presentation ties only (07.3 §9).
 */
function projectSessionAudienceContext(grants: readonly ApplicableSessionGrant[]): EffectiveSessionAccess['audienceContext'] {
    const [first, ...others] = grants.map(grant => grant.source)
        .filter(source => source.kind === "group" || source.kind === "team")
        .sort((left, right) => sourceKey(left).localeCompare(sourceKey(right)))
        .map(source => source.kind === "group"
            ? { kind: source.kind, teamId: source.teamId, groupId: source.groupId }
            : { kind: source.kind, teamId: source.teamId });
    return first ? { ...first, ...(others.length > 0 ? { others } : {}) } : null;
}

/**
 * The owner's own answer to "whom have I shared this with". Display only: it decides no access, so it doesn't
 * depend on the owner's sign-in for that Team, and every read of the owner's Session names the same audience.
 */
function projectOwnerAudienceContext(row: SessionAccessProjectionRow, accountId: string): EffectiveSessionAccess['audienceContext'] {
    return projectSessionAudienceContext(matchSessionGrantContributions(row, accountId, true).map(({ grant }) => grant));
}

/** Same-grant capability rules prevent combining Admin and delegated Edit into escalation. */
function projectApplicableSessionGrants(accountId: string, sessionId: string, owner: boolean, grants: readonly ApplicableSessionGrant[]): EffectiveSessionAccess | null {
    if (!owner && grants.length === 0) return null;
    if (owner && grants.length === 0) {
        return {
            accountId,
            sessionId,
            level: "owner",
            relationshipKinds: EMPTY_RELATIONSHIP_KINDS,
            audienceContext: null,
            sources: OWNER_ONLY_SOURCES,
            capabilities: getOwnerOnlyCapabilities(),
        };
    }
    const ordered = [...grants].sort((left, right) =>
        SESSION_ACCESS_LEVEL_ORDER.indexOf(right.accessLevel) - SESSION_ACCESS_LEVEL_ORDER.indexOf(left.accessLevel)
        || sourceKey(left.source).localeCompare(sourceKey(right.source)));
    const level = owner ? "owner" : ordered[0].accessLevel;
    const capabilities = projectSessionAccessCapabilitiesV1({ owner, grants });
    const sources = new Map<string, SessionAccessSource>();
    const addSource = (grant: ApplicableSessionGrant | undefined) => { if (grant) sources.set(sourceKey(grant.source), grant.source); };
    if (!owner) {
        addSource(ordered[0]);
        addSource(ordered.find(grant => grant.accessLevel !== "view" && grant.canApprovePermissions));
        addSource(ordered.find(grant => grant.source.kind === "team" && grant.source.requiredByTeamPolicy));
    }
    const relationshipKinds = (["direct", "team", "group"] as const).filter(kind => grants.some(grant => grant.source.kind === kind));
    return { accountId, sessionId, level, relationshipKinds, audienceContext: projectSessionAudienceContext(grants), sources: owner ? [{ kind: "owner" }] : [...sources.values()], capabilities };
}

/** Project only applicable current grants; keys and activity are not access facts. */
export function projectEffectiveSessionAccess(
    row: SessionAccessProjectionRow,
    accountId: string,
    options: Readonly<{
        mode?: "effective_access_v1" | "legacy_owner_or_direct";
        qualifiedTeamIds?: ReadonlySet<string>;
        /** Structural projection only; never use this result to authorize content or effects. */
        includeCredentialRestrictedTeamEntitlements?: boolean;
    }> = {},
): EffectiveSessionAccess | null {
    const owner = row.accountId === accountId;
    if (owner && !isActiveHomeAccountStatus(row.account.status)) return null;
    if (!owner && !isSessionTranscriptShareable(row)) return null;
    if (owner && row.grants.length === 0) {
        return createOwnerEffectiveSessionAccess(accountId, row);
    }
    const grants = matchSessionGrantContributions(row, accountId, options.mode !== 'legacy_owner_or_direct')
        .filter(({ team }) => !team || options.includeCredentialRestrictedTeamEntitlements || options.qualifiedTeamIds?.has(team.id))
        .map(({ grant }) => grant);
    const access = projectApplicableSessionGrants(accountId, row.id, owner, grants);
    // Authored context is safe display context for every authorized reader. It is
    // not audience authority and may name a Team unrelated to the decisive grant.
    return access ? { ...access, primaryTeamId: row.primaryTeamId ?? null,
        ...(owner && options.mode !== 'legacy_owner_or_direct' ? { audienceContext: projectOwnerAudienceContext(row, accountId) } : {}) } : null;
}

interface SessionGrantContribution {
    readonly grant: ApplicableSessionGrant;
    readonly grantBeforeSeatRestriction?: ApplicableSessionGrant;
    readonly team?: Readonly<{ id: string; authenticationPolicy: unknown }>;
}

/** Storage filters supply current lifecycle facts; Session alone adds its strict history horizon. */
function matchSessionGrantContributions(row: SessionAccessProjectionRow, accountId: string, collective: boolean): SessionGrantContribution[] {
    if (row.grants.length === 0) return [];
    const projected = projectResourceGrantRows(row.grants);
    const facts: { principal: ResourceGrantPrincipalFacts; contribution: SessionGrantContribution }[] = projected.accountGrants.map(grant => ({
        principal: { kind: 'account', accountId: grant.accountId, active: isActiveHomeAccountStatus(grant.account.status) },
        contribution: { grant: { source: { kind: 'direct', shareId: grant.id }, accessLevel: grant.accessLevel,
            canApprovePermissions: grant.canApprovePermissions } },
    }));
    if (collective) {
        for (const grant of projected.teamGrants) facts.push({
            principal: { kind: 'team', memberships: grant.team.memberships.map(member => ({
                accountId: member.accountId, role: member.role,
                effective: isGrantAfterMembershipHorizon(grant.effectiveAt!, member.sessionAccessStartsAt),
            })) },
            contribution: { team: { id: grant.teamId, authenticationPolicy: grant.team.authenticationPolicy }, grant: {
                source: { kind: 'team', teamId: grant.teamId, requiredByTeamPolicy: grant.requiredByTeamPolicy },
                accessLevel: grant.accessLevel, canApprovePermissions: grant.canApprovePermissions,
            } },
        });
        let now: Date | undefined;
        for (const grant of projected.groupGrants) {
            const group = grant.teamGroup;
            const member = group.memberships.find(({ teamMembership }) => teamMembership.accountId === accountId);
            if (!member) continue;
            const groupGrant: ApplicableSessionGrant = {
                source: { kind: 'group', teamId: group.teamId, groupId: grant.teamGroupId },
                accessLevel: grant.accessLevel, canApprovePermissions: grant.canApprovePermissions,
            };
            const seatRestricted = groupGrant.accessLevel !== 'view' && requiresPaidTeamSeat(group.team, member.teamMembership.role, now ??= new Date());
            facts.push({
                principal: { kind: 'group', memberships: [{
                    accountId, effective: isGrantAfterMembershipHorizon(grant.effectiveAt!, member.sessionAccessStartsAt),
                }] },
                contribution: {
                    team: { id: group.teamId, authenticationPolicy: group.team.authenticationPolicy },
                    grant: seatRestricted ? { ...groupGrant, accessLevel: 'view', canApprovePermissions: false } : groupGrant,
                    ...(seatRestricted ? { grantBeforeSeatRestriction: groupGrant } : {}),
                },
            });
        }
    }
    return resolveResourceGrantMatchedContributionsFromFacts(facts, accountId);
}

/** Team policy facts are projected from the same unified Session grant rows. */
function sessionGrantTeams(row: SessionAccessProjectionRow) {
    const grants = projectResourceGrantRows(row.grants);
    return [
        ...grants.teamGrants.map(grant => ({ id: grant.teamId, authenticationPolicy: grant.team.authenticationPolicy })),
        ...grants.groupGrants.map(grant => ({ id: grant.teamGroup.teamId, authenticationPolicy: grant.teamGroup.team.authenticationPolicy })),
    ];
}

export type SessionAccessOperationDecision =
    | Readonly<{ status: "allowed"; access: EffectiveSessionAccess; routingSession?: AdmittedSessionRoutingFacts }>
    | Readonly<{ status: "authentication_required"; signInTeamId: string }>
    | Readonly<{ status: "authentication_unavailable" }>
    | Readonly<{ status: "team_seat_required" }>
    | Readonly<{ status: "forbidden" }>
    | Readonly<{ status: "unavailable" }>;

function allowedSessionOperation(access: EffectiveSessionAccess, row: SessionAccessAdmissionRow, routing?: SessionAccessRouting):
    Extract<SessionAccessOperationDecision, { status: 'allowed' }> {
    if (!routing) return { status: 'allowed', access };
    const placement = routing === 'placement' && row.archivedAt !== undefined
        ? { archivedAt: row.archivedAt, runtimeMachineTarget: row.runtimeMachineTarget } : undefined;
    return { status: 'allowed', access, routingSession: {
        id: row.id, accountId: row.accountId, ...(placement ? { placement } : {}),
    } };
}

function projectExactSessionRuntimeAccess(
    row: SessionAccessProjectionRow,
    accountId: string,
    authentication: SessionAccessAuthentication,
): EffectiveSessionAccess | null {
    const principal = authentication.sessionRuntimePrincipal;
    if (!principal) return null;
    if (
        principal.accountId !== accountId
        || principal.sessionId !== row.id
        || row.accountId !== principal.accountId
        || !isActiveHomeAccountStatus(row.account.status)
    ) {
        return null;
    }
    return {
        accountId,
        sessionId: row.id,
        level: "edit",
        capabilities: projectSessionAccessCapabilitiesV1({
            owner: false,
            grants: [{ accessLevel: "edit", canApprovePermissions: false }],
        }),
        // Runtime authority is credential-derived, not a persisted sharing relationship.
        sources: [],
        relationshipKinds: [],
        audienceContext: null,
        primaryTeamId: row.primaryTeamId ?? null,
    };
}

export type SessionAccessOperationInput = Readonly<{
        accountId: string;
        sessionId: string;
        authentication: SessionAccessAuthentication;
        /**
         * When present, preserve the authentication continuation for the exact
         * requested capability. A weaker independent grant may keep ordinary
         * reads available while a restricted Team grant is the only source that
         * can satisfy this operation.
         */
        capability?: SessionCapability;
        /** A declared direct-token operation is admitted independently of its coarse UI ceiling. */
        apiTokenAction?: Readonly<{ actionId: ActionId; targetMachineId?: string | null }>;
        /**
         * Which seam projection the caller is answering. `legacy_owner_or_direct`
         * leaves Team and Group grants out of the answer for a released reader;
         * every other rule — runtime-principal currentness, Account status,
         * transcript shareability, capability — stays here, so the two seam
         * projections cannot drift into two access decisions.
         */
        accessMode?: "effective_access_v1" | "legacy_owner_or_direct";
        /**
         * The canonical access projection the caller already loaded for this
         * exact Session, so a released reader still pays for one row read.
         */
        row?: SessionAccessAdmissionRow | null;
        /** Internal facts carried to Session-owner RPC routing after admission. */
        routing?: SessionAccessRouting;
    }>;
export type SessionAccessCapabilityRequest = Pick<SessionAccessOperationInput, 'capability' | 'accessMode'>;
type SessionAccessActor = Omit<SessionAccessOperationInput, 'capability' | 'accessMode'>;
type SessionTeamQualifications = Awaited<ReturnType<typeof qualifySessionTeamAuthenticationsInTx>>;

function createOwnerEffectiveSessionAccess(accountId: string, row: SessionAccessProjectionRow): EffectiveSessionAccess {
    return {
        accountId,
        sessionId: row.id,
        level: "owner",
        relationshipKinds: EMPTY_RELATIONSHIP_KINDS,
        audienceContext: null,
        sources: OWNER_ONLY_SOURCES,
        capabilities: getOwnerOnlyCapabilities(),
        primaryTeamId: row.primaryTeamId ?? null,
    };
}

/** Single-operation callers consume the same batch-of-one capability decision. */
export async function resolveSessionAccessForOperation(
    reader: Tx,
    input: SessionAccessOperationInput,
): Promise<SessionAccessOperationDecision> {
    const auth = input.authentication;
    if (
        input.row !== undefined
        && !auth.sessionRuntimePrincipal
        && !auth.apiTokenGrant
        && !auth.contentDisclosureSessionId
    ) {
        const row = input.row;
        if (!row || row.id !== input.sessionId) return { status: "unavailable" };
        if (row.accountId === input.accountId && row.grants.length === 0) {
            if (!isActiveHomeAccountStatus(row.account.status)) return { status: "unavailable" };
            const access = createOwnerEffectiveSessionAccess(input.accountId, row);
            if (input.capability !== undefined && !access.capabilities[input.capability]) {
                return { status: "unavailable" };
            }
            return allowedSessionOperation(access, row, input.routing);
        }
    }
    const { capability, accessMode, ...actor } = input;
    return (await resolveSessionAccessCapabilityDecisions(reader, actor, [{ capability, accessMode }]))[0]!;
}

type SessionRecipientReadAccess = "allowed" | "conditional" | "denied";
type SessionRecipientQuestionAccess = Readonly<{
    transcriptAccess: SessionRecipientReadAccess;
    canReadSessionAfterTeamSignIn?: true;
    canAnswerQuestion?: boolean;
}>;

function classifyRecipientCapability(decision: SessionAccessOperationDecision): SessionRecipientReadAccess {
    if (decision.status === "allowed") return "allowed";
    if (decision.status === "authentication_required" || decision.status === "authentication_unavailable") return "conditional";
    return "denied";
}

/** Manager inspection shares access facts for the listed recipients without borrowing the viewer's credential. */
export async function readSessionRecipientTranscriptAccessInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    accountIds: readonly string[];
}>): Promise<ReadonlyMap<string, SessionRecipientQuestionAccess>> {
    const verdicts = new Map<string, SessionRecipientQuestionAccess>();
    const authentication = backgroundDeliveryAuthentication();
    const accountIds = [...new Set(input.accountIds)];
    for (let offset = 0; offset < accountIds.length; offset += SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE) {
        const batch = accountIds.slice(offset, offset + SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE);
        const row = await readSessionDeliveryAccessRowInTx(tx, input.sessionId, batch);
        if (!row || !isSessionTranscriptShareable(row)) return verdicts;
        // Team qualification is shared because no recipient's credential evidence was presented.
        const teamQualifications = await qualifySessionTeamAuthenticationsInTx(tx, {
            accountId: batch[0]!, teams: sessionGrantTeams(row), authentication,
        });
        for (const accountId of batch) {
            const [read, answer] = await resolveSessionAccessCapabilityDecisionsFromRow(
                tx, { accountId, sessionId: input.sessionId, authentication },
                [{ capability: "readTranscript" }, { capability: "submitAgentInput" }], row, teamQualifications,
            );
            const answerAccess = classifyRecipientCapability(answer!);
            verdicts.set(accountId, {
                transcriptAccess: classifyRecipientCapability(read!),
                ...(read?.status === "authentication_required" ? { canReadSessionAfterTeamSignIn: true } : {}),
                canAnswerQuestion: answerAccess === "conditional" ? undefined : answerAccess === "allowed",
            });
        }
    }
    return verdicts;
}

/** One row/facts pass, with independent capability and released-reader projections. */
export async function resolveSessionAccessCapabilityDecisions(reader: Tx, actor: SessionAccessActor,
    requests: readonly SessionAccessCapabilityRequest[], teamQualifications?: SessionTeamQualifications,
): Promise<readonly SessionAccessOperationDecision[]> {
    if (requests.length === 0) return [];
    const principal = actor.authentication.sessionRuntimePrincipal;
    if (principal && !await verifyCurrentMaterializedRunnerPrincipalInTx(reader, principal)) {
        return requests.map(() => ({ status: 'unavailable' }));
    }
    return resolveSessionAccessCapabilityDecisionsFromRow(reader, actor, requests, actor.row, teamQualifications);
}

async function resolveSessionAccessCapabilityDecisionsFromRow(reader: Tx, actor: SessionAccessActor,
    requests: readonly SessionAccessCapabilityRequest[], suppliedRow: SessionAccessAdmissionRow | null | undefined,
    teamQualifications?: SessionTeamQualifications,
): Promise<readonly SessionAccessOperationDecision[]> {
    const unavailable = (): readonly SessionAccessOperationDecision[] => requests.map(() => ({ status: 'unavailable' }));
    const tokenGrant = actor.authentication.apiTokenGrant;
    const exactTokenAction = tokenGrant && actor.apiTokenAction;
    if (tokenGrant && exactTokenAction && !evaluateApiTokenGrantV1({ grant: tokenGrant, actionId: exactTokenAction.actionId,
        target: { kind: 'session', sessionId: actor.sessionId }, targetMachineId: exactTokenAction.targetMachineId }).ok) return unavailable();
    const row = suppliedRow === undefined
        ? await readSessionAccessProjectionRowInTx(reader, actor.sessionId, actor.accountId, actor.routing === 'placement')
        : suppliedRow;
    if (!row || row.id !== actor.sessionId) return unavailable();
    const runtimePrincipal = actor.authentication.sessionRuntimePrincipal;
    const runtimeAccess = runtimePrincipal ? projectExactSessionRuntimeAccess(row, actor.accountId, actor.authentication) : null;
    if (runtimePrincipal && !runtimeAccess) return unavailable();
    const owner = row.accountId === actor.accountId;
    const shareable = isSessionTranscriptShareable(row);
    const collective = !runtimePrincipal && !owner && shareable
        && requests.some(request => request.accessMode !== 'legacy_owner_or_direct');
    const contributions = !runtimePrincipal && (owner || shareable) ? matchSessionGrantContributions(row, actor.accountId, collective) : [];
    let independentGrants: readonly ApplicableSessionGrant[] = EMPTY_APPLICABLE_GRANTS;
    if (contributions.length > 0) {
        const collected: ApplicableSessionGrant[] = [];
        for (let i = 0; i < contributions.length; i += 1) {
            const item = contributions[i]!;
            if (!item.team) collected.push(item.grant);
        }
        independentGrants = collected;
    }
    const independent = runtimeAccess ?? ((owner && isActiveHomeAccountStatus(row.account.status)) || (!owner && shareable)
        ? projectApplicableSessionGrants(actor.accountId, row.id, owner, independentGrants) : null);
    const namesOwnerAudience = owner && !runtimePrincipal && row.grants.length > 0
        && requests.some(request => request.accessMode !== 'legacy_owner_or_direct');
    const independentAccess = independent ? { ...independent, primaryTeamId: row.primaryTeamId ?? null,
        ...(namesOwnerAudience ? { audienceContext: projectOwnerAudienceContext(row, actor.accountId) } : {}) } : null;
    let qualificationTeams: Array<Readonly<{ id: string; authenticationPolicy: unknown }>> | null = null;
    if (teamQualifications === undefined && contributions.length > 0) {
        for (let i = 0; i < contributions.length; i += 1) {
            const team = contributions[i]!.team;
            if (team) (qualificationTeams ??= []).push(team);
        }
    }
    const qualifications = teamQualifications ?? (
        qualificationTeams === null
            ? EMPTY_TEAM_QUALIFICATIONS
            : await qualifySessionTeamAuthenticationsInTx(reader, {
                accountId: actor.accountId, authentication: actor.authentication,
                teams: qualificationTeams,
            })
    );
    const grants: ApplicableSessionGrant[] = [];
    const unqualified: {
        capabilities: EffectiveSessionAccess['capabilities'];
        status: 'authentication_required' | 'unavailable';
        teamId: string;
    }[] = [];
    let seatRestrictedGrants: ApplicableSessionGrant[] | undefined;
    for (const { team, grant, grantBeforeSeatRestriction } of contributions) {
        const qualification = team ? qualifications.get(team.id) ?? { status: 'unavailable' as const } : null;
        if (team && qualification && qualification.status !== 'satisfied') {
            unqualified.push({
                capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [grant] }),
                status: qualification.status,
                teamId: team.id,
            });
        } else {
            grants.push(grant);
            if (grantBeforeSeatRestriction) (seatRestrictedGrants ??= []).push(grantBeforeSeatRestriction);
        }
    }
    const collectiveAccess = collective ? projectApplicableSessionGrants(actor.accountId, row.id, false, grants) : null;
    const access = collectiveAccess ? { ...collectiveAccess, primaryTeamId: row.primaryTeamId ?? null } : null;
    const ceiling = tokenGrant ? new Set<string>(resolveApiTokenSessionCapabilityCeilingV1(tokenGrant)) : null;
    const cap = (resolved: EffectiveSessionAccess): EffectiveSessionAccess => {
        if (!ceiling) return resolved;
        const capabilities = { ...resolved.capabilities };
        for (const capability of Object.keys(capabilities) as SessionCapability[]) capabilities[capability] &&= ceiling.has(capability);
        return { ...resolved, capabilities };
    };
    const cappedIndependent = independentAccess ? cap(independentAccess) : null;
    const cappedCollective = access ? cap(access) : null;
    let seatRestrictedCapabilities: EffectiveSessionAccess['capabilities'] | undefined;
    const destinationSessionId = actor.authentication.contentDisclosureSessionId;
    // A refusal to send or approve can disclose only the read access already established by this pass.
    const missingCapability = (request: SessionAccessCapabilityRequest, resolved: EffectiveSessionAccess | null,
        projected: EffectiveSessionAccess | null): SessionAccessOperationDecision => ({
        status: (request.capability === 'submitAgentInput' || request.capability === 'approveRuntimePermissions')
            && projected?.capabilities.readTranscript === true
            && resolved?.capabilities[request.capability] === false
            && (!destinationSessionId || destinationSessionId === actor.sessionId)
            ? 'forbidden' : 'unavailable',
    });
    let disclosure: Promise<boolean> | undefined;
    const admit = (resolved: EffectiveSessionAccess, projected: EffectiveSessionAccess, request: SessionAccessCapabilityRequest): SessionAccessOperationDecision | Promise<SessionAccessOperationDecision> => {
        if (request.capability !== undefined && !(exactTokenAction ? resolved : projected).capabilities[request.capability]) {
            return missingCapability(request, resolved, projected);
        }
        const allowed = () => allowedSessionOperation(projected, row, actor.routing);
        if (request.capability === 'readTranscript' && destinationSessionId && destinationSessionId !== actor.sessionId) {
            disclosure ??= mayInjectSessionContextInTx(reader, { configuringAccountId: actor.accountId, sourceSessionId: actor.sessionId,
                destinationSessionId, authentication: actor.authentication, purpose: 'read' }).then(result => result.ok);
            return disclosure.then(ok => (ok ? allowed() : { status: 'unavailable' }));
        }
        return allowed();
    };
    const decisions: SessionAccessOperationDecision[] = [];
    for (const request of requests) {
        if (runtimePrincipal || request.accessMode === 'legacy_owner_or_direct' || independentAccess?.level === 'owner') {
            if (!independentAccess) {
                decisions.push({ status: 'unavailable' });
            } else {
                const admitted = admit(independentAccess, cappedIndependent!, request);
                decisions.push(admitted instanceof Promise ? await admitted : admitted);
            }
            continue;
        }
        if (access && (request.capability === undefined || access.capabilities[request.capability])) {
            const admitted = admit(access, cappedCollective!, request);
            decisions.push(admitted instanceof Promise ? await admitted : admitted);
            continue;
        }
        const relevant = unqualified.filter(({ capabilities }) => request.capability === undefined || capabilities[request.capability]);
        const signIn = relevant.find(item => item.status === 'authentication_required');
        if (signIn) {
            decisions.push({ status: 'authentication_required', signInTeamId: signIn.teamId });
        } else if (relevant.some(item => item.status === 'unavailable') || (request.capability === undefined && contributions.some(item => item.team))) {
            decisions.push({ status: 'authentication_unavailable' });
        } else {
            const capability = request.capability;
            if (capability !== undefined && seatRestrictedGrants && (exactTokenAction || !ceiling || ceiling.has(capability))) {
                seatRestrictedCapabilities ??= projectSessionAccessCapabilitiesV1({ owner: false, grants: seatRestrictedGrants });
                if (seatRestrictedCapabilities[capability]) {
                    decisions.push({ status: 'team_seat_required' });
                    continue;
                }
            }
            decisions.push(missingCapability(request, access, cappedCollective));
        }
    }
    return decisions;
}

/**
 * Re-admit a protected read after its content snapshot has closed. Snapshot
 * corpus admission stays with the supplied reader; this final decision must
 * observe revocations committed while that snapshot was being read.
 */
export async function readCurrentSessionAccessForOperation(
    input: Omit<Parameters<typeof resolveSessionAccessForOperation>[1], "row">,
): Promise<SessionAccessOperationDecision> {
    return await inReadSnapshot(async reader => {
        // Keep the initial membership read before the grant join so an in-flight
        // snapshot captures a coherent pre-revocation view when SessionShare is locked.
        const row = await readSessionAccessPrismaProjectionRowInTx(
            reader, input.sessionId, input.accountId, input.routing === 'placement',
        );
        return resolveSessionAccessForOperation(reader, { ...input, row });
    });
}

/** Evidence-independent entitlement projection for internal census/preparation only. */
export async function resolveStructuralSessionAccess(reader: SessionAccessProjectionReader, input: {
    accountId: string; sessionId: string; row?: SessionAccessProjectionRow;
}): Promise<EffectiveSessionAccess | null> {
    const row = input.row ?? await readSessionAccessProjectionRowInTx(reader, input.sessionId, input.accountId);
    return row && (input.row === undefined || row.id === input.sessionId) ? projectEffectiveSessionAccess(row, input.accountId, {
        includeCredentialRestrictedTeamEntitlements: true,
    }) : null;
}

/** Credential-aware protected-operation projection. */
export async function resolveEffectiveSessionAccess(reader: Tx, input: { accountId: string; sessionId: string; authentication: SessionAccessAuthentication }): Promise<EffectiveSessionAccess | null> {
    const decision = await resolveSessionAccessForOperation(reader, {
        ...input,
        authentication: input.authentication,
    });
    return decision.status === "allowed" ? decision.access : null;
}

/** One actor's same-snapshot facts serve all requested capability projections. */
export async function resolveSessionAccessCapabilitiesForRowsInTx(reader: Tx, actor: Omit<SessionAccessActor, 'sessionId' | 'row'>,
    rows: readonly SessionAccessProjectionRow[], requests: readonly SessionAccessCapabilityRequest[],
): Promise<readonly ReadonlyMap<string, SessionAccessOperationDecision>[]> {
    const results = requests.map(() => new Map<string, SessionAccessOperationDecision>());
    if (requests.length === 0 || rows.length === 0) return results;
    const principal = actor.authentication.sessionRuntimePrincipal;
    if (principal && !await verifyCurrentMaterializedRunnerPrincipalInTx(reader, principal)) {
        for (const row of rows) for (const result of results) result.set(row.id, { status: 'unavailable' });
        return results;
    }
    const canUseOwnerFastPath = !principal
        && !actor.authentication.apiTokenGrant
        && !actor.authentication.contentDisclosureSessionId;
    const collectiveNeeded = !principal && requests.some(request => request.accessMode !== 'legacy_owner_or_direct');
    let teams: ReturnType<typeof sessionGrantTeams> | null = null;
    if (collectiveNeeded) {
        for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i]!;
            if (row.accountId !== actor.accountId && row.grants.length > 0 && isSessionTranscriptShareable(row)) {
                const rowTeams = sessionGrantTeams(row);
                if (rowTeams.length > 0) (teams ??= []).push(...rowTeams);
            }
        }
    }
    const qualifications = teams === null
        ? EMPTY_TEAM_QUALIFICATIONS
        : await qualifySessionTeamAuthenticationsInTx(reader, { ...actor, teams });
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex]!;
        if (canUseOwnerFastPath && row.accountId === actor.accountId && row.grants.length === 0) {
            if (!isActiveHomeAccountStatus(row.account.status)) {
                for (let i = 0; i < results.length; i += 1) results[i]!.set(row.id, { status: 'unavailable' });
            } else {
                const ownerAccess = createOwnerEffectiveSessionAccess(actor.accountId, row);
                for (let i = 0; i < requests.length; i += 1) {
                    const cap = requests[i]!.capability;
                    results[i]!.set(
                        row.id,
                        cap === undefined || ownerAccess.capabilities[cap]
                            ? { status: 'allowed', access: ownerAccess }
                            : { status: 'unavailable' },
                    );
                }
            }
            continue;
        }
        const decisions = await resolveSessionAccessCapabilityDecisionsFromRow(reader, { ...actor, sessionId: row.id }, requests, row, qualifications);
        for (let i = 0; i < decisions.length; i += 1) results[i]!.set(row.id, decisions[i]!);
    }
    return results;
}

/** Existing single-capability row consumers are a batch of one projection. */
export async function resolveSessionAccessForRowsInTx(reader: Tx, input: Omit<SessionAccessOperationInput, 'sessionId' | 'row'>,
    rows: readonly SessionAccessProjectionRow[],
): Promise<ReadonlyMap<string, SessionAccessOperationDecision>> {
    const { capability, accessMode, ...actor } = input;
    return (await resolveSessionAccessCapabilitiesForRowsInTx(reader, actor, rows, [{ capability, accessMode }]))[0]!;
}

/**
 * Batch row loading for one actor; every decision remains the exact operation
 * resolver. A requested Session without a row is absent from the result, which
 * callers read as the single resolver's `unavailable`.
 */
export async function resolveSessionAccessDecisionsForSessionsInTx(
    reader: Tx,
    input: Omit<Parameters<typeof resolveSessionAccessForOperation>[1], 'sessionId' | 'row'> & Readonly<{ sessionIds: readonly string[] }>,
): Promise<ReadonlyMap<string, SessionAccessOperationDecision>> {
    const { sessionIds: requestedSessionIds, ...operation } = input;
    const result = new Map<string, SessionAccessOperationDecision>();
    const sessionIds = [...new Set(requestedSessionIds)];
    // This chunks database parameters, never the authorized result set.
    const pgReader = getPostgresSessionAccessRawReader(reader);
    const projectionContext = sessionIds.length === 0 || pgReader ? {} : await readSessionAccessProjectionContextInTx(reader, [operation.accountId]);
    for (let offset = 0; offset < sessionIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batchIds = sessionIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        const rows = pgReader
            ? await readSessionAccessProjectionRowsPostgresInTx(pgReader, batchIds, [operation.accountId])
            : await reader.session.findMany({
                where: { id: { in: batchIds } },
                select: withSessionContentSelect(buildSessionAccessProjectionSelect(operation.accountId, projectionContext)),
            }).then(decodeSessionStoredContent);
        for (const [id, decision] of await resolveSessionAccessForRowsInTx(reader, operation, rows)) result.set(id, decision);
    }
    return result;
}

export async function resolveEffectiveSessionAccessForSessionsInTx(reader: Tx, input: Readonly<{
    accountId: string; sessionIds: readonly string[]; authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, EffectiveSessionAccess>> {
    const result = new Map<string, EffectiveSessionAccess>();
    for (const [id, decision] of await resolveSessionAccessDecisionsForSessionsInTx(reader, input)) {
        if (decision.status === "allowed") result.set(id, decision.access);
    }
    return result;
}
export type SessionCapabilityAssertion =
    | { ok: true; access: EffectiveSessionAccess }
    | { ok: false; reason: Exclude<SessionAccessOperationDecision["status"], "allowed"> };
export async function assertSessionCapabilityInTx(input: {
    tx: Tx;
    accountId: string;
    sessionId: string;
    capability: SessionCapability;
    authentication: SessionAccessAuthentication;
    apiTokenAction?: SessionAccessOperationInput["apiTokenAction"];
    /** This Session's row from the same transaction, read with `buildSessionAccessProjectionSelect(accountId)`. */
    row?: SessionAccessProjectionRow;
}): Promise<SessionCapabilityAssertion> {
    const decision = await resolveSessionAccessForOperation(input.tx, {
        accountId: input.accountId,
        sessionId: input.sessionId,
        authentication: input.authentication,
        capability: input.capability,
        apiTokenAction: input.apiTokenAction,
        ...(input.row ? { row: input.row } : {}),
    });
    if (decision.status !== "allowed") return { ok: false, reason: decision.status };
    return { ok: true, access: decision.access };
}
/** Execution-custody operations stay owner-only independently of human capability names. */
export async function assertSessionOwnerInTx(input: {
    tx: SessionAccessProjectionReader; accountId: string; sessionId: string;
    /** This Session's row from the same transaction, read with `buildSessionAccessProjectionSelect(accountId)`. */
    row?: SessionAccessProjectionRow;
}): Promise<SessionCapabilityAssertion> {
    const access = await resolveStructuralSessionAccess(input.tx, input);
    return access?.level === "owner" ? { ok: true, access } : { ok: false, reason: "unavailable" };
}

/**
 * Team-resource visibility is the exact Team grant, independent of the requesting
 * Account's decisive sources or the Session's authored primary Team context.
 * Every grant level includes read access; per-Account membership and authentication
 * eligibility remain the ordinary access resolver's responsibility.
 */
export async function assertSessionTeamReadableGrantInTx(input: {
    tx: SessionAccessReader; sessionId: string; teamId: string;
}): Promise<{ ok: true } | { ok: false; reason: "unavailable" }> {
    if (!isSessionCollaborationEnabled()) return { ok: false, reason: "unavailable" };
    const session = await input.tx.session.findFirst({
        where: { AND: [
            { id: input.sessionId },
            { grants: { some: { principalKind: 'team', teamId: input.teamId, team: { archivedAt: null } } } },
        ] },
        select: withSessionContentSelect(SESSION_TRANSCRIPT_PUBLICATION_SELECT),
    }).then(decodeSessionStoredContent);
    return session && isSessionTranscriptShareable(session) ? { ok: true } : { ok: false, reason: "unavailable" };
}

/**
 * The set-oriented sibling of `resolveSessionAccessForOperation`: one Session,
 * many Accounts, one credential context.
 *
 * It reads the same projection row the per-Account decision reads — once per
 * bounded Account batch rather than once per Account — and projects it through
 * the same pure `projectEffectiveSessionAccess`, so admission, level and
 * capabilities are the per-Account answer. Team qualification is likewise taken
 * once for the credential context instead of once per recipient.
 *
 * The one deliberate difference is explanatory, not decisive: the per-operation
 * path answers an owner from an entitlement projection with Team and Group
 * grants stripped, so an owner who also holds a Team grant on their own Session
 * is described here with that Team in `relationshipKinds`. `audienceContext`
 * names it for the owner on both paths.
 * Ownership already carries every capability, so the admission is identical.
 *
 * A Session runtime principal authorizes one exact Session for one exact
 * Account, so it is never a set; that caller keeps the per-Account decision.
 */
export async function resolveSessionAccessForAccountsInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    accountIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, EffectiveSessionAccess>> {
    const admitted = new Map<string, EffectiveSessionAccess>();
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return admitted;
    if (input.authentication.sessionRuntimePrincipal) {
        throw new Error("A Session runtime principal authorizes exactly one Account");
    }
    // Same conservative bind boundary as the structural reader below: this
    // chunks transport parameters, never the authorized result set.
    const pgReader = getPostgresSessionAccessRawReader(tx);
    for (let offset = 0; offset < accountIds.length; offset += 100) {
        const batch = accountIds.slice(offset, offset + 100);
        const row = pgReader
            ? (await readSessionAccessProjectionRowsPostgresInTx(pgReader, [input.sessionId], batch))[0] ?? null
            : await tx.session.findUnique({
                where: { id: input.sessionId },
                select: withSessionContentSelect(buildSessionAccessProjectionSelectForAccounts(batch,
                    await readSessionAccessProjectionContextInTx(tx, batch))),
            }).then(decodeSessionStoredContent);
        if (!row || row.id !== input.sessionId) continue;
        const qualifiedTeamIdsFor = await resolveQualifiedSessionTeamIdsByAccountInTx(tx, {
            accountIds: batch,
            teams: sessionGrantTeams(row),
            authentication: input.authentication,
        });
        for (const accountId of batch) {
            const access = projectEffectiveSessionAccess(row, accountId, { qualifiedTeamIds: qualifiedTeamIdsFor(accountId) });
            if (access) admitted.set(accountId, access);
        }
    }
    return admitted;
}

/**
 * Session-major sibling of the qualified Account-set reader. Personal
 * attention pages already hold many Sessions; keep that path set-oriented
 * while using the exact same projection and Team qualification owner as the
 * single-Session reader above.
 */
export async function resolveSessionAccessForSessionsInTx(tx: Tx, input: Readonly<{
    sessionIds: readonly string[];
    accountIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, ReadonlyMap<string, EffectiveSessionAccess>>> {
    const result = new Map<string, Map<string, EffectiveSessionAccess>>();
    const sessionIds = [...new Set(input.sessionIds)];
    const accountIds = [...new Set(input.accountIds)];
    if (sessionIds.length === 0 || accountIds.length === 0) return result;
    if (input.authentication.sessionRuntimePrincipal) {
        throw new Error("A Session runtime principal authorizes exactly one Session");
    }
    const pgReader = getPostgresSessionAccessRawReader(tx);
    for (let accountOffset = 0; accountOffset < accountIds.length; accountOffset += 100) {
        const accountBatch = accountIds.slice(accountOffset, accountOffset + 100);
        const projectionContext = pgReader ? {} : await readSessionAccessProjectionContextInTx(tx, accountBatch);
        for (let sessionOffset = 0; sessionOffset < sessionIds.length; sessionOffset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            const sessionBatch = sessionIds.slice(sessionOffset, sessionOffset + SESSION_ACCESS_SESSION_BATCH_SIZE);
            const rows = pgReader
                ? await readSessionAccessProjectionRowsPostgresInTx(pgReader, sessionBatch, accountBatch)
                : await tx.session.findMany({
                    where: { id: { in: sessionBatch } },
                    select: withSessionContentSelect(buildSessionAccessProjectionSelectForAccounts(accountBatch, projectionContext)),
                }).then(decodeSessionStoredContent);
            const teams = rows.flatMap(sessionGrantTeams);
            const qualifiedTeamIdsFor = await resolveQualifiedSessionTeamIdsByAccountInTx(tx, {
                accountIds: accountBatch,
                teams,
                authentication: input.authentication,
            });
            for (const row of rows) {
                const perAccount = result.get(row.id) ?? new Map<string, EffectiveSessionAccess>();
                for (const accountId of accountBatch) {
                    const access = projectEffectiveSessionAccess(row, accountId, { qualifiedTeamIds: qualifiedTeamIdsFor(accountId) });
                    if (access) perAccount.set(accountId, access);
                }
                if (perAccount.size > 0) result.set(row.id, perAccount);
            }
        }
    }
    return result;
}

export async function resolveStructuralSessionAccessForAccountsInTx(tx: SessionAccessProjectionReader, input: {
    sessionId: string; accountIds: readonly string[];
}): Promise<ReadonlyMap<string, EffectiveSessionAccess | null>> {
    const result = new Map<string, EffectiveSessionAccess | null>();
    const accountIds = [...new Set(input.accountIds)];
    // The repeated Account filters remain below SQLite's conservative 999-bind
    // boundary. This chunks transport parameters, never the authorized result set.
    const pgReader = getPostgresSessionAccessRawReader(tx);
    for (let offset = 0; offset < accountIds.length; offset += 100) {
        const batch = accountIds.slice(offset, offset + 100);
        const row = pgReader
            ? (await readSessionAccessProjectionRowsPostgresInTx(pgReader, [input.sessionId], batch))[0] ?? null
            : await tx.session.findUnique({ where: { id: input.sessionId }, select: withSessionContentSelect(
                buildSessionAccessProjectionSelectForAccounts(batch, await readSessionAccessProjectionContextInTx(tx, batch))) }).then(decodeSessionStoredContent);
        for (const accountId of batch) result.set(accountId, row ? projectEffectiveSessionAccess(row, accountId, {
            includeCredentialRestrictedTeamEntitlements: true,
        }) : null);
    }
    return result;
}

/**
 * The Session-major sibling of the reader above, for a caller holding a page of
 * Sessions rather than one.
 *
 * It projects the same grants through the same pure `projectEffectiveSessionAccess`,
 * so a batched caller cannot drift from the per-Session answer; the only
 * difference is that one `findMany` replaces one query per Session. Sessions are
 * chunked for the same conservative bind boundary as the Account batches above,
 * and a Session the reader cannot see is simply absent from the result.
 */
export async function resolveStructuralSessionAccessForSessionsInTx(tx: SessionAccessProjectionReader, input: {
    sessionIds: readonly string[]; accountIds: readonly string[];
    /** A worklist can restrict projection to the pairs it actually holds. */
    accountIdsBySession?: ReadonlyMap<string, ReadonlySet<string>>;
}): Promise<ReadonlyMap<string, ReadonlyMap<string, EffectiveSessionAccess | null>>> {
    const result = new Map<string, Map<string, EffectiveSessionAccess | null>>();
    const accountIds = [...new Set(input.accountIds)];
    const sessionIds = [...new Set(input.sessionIds)];
    if (accountIds.length === 0 || sessionIds.length === 0) return result;
    const pgReader = getPostgresSessionAccessRawReader(tx);
    for (let accountOffset = 0; accountOffset < accountIds.length; accountOffset += 100) {
        const accountBatch = accountIds.slice(accountOffset, accountOffset + 100);
        const accountBatchSet = input.accountIdsBySession ? new Set(accountBatch) : undefined;
        const projectionContext = pgReader ? {} : await readSessionAccessProjectionContextInTx(tx, accountBatch);
        for (let sessionOffset = 0; sessionOffset < sessionIds.length; sessionOffset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            const sessionBatch = sessionIds.slice(sessionOffset, sessionOffset + SESSION_ACCESS_SESSION_BATCH_SIZE);
            const rows = pgReader
                ? await readSessionAccessProjectionRowsPostgresInTx(pgReader, sessionBatch, accountBatch)
                : await tx.session.findMany({
                    where: { id: { in: sessionBatch } },
                    select: withSessionContentSelect(buildSessionAccessProjectionSelectForAccounts(accountBatch, projectionContext)),
                }).then(decodeSessionStoredContent);
            for (const row of rows) {
                const perAccount = result.get(row.id) ?? new Map<string, EffectiveSessionAccess | null>();
                const requested = accountBatchSet
                    ? Array.from(input.accountIdsBySession?.get(row.id) ?? []).filter(id => accountBatchSet.has(id))
                    : accountBatch;
                for (const accountId of requested) {
                    perAccount.set(accountId, projectEffectiveSessionAccess(row, accountId, {
                        includeCredentialRestrictedTeamEntitlements: true,
                    }));
                }
                result.set(row.id, perAccount);
            }
        }
    }
    return result;
}

async function hasCapability(
    accountId: string,
    sessionId: string,
    capability: SessionCapability,
    authentication: SessionAccessAuthentication,
): Promise<boolean> {
    const access = await resolveSessionAccessForOperation(db, {
        accountId,
        sessionId,
        authentication,
        capability,
    });
    return access.status === "allowed" && access.access.capabilities[capability] === true;
}
export const canManageSharing = (accountId: string, sessionId: string, authentication: SessionAccessAuthentication) => hasCapability(accountId, sessionId, "manageAccess", authentication);
export const canApprovePermissions = (accountId: string, sessionId: string, authentication: SessionAccessAuthentication) => hasCapability(accountId, sessionId, "approveRuntimePermissions", authentication);
export const canManagePermissionDelegation = (accountId: string, sessionId: string, authentication: SessionAccessAuthentication) => hasCapability(accountId, sessionId, "managePermissionDelegation", authentication);

// Recipient expansion lives in `./sessionRecipients`, which also reaches Team and
// Group grants. An owner/direct-only copy here would silently drop those
// collaborators from every projection fanout that consumed it.

/** Capture the audience predicate once. The returned keyset reader uses the same transaction. */
export async function captureSessionAudienceAccountReaderInTx<Select extends Prisma.AccountSelect>(input: {
    tx: Pick<Tx, "session" | "account">;
    sessionId: string;
    select: Select;
    limit: number;
}) {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1) throw new RangeError("Invalid audience page size");
    const audience = await buildSessionReadableAccountWhereInTx(input);
    return (afterAccountId?: string | null) => input.tx.account.findMany({
        where: { AND: [
            audience,
            ...(afterAccountId ? [{ id: { gt: afterAccountId } }] : []),
        ] },
        select: input.select, orderBy: { id: "asc" }, take: input.limit,
    });
}

/** Minimal, stable Account census for access-authorized key preparation. */
export async function listCurrentSessionAudienceAccountsInTx(input: {
    tx: Pick<Tx, "session" | "account">;
    sessionId: string;
    afterAccountId?: string | null;
    limit: number;
}): Promise<readonly { accountId: string }[]> {
    const readPage = await captureSessionAudienceAccountReaderInTx({ ...input, select: { id: true } });
    const rows = await readPage(input.afterAccountId);
    return rows.map(row => ({ accountId: row.id }));
}

/** Reach is decided against Session placement, never against the request's carrier. */
export async function readSessionMachineDriveRefusalInTx(
    reader: Tx,
    input: Readonly<{ accountId: string; sessionId: string; callerMachineId: MachineDriveCaller;
        targetMachineId?: string;
        verifiedDriveReach?: VerifiedMachineDriveReach;
        resolveCurrentSessionMachine?: (actor: { accountId: string; sessionId: string }) => Promise<string | null> }>,
) {
    const policy = await readEffectiveMachineDriveReachInTx(reader, input.callerMachineId, input.verifiedDriveReach);
    if (!policy.restricted && policy.rule.kind === 'any') return null;
    const session = await reader.session.findUnique({
        where: { id: input.sessionId },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
    });
    const target = session ? readStoredCommittedSessionInputMachineTarget(session) : undefined;
    const targetMachineId = target === undefined
        ? await input.resolveCurrentSessionMachine?.(input) ?? input.targetMachineId ?? null
        : target && 'machineId' in target ? target.machineId : null;
    return readMachineDriveRefusalInTx(reader, { callerMachineId: input.callerMachineId, targetMachineId, policy });
}
