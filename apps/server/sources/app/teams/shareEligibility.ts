import type { Tx } from '@/storage/inTx';
import { AccountStatus, RelationshipStatus, TeamMembershipStatus } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveGrantableTeamsForActorInTx } from '@/app/teams/queries';
import { resolveGrantableTeamGroupsForActorInTx } from '@/app/teams/groups/grantableGroups';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { TeamActorContext } from '@/app/teams/actorContext';

/**
 * The one share-eligibility rule for every shareable resource (Sessions, Machines,
 * Artifacts and Projects, Discussions, Saved Secrets, Project Sources): a new share
 * may name a friend, a teammate, or a Team (or one of its Groups) the sharer
 * belongs to. It decides admission of NEW shares only; an existing grant stays
 * editable and removable after the relationship ends, and is never swept.
 */
export type ShareSubject = Readonly<PrincipalRefV1>;

export type ShareSubjectError =
  | 'subject_not_found'
  | 'subject_ineligible'
  | 'owner_grant_invalid'
  | 'self_grant_invalid';

export type ShareSubjectResolution =
  | Readonly<{ ok: true; subject: ShareSubject }>
  | Readonly<{ ok: false; error: ShareSubjectError }>;

export type ShareSubjectValidatedDetails =
  | Readonly<{ kind: 'account'; account: RecipientReadinessRow }>
  | Readonly<{ kind: 'team'; memberAccountIds: readonly string[] }>
  | Readonly<{ kind: 'group'; memberAccountIds: readonly string[] }>;

export type ShareSubjectDetailedResolution =
  | Readonly<{ ok: true; subject: ShareSubject; details: ShareSubjectValidatedDetails }>
  | Readonly<{ ok: false; error: ShareSubjectError }>;

/** Reject Account grant identities that can never be valid, even for an absent-row removal retry. */
export function validateShareAccountSubjectIdentity(
  params: Readonly<{
    actorAccountId: string;
    resourceOwnerAccountId: string;
    subjectAccountId: string;
  }>,
): Extract<
  ShareSubjectError,
  'owner_grant_invalid' | 'self_grant_invalid'
> | null {
  if (params.subjectAccountId === params.resourceOwnerAccountId)
    return 'owner_grant_invalid';
  if (params.subjectAccountId === params.actorAccountId)
    return 'self_grant_invalid';
  return null;
}

/**
 * Resolve a complete Account-subject set with the same decision as the
 * single-subject path, without turning audience size into an N+1 transaction
 * timeout. Results preserve input order and duplicates.
 */
export async function resolveShareAccountSubjectsInTx(
  tx: Tx,
  params: Readonly<{
    actorAccountId: string;
    resourceOwnerAccountId: string;
    subjectAccountIds: readonly string[];
    hasExistingGrant: boolean;
    removingExistingGrant?: boolean;
  }>,
): Promise<readonly ShareSubjectResolution[]> {
  const identityErrors = new Map<string, ShareSubjectError>();
  for (const subjectAccountId of params.subjectAccountIds) {
    const error = validateShareAccountSubjectIdentity({
      actorAccountId: params.actorAccountId,
      resourceOwnerAccountId: params.resourceOwnerAccountId,
      subjectAccountId,
    });
    if (error) identityErrors.set(subjectAccountId, error);
  }
  const candidateIds = [
    ...new Set(
      params.subjectAccountIds.filter((id) => !identityErrors.has(id)),
    ),
  ];
  const accounts = (
    await Promise.all(
      portableQueryChunks({
        values: candidateIds,
        bindingsPerValue: 1,
        fixedBindings: 1,
      }).map((ids) =>
        tx.account.findMany({
          where: { id: { in: [...ids] } },
          select: { id: true, status: true },
        }),
      ),
    )
  ).flat();
  const accountsById = new Map(
    accounts.map((account) => [account.id, account]),
  );
  const activeCandidateIds = accounts
    .filter((account) => account.status === AccountStatus.active)
    .map((account) => account.id);
  const eligibleIds =
    params.removingExistingGrant ||
    params.hasExistingGrant ||
    activeCandidateIds.length === 0
      ? new Set(activeCandidateIds)
      : new Set(
          await readShareEligibleAccountIdsInTx(tx, params.actorAccountId, {
            candidateAccountIds: activeCandidateIds,
          }),
        );

  return params.subjectAccountIds.map((accountId): ShareSubjectResolution => {
    const identityError = identityErrors.get(accountId);
    if (identityError) return { ok: false, error: identityError };
    const account = accountsById.get(accountId);
    if (!account) return { ok: false, error: 'subject_not_found' };
    if (params.removingExistingGrant)
      return { ok: true, subject: { kind: 'account', accountId } };
    if (
      account.status !== AccountStatus.active ||
      !eligibleIds.has(accountId)
    ) {
      return { ok: false, error: 'subject_ineligible' };
    }
    return { ok: true, subject: { kind: 'account', accountId } };
  });
}

/**
 * Resolve the exact Account ids eligible for new shares and collaboration
 * discovery via indexed UserRelationship and TeamMembership reads (zero
 * Account table scans).
 *
 * This is the single canonical owner of the friendship + active non-archived
 * co-Team eligibility rule; callers enforce `AccountStatus.active` at their
 * own Account read boundary. When `candidateAccountIds` is provided, reads are
 * scoped to those candidates and co-member lookups are skipped once every
 * candidate is already satisfied by friendship.
 */
export async function readShareEligibleAccountIdsInTx(
  tx: Tx,
  actorAccountId: string,
  options?: Readonly<{ candidateAccountIds?: readonly string[] }>,
): Promise<readonly string[]> {
  const candidateIds =
    options?.candidateAccountIds === undefined
      ? undefined
      : [
          ...new Set(
            options.candidateAccountIds.filter((id) => id !== actorAccountId),
          ),
        ];
  if (candidateIds !== undefined && candidateIds.length === 0) {
    return [];
  }

  const candidateChunks =
    candidateIds === undefined
      ? undefined
      : portableQueryChunks({
          values: candidateIds,
          bindingsPerValue: 1,
          fixedBindings: 2,
        });

  const [incomingFriends, outgoingFriends, actorMemberships] = await Promise.all([
    candidateChunks === undefined
      ? tx.userRelationship.findMany({
          where: { toUserId: actorAccountId, status: RelationshipStatus.friend },
          select: { fromUserId: true },
        })
      : Promise.all(
          candidateChunks.map((chunk) =>
            tx.userRelationship.findMany({
              where: {
                fromUserId: { in: [...chunk] },
                toUserId: actorAccountId,
                status: RelationshipStatus.friend,
              },
              select: { fromUserId: true },
            }),
          ),
        ).then((chunks) => chunks.flat()),
    candidateChunks === undefined
      ? tx.userRelationship.findMany({
          where: {
            fromUserId: actorAccountId,
            status: RelationshipStatus.friend,
          },
          select: { toUserId: true },
        })
      : Promise.all(
          candidateChunks.map((chunk) =>
            tx.userRelationship.findMany({
              where: {
                fromUserId: actorAccountId,
                toUserId: { in: [...chunk] },
                status: RelationshipStatus.friend,
              },
              select: { toUserId: true },
            }),
          ),
        ).then((chunks) => chunks.flat()),
    tx.teamMembership.findMany({
      where: {
        accountId: actorAccountId,
        status: TeamMembershipStatus.active,
        team: { archivedAt: null },
      },
      select: { teamId: true },
    }),
  ]);

  const eligible = new Set<string>();
  for (const row of incomingFriends) {
    if (row.fromUserId !== actorAccountId) eligible.add(row.fromUserId);
  }
  for (const row of outgoingFriends) {
    if (row.toUserId !== actorAccountId) eligible.add(row.toUserId);
  }

  const teamIds = [...new Set(actorMemberships.map((row) => row.teamId))];
  if (teamIds.length === 0) {
    return [...eligible];
  }

  if (candidateIds === undefined) {
    for (const chunk of portableQueryChunks({
      values: teamIds,
      bindingsPerValue: 1,
      fixedBindings: 2,
    })) {
      const coMembers = await tx.teamMembership.findMany({
        where: {
          teamId: { in: [...chunk] },
          status: TeamMembershipStatus.active,
          accountId: { not: actorAccountId },
        },
        select: { accountId: true },
      });
      for (const row of coMembers) {
        if (row.accountId !== actorAccountId) eligible.add(row.accountId);
      }
    }
    return [...eligible];
  }

  const remainingCandidates = candidateIds.filter((id) => !eligible.has(id));
  if (remainingCandidates.length === 0) {
    return [...eligible];
  }

  for (const teamChunk of portableQueryChunks({
    values: teamIds,
    bindingsPerValue: 2,
    fixedBindings: 2,
  })) {
    for (const candidateChunk of portableQueryChunks({
      values: remainingCandidates,
      bindingsPerValue: 1,
      fixedBindings: 2 + teamChunk.length,
    })) {
      const coMembers = await tx.teamMembership.findMany({
        where: {
          teamId: { in: [...teamChunk] },
          accountId: { in: [...candidateChunk] },
          status: TeamMembershipStatus.active,
        },
        select: { accountId: true },
      });
      for (const row of coMembers) {
        if (row.accountId !== actorAccountId) eligible.add(row.accountId);
      }
    }
  }

  return [...eligible];
}

/**
 * Resolve and validate one grant subject inside the deciding transaction.
 *
 * Eligibility is re-proved here rather than at request admission because a
 * friendship, membership, Team, or Group can disappear between the picker's
 * suggestion and the commit.
 */
export async function resolveShareSubjectInTx(
  tx: Tx,
  params: Readonly<{
    actorAccountId: string;
    resourceOwnerAccountId: string;
    subject: ShareSubject;
    /** An existing grant may be edited or downgraded after discovery eligibility ends. */
    hasExistingGrant: boolean;
    /** Removal remains possible after the existing subject becomes inactive or archived. */
    removingExistingGrant?: boolean;
  }>,
): Promise<ShareSubjectResolution> {
  const [resolved] = await resolveShareSubjectsInTx(tx, {
    ...params,
    subjects: [params.subject],
  });
  return resolved?.eligibility ?? { ok: false, error: 'subject_not_found' };
}

/**
 * Resolve one grant subject inside the deciding transaction and return the
 * already-queried Account readiness row or Team/Group member Account ids.
 */
export async function resolveShareSubjectWithDetailsInTx(
  tx: Tx,
  params: Readonly<{
    actorAccountId: string;
    resourceOwnerAccountId: string;
    subject: ShareSubject;
    hasExistingGrant: boolean;
    removingExistingGrant?: boolean;
  }>,
): Promise<ShareSubjectDetailedResolution> {
  const { subject } = params;
  if (subject.kind === 'account') {
    const identityError = validateShareAccountSubjectIdentity({
      actorAccountId: params.actorAccountId,
      resourceOwnerAccountId: params.resourceOwnerAccountId,
      subjectAccountId: subject.accountId,
    });
    if (identityError) return { ok: false, error: identityError };
    const account = await tx.account.findUnique({
      where: { id: subject.accountId },
      select: { ...RECIPIENT_READINESS_SELECT, status: true },
    });
    if (!account) return { ok: false, error: 'subject_not_found' };
    if (params.removingExistingGrant) {
      return { ok: true, subject, details: { kind: 'account', account } };
    }
    if (account.status !== AccountStatus.active) {
      return { ok: false, error: 'subject_ineligible' };
    }
    if (!params.hasExistingGrant) {
      const eligibleIds = await readShareEligibleAccountIdsInTx(
        tx,
        params.actorAccountId,
        { candidateAccountIds: [subject.accountId] },
      );
      if (!eligibleIds.includes(subject.accountId)) {
        return { ok: false, error: 'subject_ineligible' };
      }
    }
    return { ok: true, subject, details: { kind: 'account', account } };
  }
  const needsDiscovery =
    !params.removingExistingGrant && !params.hasExistingGrant;
  if (subject.kind === 'team') {
    const [team, grantableTeamIds] = await Promise.all([
      tx.team.findUnique({
        where: { id: subject.teamId },
        select: {
          id: true,
          archivedAt: true,
          memberships: { select: { accountId: true } },
        },
      }),
      needsDiscovery
        ? resolveGrantableTeamsForActorInTx(tx, {
            actorAccountId: params.actorAccountId,
            teamIds: [subject.teamId],
          })
        : Promise.resolve(new Set<string>()),
    ]);
    if (!team) return { ok: false, error: 'subject_not_found' };
    if (
      !params.removingExistingGrant &&
      (team.archivedAt !== null ||
        (!params.hasExistingGrant && !grantableTeamIds.has(subject.teamId)))
    ) {
      return { ok: false, error: 'subject_ineligible' };
    }
    return {
      ok: true,
      subject,
      details: {
        kind: 'team',
        memberAccountIds: team.memberships.map((member) => member.accountId),
      },
    };
  }
  const [group, grantableTeamIds] = await Promise.all([
    tx.teamGroup.findUnique({
      where: { id: subject.groupId },
      select: {
        id: true,
        teamId: true,
        archivedAt: true,
        team: { select: { archivedAt: true } },
        memberships: { select: { teamMembership: { select: { accountId: true } } } },
      },
    }),
    needsDiscovery
      ? resolveGrantableTeamsForActorInTx(tx, {
          actorAccountId: params.actorAccountId,
          teamIds: [subject.teamId],
        })
      : Promise.resolve(new Set<string>()),
  ]);
  if (!group || group.teamId !== subject.teamId) {
    return { ok: false, error: 'subject_not_found' };
  }
  if (!params.removingExistingGrant) {
    if (group.archivedAt !== null || group.team.archivedAt !== null) {
      return { ok: false, error: 'subject_ineligible' };
    }
    if (!params.hasExistingGrant) {
      const grantableGroups = await resolveGrantableTeamGroupsForActorInTx(tx, {
        actorAccountId: params.actorAccountId,
        groups: [subject],
        grantableTeamIds,
      });
      if (grantableGroups.get(subject.groupId)?.teamId !== subject.teamId) {
        return { ok: false, error: 'subject_ineligible' };
      }
    }
  }
  return {
    ok: true,
    subject,
    details: {
      kind: 'group',
      memberAccountIds: group.memberships.map(
        (member) => member.teamMembership.accountId,
      ),
    },
  };
}

/** Resolve roster subjects together, retaining the writer's distinct removal verdict. */
export async function resolveShareSubjectsInTx(
  tx: Tx,
  params: Readonly<{
    actorAccountId: string;
    resourceOwnerAccountId: string;
    subjects: readonly ShareSubject[];
    hasExistingGrant: boolean;
    removingExistingGrant?: boolean;
    /** Already admitted in this operation's exact transaction; never retain across requests. */
    actorContexts?: ReadonlyMap<string, TeamActorContext>;
  }>,
): Promise<
  readonly Readonly<{
    eligibility: ShareSubjectResolution;
    removalEligibility: ShareSubjectResolution;
  }>[]
> {
  if (params.subjects.length === 0) return [];
  const accountIds = params.subjects.flatMap((subject) =>
    subject.kind === 'account' ? [subject.accountId] : [],
  );
  const accountResolutions =
    accountIds.length > 0
      ? await resolveShareAccountSubjectsInTx(tx, {
          ...params,
          subjectAccountIds: accountIds,
        })
      : [];
  const accountsById = new Map(
    accountIds.map((id, index) => [id, accountResolutions[index]!]),
  );
  const teamIds = [
    ...new Set(
      params.subjects.flatMap((subject) =>
        subject.kind === 'team' ? [subject.teamId] : [],
      ),
    ),
  ];
  const teamsById = new Map<string, { id: string; archivedAt: Date | null }>();
  const missingTeamIds: string[] = [];
  for (const teamId of teamIds) {
    const context = params.actorContexts?.get(teamId);
    if (
      context &&
      context.actorAccountId === params.actorAccountId &&
      context.team.id === teamId
    ) {
      teamsById.set(teamId, {
        id: context.team.id,
        archivedAt: context.team.archivedAt,
      });
    } else {
      missingTeamIds.push(teamId);
    }
  }
  if (missingTeamIds.length > 0) {
    const teams = (
      await Promise.all(
        portableQueryChunks({
          values: missingTeamIds,
          bindingsPerValue: 1,
          fixedBindings: 1,
        }).map((ids) =>
          tx.team.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, archivedAt: true },
          }),
        ),
      )
    ).flat();
    for (const team of teams) teamsById.set(team.id, team);
  }
  const groupIds = [
    ...new Set(
      params.subjects.flatMap((subject) =>
        subject.kind === 'group' ? [subject.groupId] : [],
      ),
    ),
  ];
  const groups =
    groupIds.length > 0
      ? (
          await Promise.all(
            portableQueryChunks({
              values: groupIds,
              bindingsPerValue: 1,
              fixedBindings: 1,
            }).map((ids) =>
              tx.teamGroup.findMany({
                where: { id: { in: [...ids] } },
                select: {
                  id: true,
                  teamId: true,
                  archivedAt: true,
                  team: { select: { archivedAt: true } },
                },
              }),
            ),
          )
        ).flat()
      : [];
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const needsDiscovery =
    !params.removingExistingGrant && !params.hasExistingGrant;
  const discoveryTeamIds = [
    ...teamIds,
    ...params.subjects.flatMap((subject) =>
      subject.kind === 'group' ? [subject.teamId] : [],
    ),
  ];
  const grantableTeamIds =
    needsDiscovery && discoveryTeamIds.length > 0
      ? await resolveGrantableTeamsForActorInTx(tx, {
          actorAccountId: params.actorAccountId,
          teamIds: discoveryTeamIds,
          actorContexts: params.actorContexts,
        })
      : new Set<string>();
  const groupSubjects = params.subjects.flatMap((subject) =>
    subject.kind === 'group' ? [subject] : [],
  );
  const grantableGroups =
    needsDiscovery && groupSubjects.length > 0
      ? await resolveGrantableTeamGroupsForActorInTx(tx, {
          actorAccountId: params.actorAccountId,
          groups: groupSubjects,
          grantableTeamIds,
        })
      : new Map<string, never>();
  const results: {
    eligibility: ShareSubjectResolution;
    removalEligibility: ShareSubjectResolution;
  }[] = [];
  for (const subject of params.subjects) {
    let eligibility: ShareSubjectResolution;
    if (subject.kind === 'account') {
      eligibility = accountsById.get(subject.accountId) ?? {
        ok: false,
        error: 'subject_not_found',
      };
    } else if (subject.kind === 'team') {
      const team = teamsById.get(subject.teamId);
      if (!team) eligibility = { ok: false, error: 'subject_not_found' };
      else if (params.removingExistingGrant)
        eligibility = { ok: true, subject };
      else if (
        team.archivedAt !== null ||
        (!params.hasExistingGrant && !grantableTeamIds.has(subject.teamId))
      ) {
        eligibility = { ok: false, error: 'subject_ineligible' };
      } else eligibility = { ok: true, subject };
    } else {
      // The Group row owns its parent Team; never trust the caller's claim.
      const group = groupsById.get(subject.groupId);
      if (!group || group.teamId !== subject.teamId)
        eligibility = { ok: false, error: 'subject_not_found' };
      else if (params.removingExistingGrant)
        eligibility = { ok: true, subject };
      else if (
        group.archivedAt !== null ||
        group.team.archivedAt !== null ||
        (!params.hasExistingGrant &&
          grantableGroups.get(subject.groupId)?.teamId !== subject.teamId)
      ) {
        eligibility = { ok: false, error: 'subject_ineligible' };
      } else eligibility = { ok: true, subject };
    }
    // Ineligibility follows existence and identity validation. Removal skips
    // activity/discovery checks, but never missing or invalid identities.
    const removalEligibility: ShareSubjectResolution =
      eligibility.ok || eligibility.error === 'subject_ineligible'
        ? { ok: true, subject }
        : eligibility;
    results.push({ eligibility, removalEligibility });
  }
  return results;
}
