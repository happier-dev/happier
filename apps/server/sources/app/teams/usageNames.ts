import { parsePrivateLabelStoredV1, projectPrivateLabelForRecipientV1, serializePrivateLabelStoredV1,
    type PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { TeamErrorCodeV1 } from '@happier-dev/protocol/teams';
import { TEAM_USAGE_NAME_LISTS_V1, type TeamSharedUsageNamesV1, type TeamUsageNamesV1,
    type TeamUsageNamesWriteV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';

import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeBinding } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { db } from '@/storage/db';
import { TeamRole } from '@/storage/enums.generated';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { acquireTeamMutationLockInTx, type TeamOperationAuthenticationContext } from './actorContext';
import { admitTeamLabelsForHumanWriteInTx } from './groups/privateLabels';
import { eligibleTeams } from './labelEnvelopes';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from './memberships/effectiveMembership';
import { acquireTeamMutationAccountAdmissionInTx } from './memberships/sessionAccessEffects';
import { publishTeamReadersChangedInTx } from './teamChanges';
import { admitSharedUsageReaderInTx, projectSharing, readOwnMembershipInTx, readSharedUsageKeys, SHARES_USAGE_NAMES_WHERE, SHARING_SELECT,
    startOfUtcDay, type TeamUsageActor } from './usageSharing';

/**
 * The names behind shared usage: two private labels on the sharing membership.
 *
 * Only the member's own App writes them, so for an encrypted Account the Home
 * keeps bytes it can't read. `usageSharing.ts` deletes them with the choice
 * that covered them. A changed audience is repaired by the same write.
 */
type Denied = Readonly<{ ok: false; error: TeamErrorCodeV1 }>;

/** Who may open a member's names beside the member: those who may read the shared usage. */
async function readManagerAccountIdsInTx(tx: Tx, teamId: string): Promise<string[]> {
    return (await tx.teamMembership.findMany({
        where: { teamId, role: { in: [TeamRole.owner, TeamRole.admin] }, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE }, select: { accountId: true },
    })).map(row => row.accountId);
}

/** For the member who prepares a write; the write checks the same people again under the Team lock. */
export async function readOwnTeamUsageNamesAudienceInTx(tx: Tx, input: TeamUsageActor): Promise<readonly string[] | null> {
    const own = await readOwnMembershipInTx(tx, input);
    return own.ok && own.viewRoster ? await readManagerAccountIdsInTx(tx, input.teamId) : null;
}

function projectNames(serialized: string | null, recipientAccountId: string): PrivateLabelReadV1 | null {
    if (serialized === null) return null;
    const parsed = parsePrivateLabelStoredV1(serialized);
    return parsed.kind === 'current' ? projectPrivateLabelForRecipientV1({ stored: parsed.stored, recipientAccountId }) : null;
}

/** The member's own lists and the keys they must cover: those the Team can see, over the longest period a page can ask for. */
export async function readOwnTeamUsageNames(
    input: TeamUsageActor & Readonly<{ isReaderClosed: () => boolean }>,
): Promise<Readonly<{ ok: true; names: TeamUsageNamesV1 }> | Denied> {
    const own = await inReadSnapshot(async tx => {
        const membership = await readOwnMembershipInTx(tx, input);
        return membership.ok ? { ...membership, stored: await tx.teamMembership.findUniqueOrThrow({
            where: { id: membership.id }, select: { usageProjectNames: true, usageSessionTitles: true } }) } : membership;
    });
    if (!own.ok) return own;
    const lists = TEAM_USAGE_NAME_LISTS_V1[own.sharing.level];
    const names = { membershipId: own.id, sharing: own.sharing };
    if (lists.length === 0) return { ok: true, names };
    const keys = await readSharedUsageKeys(input.actorAccountId, own.sharing, lists, input.isReaderClosed);
    const versions: Record<string, number> = {};
    if (lists.includes('sessions')) {
        for (const ids of portableQueryChunks({ values: keys.sessions, bindingsPerValue: 1, fixedBindings: 1 })) {
            for (const session of await db.session.findMany({ where: { accountId: input.actorAccountId, id: { in: [...ids] } },
                select: { id: true, metadataVersion: true } })) versions[session.id] = session.metadataVersion;
        }
    }
    return { ok: true, names: { ...names,
        projects: { label: projectNames(own.stored.usageProjectNames, input.actorAccountId), keys: keys.projects },
        ...(lists.includes('sessions') ? { sessions: { label: projectNames(own.stored.usageSessionTitles, input.actorAccountId), versions } } : {}),
    } };
}

export async function writeOwnTeamUsageNamesInTx(
    tx: Tx, input: TeamUsageActor & Pick<TeamUsageNamesWriteV1, 'sharing' | 'projects' | 'sessions'>,
): Promise<Readonly<{ ok: true }> | Denied> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, {
        teamId: input.teamId, accountIds: [input.actorAccountId], discussions: 'unchanged',
    });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const own = await readOwnMembershipInTx(tx, input);
    if (!own.ok) return own;
    // Written for another choice, perhaps one withdrawn since: it must not bring names back.
    if (own.sharing.level !== input.sharing.level || own.sharing.includeOutside !== input.sharing.includeOutside) {
        return { ok: false, error: 'team_conflict' };
    }
    const lists = TEAM_USAGE_NAME_LISTS_V1[own.sharing.level];
    if (lists.length === 0 || lists.includes('sessions') !== (input.sessions !== undefined)) return { ok: false, error: 'invalid_team_input' };
    const managers = await readManagerAccountIdsInTx(tx, input.teamId);
    const admitted = await admitTeamLabelsForHumanWriteInTx(tx, { authorAccountId: input.actorAccountId,
        audience: { accountIds: managers }, labels: [input.projects, ...(input.sessions ? [input.sessions] : [])] });
    // The owners and admins or their keys changed since the App read them; it reads again and seals anew.
    if (admitted === 'invalid_recipients') return { ok: false, error: 'team_conflict' };
    if (admitted !== 'ready') return { ok: false, error: 'invalid_team_input' };
    await tx.teamMembership.update({ where: { id: own.id }, select: { id: true }, data: {
        usageProjectNames: serializePrivateLabelStoredV1(input.projects),
        usageSessionTitles: input.sessions ? serializePrivateLabelStoredV1(input.sessions) : null,
        usageNamesAt: new Date(),
    } });
    // An open Team usage page shows the names; nobody else can see that they changed.
    await publishTeamReadersChangedInTx(tx, { teamId: input.teamId, accountIds: managers });
    return { ok: true };
}

/**
 * The Teams for which this member's App must write names again: never written under the current choice, not since the
 * last finished day became visible, or sealed for other people or keys than today's. Both lists are sealed together,
 * so the short one answers for both.
 */
export async function readTeamsOwedUsageNamesInTx(
    tx: Tx, actorAccountId: string, authentication?: TeamOperationAuthenticationContext,
): Promise<string[]> {
    const memberships = await tx.teamMembership.findMany({
        where: { accountId: actorAccountId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...SHARES_USAGE_NAMES_WHERE },
        select: { teamId: true, usageNamesAt: true, usageProjectNames: true },
    });
    if (memberships.length === 0) return [];
    const eligible = new Set(await eligibleTeams(tx, actorAccountId, authentication, memberships.map(row => row.teamId)));
    const today = startOfUtcDay(Date.now());
    const owed: string[] = [];
    for (const { teamId, usageNamesAt, usageProjectNames } of memberships) {
        if (!eligible.has(teamId)) continue;
        if (usageNamesAt === null || usageNamesAt.getTime() < today || !(await isSealedForCurrentReadersInTx(tx, {
            teamId, actorAccountId, serialized: usageProjectNames }))) owed.push(teamId);
    }
    return owed;
}

async function isSealedForCurrentReadersInTx(
    tx: Tx, input: Readonly<{ teamId: string; actorAccountId: string; serialized: string | null }>,
): Promise<boolean> {
    const parsed = input.serialized === null ? null : parsePrivateLabelStoredV1(input.serialized);
    if (parsed?.kind !== 'current') return false;
    if (parsed.stored.content.t === 'plain') return true;
    const sealed = new Map(parsed.stored.recipients.map(({ accountId, envelope }) => [accountId, envelope.recipientContentPublicKeyFingerprint]));
    const readers = await readExplicitResourceRecipientAccountsInTx(tx, [input.actorAccountId, ...await readManagerAccountIdsInTx(tx, input.teamId)]);
    const readerIds = new Set(readers.map(reader => reader.id));
    return [...sealed.keys()].every(accountId => readerIds.has(accountId)) && readers.every(reader => {
        const binding = readResourceRecipientEnvelopeBinding(reader);
        return binding === null || sealed.get(reader.id) === binding.fingerprint;
    });
}

/** What the Team's owners and admins open beside the numbers; Session titles for one member at a time. */
export async function readSharedTeamUsageNamesInTx(
    tx: Tx, input: TeamUsageActor & Readonly<{ accountId?: string }>,
): Promise<Readonly<{ ok: true; names: TeamSharedUsageNamesV1 }> | Denied> {
    const admitted = await admitSharedUsageReaderInTx(tx, input);
    if (!admitted.ok) return admitted;
    const memberships = await tx.teamMembership.findMany({
        where: { teamId: input.teamId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...SHARES_USAGE_NAMES_WHERE,
            ...(input.accountId === undefined ? {} : { accountId: input.accountId }) },
        select: { id: true, accountId: true, usageProjectNames: true, usageSessionTitles: input.accountId !== undefined, ...SHARING_SELECT },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { ok: true, names: { members: memberships.map(row => ({
        accountId: row.accountId, membershipId: row.id, projects: projectNames(row.usageProjectNames, input.actorAccountId),
        ...(input.accountId !== undefined && TEAM_USAGE_NAME_LISTS_V1[projectSharing(row).level].includes('sessions')
            ? { sessions: projectNames(row.usageSessionTitles, input.actorAccountId) } : {}),
    })) } };
}
