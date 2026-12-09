import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { iterateResourceGrantPrincipalAccountIdsFromFacts, projectResourceGrantRows } from '@/app/teams/resourceGrantAccess';
import type { TeamRoleV1 } from '@happier-dev/protocol/teams';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import {
  buildCurrentSessionAccessMembershipWhere,
  isGrantAfterMembershipHorizon,
  isSessionCollaborationEnabled,
} from './sessionAccess';
import { buildSessionReadableAccountWhereInTx } from './sessionAccessWhere';
import {
  isSessionTranscriptShareable,
  SESSION_TRANSCRIPT_PUBLICATION_SELECT,
  type SessionTranscriptPublicationFields,
} from '@/app/session/sessionTranscriptPublicationPolicy';

/** The Session facts the recipient census reads; an access projection row carries them. */
export type CurrentSessionRecipientSessionRow = Readonly<SessionTranscriptPublicationFields & {
  id: string;
  accountId: string;
  account: Readonly<{ status: string }>;
}>;

type CurrentSessionRecipientParams = Readonly<{
  sessionIds: readonly string[];
  /** Rows of these Sessions this transaction already read (after its Session lock); not read again. */
  sessions?: readonly CurrentSessionRecipientSessionRow[];
  /** Publication fences also cover grants that the pending write can expose. */
  includeUnpublishedGrants?: boolean;
  /** Account reactivation must wait behind a fence for its retained grant. */
  includeInactiveAccounts?: boolean;
}>;

/**
 * Resolve complete current structural recipients for several Sessions in one
 * transaction snapshot. The Session-id map is the batch form of the point
 * resolver below; it does not expose grant/membership topology to callers.
 */
export async function resolveCurrentSessionRecipientAccountIdsBySessionInTx(
  tx: Tx,
  params: CurrentSessionRecipientParams,
): Promise<ReadonlyMap<string, readonly string[]>> {
  return resolveCurrentSessionRecipientsInTx(tx, params);
}

type PostgresRecipientGrantJson = Readonly<{
  principalKind: string;
  accountId: string | null;
  teamId: string | null;
  teamGroupId: string | null;
  effectiveAt: string | null;
}>;

type PostgresRecipientSessionRawRow = Readonly<{
  id: string;
  accountId: string;
  seq: number | string;
  currentStorageState: string;
  acceptedThroughServerSeq: number | string | null;
  materializationPublicationId: string | null;
  materializedThroughSourceAt: bigint | number | string | null;
  publishedThroughServerSeq: number | string | null;
  accountStatus: string;
  grants: readonly PostgresRecipientGrantJson[] | string | null;
}>;

const POSTGRES_RECIPIENT_SESSIONS_AND_GRANTS_SQL = `SELECT
  s."id",
  s."accountId",
  s."seq",
  s."currentStorageState",
  s."acceptedThroughServerSeq",
  s."materializationPublicationId",
  s."materializedThroughSourceAt",
  s."publishedThroughServerSeq",
  CAST(owner_acc."status" AS TEXT) AS "accountStatus",
  CASE WHEN ($3::boolean OR s."currentStorageState" IN ('hosted', 'snapshot_complete')) THEN COALESCE(grant_agg."grants", '[]'::jsonb) ELSE '[]'::jsonb END AS "grants"
FROM "public"."Session" s
INNER JOIN "public"."Account" owner_acc ON owner_acc."id" = s."accountId"
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object(
    'principalKind', g."principalKind",
    'accountId', g."sharedWithUserId",
    'teamId', g."teamId",
    'teamGroupId', g."teamGroupId",
    'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )) AS "grants"
  FROM "public"."SessionShare" g
  LEFT JOIN "public"."Account" ga ON g."principalKind" = 'account' AND ga."id" = g."sharedWithUserId"
  LEFT JOIN "public"."Team" t ON g."principalKind" = 'team' AND t."id" = g."teamId"
  LEFT JOIN "public"."TeamGroup" tg ON g."principalKind" = 'group' AND tg."id" = g."teamGroupId"
  LEFT JOIN "public"."Team" tgt ON g."principalKind" = 'group' AND tgt."id" = tg."teamId"
  WHERE g."sessionId" = s."id"
    AND (
      (g."principalKind" = 'account' AND ($2::boolean OR ga."status" = 'active'))
      OR ($4::boolean AND g."principalKind" = 'team' AND t."archivedAt" IS NULL)
      OR ($4::boolean AND g."principalKind" = 'group' AND tg."archivedAt" IS NULL AND tgt."archivedAt" IS NULL)
    )
) grant_agg ON ($3::boolean OR s."currentStorageState" IN ('hosted', 'snapshot_complete'))
WHERE s."id" = ANY($1::text[])`;

function isPostgresRawTx(tx: Tx): boolean {
  return resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres'
    && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === 'function';
}

function parsePostgresRecipientGrants(
  sessionId: string,
  raw: PostgresRecipientSessionRawRow['grants'],
) {
  const parsed: readonly PostgresRecipientGrantJson[] = raw === null
    ? []
    : typeof raw === 'string'
      ? (JSON.parse(raw) as PostgresRecipientGrantJson[])
      : raw;
  return parsed.map((grant) => ({
    sessionId,
    principalKind: grant.principalKind,
    accountId: grant.accountId,
    teamId: grant.teamId,
    teamGroupId: grant.teamGroupId,
    effectiveAt: grant.effectiveAt === null ? null : new Date(grant.effectiveAt),
  }));
}

function toRecipientSessionRow(row: PostgresRecipientSessionRawRow): CurrentSessionRecipientSessionRow {
  return {
    id: row.id,
    accountId: row.accountId,
    seq: Number(row.seq),
    currentStorageState: row.currentStorageState,
    acceptedThroughServerSeq: row.acceptedThroughServerSeq === null ? null : Number(row.acceptedThroughServerSeq),
    materializationPublicationId: row.materializationPublicationId,
    materializedThroughSourceAt: row.materializedThroughSourceAt === null
      ? null
      : typeof row.materializedThroughSourceAt === 'bigint'
        ? row.materializedThroughSourceAt
        : BigInt(row.materializedThroughSourceAt),
    publishedThroughServerSeq: row.publishedThroughServerSeq === null ? null : Number(row.publishedThroughServerSeq),
    account: { status: row.accountStatus },
  };
}

async function resolveCurrentSessionRecipientsInTx(
  tx: Tx,
  params: CurrentSessionRecipientParams,
  onPublicationRead?: (publication: SessionTranscriptPublicationFields) => void,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const sessionIds = [...new Set(params.sessionIds.filter(Boolean))];
  const recipientsBySessionId = new Map<string, Set<string>>(
    sessionIds.map((sessionId) => [sessionId, new Set<string>()]),
  );
  if (sessionIds.length === 0) return new Map();
  const teamGrants: Array<{ sessionId: string; teamId: string; effectiveAt: Date }> = [];
  const groupGrants: Array<{ sessionId: string; teamGroupId: string; effectiveAt: Date }> = [];
  const usePostgresRaw = isPostgresRawTx(tx);
  const collaborationEnabled = isSessionCollaborationEnabled();
  const includeInactiveAccounts = params.includeInactiveAccounts === true;
  const includeUnpublishedGrants = params.includeUnpublishedGrants === true;

  const collectGrants = (grants: ReadonlyArray<{
    sessionId: string;
    principalKind: string;
    accountId: string | null;
    teamId: string | null;
    teamGroupId: string | null;
    effectiveAt: Date | null;
  }>): void => {
    const projected = projectResourceGrantRows(grants);
    for (const grant of projected.accountGrants) recipientsBySessionId.get(grant.sessionId)?.add(grant.accountId);
    teamGrants.push(...projected.teamGrants.map(grant => ({ sessionId: grant.sessionId, teamId: grant.teamId, effectiveAt: grant.effectiveAt! })));
    groupGrants.push(...projected.groupGrants.map(grant => ({ sessionId: grant.sessionId, teamGroupId: grant.teamGroupId, effectiveAt: grant.effectiveAt! })));
  };

  const knownBySessionId = params.sessions && params.sessions.length > 0
    ? new Map(params.sessions.map((session) => [session.id, session] as const))
    : null;

  // Relation predicates and Prisma offset share the portable bind budget.
  for (const sessionIdChunk of portableQueryChunks({
    values: sessionIds,
    bindingsPerValue: 1,
    fixedBindings: 5,
  })) {
    const known: CurrentSessionRecipientSessionRow[] = [];
    const unread: string[] = [];
    if (knownBySessionId) {
      for (const sessionId of sessionIdChunk) {
        const existing = knownBySessionId.get(sessionId);
        if (existing) known.push(existing);
        else unread.push(sessionId);
      }
    } else {
      unread.push(...sessionIdChunk);
    }
    const shareableSessionIds: string[] = [];

    let usedPostgresRawChunk = false;
    if (usePostgresRaw && unread.length > 0) {
      const rawRows = await tx.$queryRawUnsafe<PostgresRecipientSessionRawRow[]>(
        POSTGRES_RECIPIENT_SESSIONS_AND_GRANTS_SQL,
        unread,
        includeInactiveAccounts,
        includeUnpublishedGrants,
        collaborationEnabled,
      );
      if (Array.isArray(rawRows) && (rawRows.length === 0 || typeof rawRows[0]?.accountStatus === 'string')) {
        usedPostgresRawChunk = true;
        for (const session of known) {
          onPublicationRead?.(session);
          if (includeInactiveAccounts || session.account.status === 'active') {
            recipientsBySessionId.get(session.id)?.add(session.accountId);
          }
          if (includeUnpublishedGrants || isSessionTranscriptShareable(session)) {
            shareableSessionIds.push(session.id);
          }
        }
        const unreadGrants: Array<{
          sessionId: string;
          principalKind: string;
          accountId: string | null;
          teamId: string | null;
          teamGroupId: string | null;
          effectiveAt: Date | null;
        }> = [];
        for (const rawRow of rawRows) {
          const session = toRecipientSessionRow(rawRow);
          onPublicationRead?.(session);
          if (includeInactiveAccounts || session.account.status === 'active') {
            recipientsBySessionId.get(session.id)?.add(session.accountId);
          }
          if (includeUnpublishedGrants || isSessionTranscriptShareable(session)) {
            unreadGrants.push(...parsePostgresRecipientGrants(session.id, rawRow.grants));
          }
        }
        if (unreadGrants.length > 0) {
          collectGrants(unreadGrants);
        }
      }
    }
    if (!usedPostgresRawChunk) {
      const sessions: readonly CurrentSessionRecipientSessionRow[] = unread.length === 0 ? known : [...known, ...await tx.session.findMany({
        where: { id: { in: unread } },
        select: withSessionContentSelect({
          id: true,
          ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
          account: { select: { status: true } },
        }),
      }).then(decodeSessionStoredContent)];
      for (const session of sessions) {
        onPublicationRead?.(session);
        if (includeInactiveAccounts || session.account.status === 'active') {
          recipientsBySessionId.get(session.id)?.add(session.accountId);
        }
        if (includeUnpublishedGrants || isSessionTranscriptShareable(session)) {
          shareableSessionIds.push(session.id);
        }
      }
    }

    if (shareableSessionIds.length > 0) {
      const grants = await tx.sessionGrant.findMany({
        where: { sessionId: { in: shareableSessionIds }, OR: [
          { principalKind: 'account', ...(includeInactiveAccounts ? {} : { account: { status: 'active' as const } }) },
          ...(collaborationEnabled ? [
            { principalKind: 'team', team: { archivedAt: null } },
            { principalKind: 'group', teamGroup: { archivedAt: null, team: { archivedAt: null } } },
          ] : []),
        ] },
        select: { sessionId: true, principalKind: true, accountId: true, teamId: true, teamGroupId: true, effectiveAt: true },
      });
      collectGrants(grants);
    }
  }

  const membershipWhere = (includeGuests: boolean) => {
    const where = buildCurrentSessionAccessMembershipWhere(includeGuests);
    if (params.includeInactiveAccounts) delete where.account;
    return where;
  };
  // The same Team/Group can grant many Sessions. Fetch its current membership
  // once across all Session chunks, then apply each grant's individual horizon.
  const teamMemberships = new Map<string, Array<{ accountId: string; role: TeamRoleV1; sessionAccessStartsAt: Date | null }>>();
  // Membership status, Account status and Prisma OFFSET accompany the role bindings.
  for (const teamIds of portableQueryChunks({ values: [...new Set(teamGrants.map(grant => grant.teamId))],
    bindingsPerValue: 1, fixedBindings: 3 + TEAM_PRINCIPAL_ROLES_V1.length })) {
    const memberships = await tx.teamMembership.findMany({
      where: { teamId: { in: [...teamIds] }, ...membershipWhere(false) },
      select: { teamId: true, accountId: true, role: true, sessionAccessStartsAt: true },
    });
    for (const membership of memberships) {
      const members = teamMemberships.get(membership.teamId) ?? [];
      members.push(membership);
      teamMemberships.set(membership.teamId, members);
    }
  }
  for (const grant of teamGrants) {
    const recipients = recipientsBySessionId.get(grant.sessionId);
    const principal = { kind: 'team' as const, memberships: (teamMemberships.get(grant.teamId) ?? []).map(member => ({
      accountId: member.accountId, role: member.role,
      effective: isGrantAfterMembershipHorizon(grant.effectiveAt, member.sessionAccessStartsAt),
    })) };
    for (const accountId of iterateResourceGrantPrincipalAccountIdsFromFacts(principal)) recipients?.add(accountId);
  }

  const groupMemberships = new Map<string, Array<{ sessionAccessStartsAt: Date | null; teamMembership: { accountId: string } }>>();
  for (const groupIds of portableQueryChunks({ values: [...new Set(groupGrants.map(grant => grant.teamGroupId))],
    bindingsPerValue: 1, fixedBindings: 4 })) {
    const memberships = await tx.teamGroupMembership.findMany({
      where: { teamGroupId: { in: [...groupIds] }, teamMembership: membershipWhere(true) },
      select: { teamGroupId: true, sessionAccessStartsAt: true, teamMembership: { select: { accountId: true } } },
    });
    for (const membership of memberships) {
      const members = groupMemberships.get(membership.teamGroupId) ?? [];
      members.push(membership);
      groupMemberships.set(membership.teamGroupId, members);
    }
  }
  for (const grant of groupGrants) {
    const recipients = recipientsBySessionId.get(grant.sessionId);
    const principal = { kind: 'group' as const, memberships: (groupMemberships.get(grant.teamGroupId) ?? []).map(member => ({
      accountId: member.teamMembership.accountId,
      effective: isGrantAfterMembershipHorizon(grant.effectiveAt, member.sessionAccessStartsAt),
    })) };
    for (const accountId of iterateResourceGrantPrincipalAccountIdsFromFacts(principal)) recipients?.add(accountId);
  }

  const result = new Map<string, readonly string[]>();
  for (const [sessionId, accountIds] of recipientsBySessionId) {
    result.set(sessionId, [...accountIds].sort());
  }
  return result;
}

/** Reuse the publication facts already read by the current audience owner. */
export async function readCurrentSessionPublicationAudienceInTx(
  tx: Tx,
  params: Readonly<{ sessionId: string; session?: CurrentSessionRecipientSessionRow }>,
): Promise<Readonly<{
  publication: SessionTranscriptPublicationFields;
  recipientAccountIds: readonly string[];
}>> {
  // Match the publication policy's fail-closed missing-Session projection.
  let publication: SessionTranscriptPublicationFields = { currentStorageState: 'legacy_external_unknown' };
  const recipients = await resolveCurrentSessionRecipientsInTx(
    tx,
    { sessionIds: [params.sessionId], ...(params.session ? { sessions: [params.session] } : {}) },
    row => { publication = row; },
  );
  return { publication, recipientAccountIds: recipients.get(params.sessionId) ?? [] };
}

/** Access recipients are synchronization targets, never notification interest. */
export async function resolveCurrentSessionRecipientAccountIdsInTx(
  tx: Tx,
  params: Readonly<{ sessionId: string; session?: CurrentSessionRecipientSessionRow }>,
): Promise<string[]> {
  if (!params.sessionId) return [];
  const recipients =
    await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
      sessionIds: [params.sessionId],
      ...(params.session ? { sessions: [params.session] } : {}),
    });
  return [...(recipients.get(params.sessionId) ?? [])];
}

/** The read-only fanout wrapper keeps the complete census in one current transaction. */
export async function resolveCurrentSessionRecipientAccountIds(
  params: Readonly<{ sessionId: string }>,
): Promise<string[]> {
  return inReadSnapshot((tx) =>
    resolveCurrentSessionRecipientAccountIdsInTx(tx, params),
  );
}

/**
 * Resolve the complete current structural audience, including grants whose
 * transcript is not yet publishable. Deletion/access-ended hints use it to
 * retire every retained row, and policy checks use it instead of interpreting
 * stored grant rows as if archived or expired sources were still effective.
 */
export async function resolveSessionGrantedAccountIdsInTx(
  tx: Tx,
  params: Readonly<{ sessionId: string }>,
): Promise<string[]> {
  if (!params.sessionId) return [];
  const where = await buildSessionReadableAccountWhereInTx({
    tx,
    sessionId: params.sessionId,
    includeUnpublishedGrants: true,
  });
  const rows = await tx.account.findMany({
    where,
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((row) => row.id);
}
