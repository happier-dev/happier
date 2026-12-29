import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { acquireTeamMutationLockInTx } from '@/app/teams/actorContext';
import { resolveTeamMembershipCapabilities } from '@/app/teams/memberships/capabilities';
import { projectCurrentResourceRecipientEnvelope, projectResourceRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import { resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import type { ProjectSourceContentReference } from '@/app/projects/sources/projectSourceContentReferences';
import { artifactRecipientEnvelopeSuite, isPlainArtifactDataKeyBytes } from './artifactStoredContent';
import type { TeamRole } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type AccountCustodyTransition = Readonly<{
    accountId: string;
} & (
    | { teamId: string; nextRole?: TeamRole }
    /** `accountEnds`: the Account is deleted for good. After any other step its person stays, or can come back. */
    | { fence: 'read' | 'account-mutation'; accountEnds?: true }
)>;

type CustodyTransition = AccountCustodyTransition | Readonly<{ teamId: string; directorySourceId: string }>;

/** The refused transition and the items it would strand. Every caller manages those Teams or is the departing keyholder. */
export type TeamArtifactKeyHandoffRefusal = Readonly<{ error: typeof ARTIFACT_KEY_HANDOFF_REQUIRED_V1; items: TeamArtifactCustodyLossV1[] }>;

/** Project the encrypted Team items whose last usable managing wrap this transition withdraws. */
export async function readTeamArtifactCustodyLossInTx(tx: Tx, input: CustodyTransition): Promise<TeamArtifactCustodyLossV1[]> {
    // Candidate departure wraps enter through the recipient index for Account
    // transitions and the Team/source membership relation for directory removal.
    const departing = await tx.artifactKeyEnvelope.findMany({
        where: {
            ...('accountId' in input ? { recipientAccountId: input.accountId } : {
                recipient: { teamMemberships: { some: { teamId: input.teamId, status: 'active',
                    provisionedIdentity: { is: { directorySourceId: input.directorySourceId } } } } },
            }),
            artifact: {
                deletedAt: null,
                teamEncryptionMode: 'e2ee',
                ownerTeamId: 'teamId' in input ? input.teamId : { not: null },
            },
        },
        select: { artifactId: true, recipientAccountId: true, artifact: { select: { ownerTeamId: true } } },
    });
    if (departing.length === 0) return [];
    const departingByTeam = new Map<string, Set<string>>();
    for (const { artifact, recipientAccountId } of departing) {
        if (!artifact.ownerTeamId) continue;
        const accounts = departingByTeam.get(artifact.ownerTeamId) ?? new Set<string>();
        accounts.add(recipientAccountId);
        departingByTeam.set(artifact.ownerTeamId, accounts);
    }
    const teamIds = [...departingByTeam.keys()].sort();
    if ('fence' in input && input.fence === 'account-mutation') {
        for (const teamId of teamIds) await acquireTeamMutationLockInTx(tx, teamId);
    }

    const memberships = (await Promise.all(portableQueryChunks({ values: teamIds, bindingsPerValue: 1 }).map(ids =>
        tx.teamMembership.findMany({
            where: { teamId: { in: [...ids] }, status: 'active', account: { status: 'active' } },
            select: { teamId: true, status: true, role: true, team: { select: { archivedAt: true } },
                account: { select: { ...RECIPIENT_READINESS_SELECT, status: true } } },
        }),
    ))).flat();
    const managers = new Map<string, Map<string, typeof memberships[number]['account']>>();
    for (const membership of memberships) {
        const facts = { role: membership.role, membershipStatus: membership.status,
            accountStatus: membership.account.status, teamArchivedAt: membership.team.archivedAt };
        const capability = resolveTeamMembershipCapabilities(facts);
        if (!capability.manageSettings && !capability.restoreTeam) continue;
        if ('nextRole' in input && input.nextRole !== undefined && membership.account.id === input.accountId) {
            const after = resolveTeamMembershipCapabilities({ ...facts, role: input.nextRole });
            if (after.manageSettings || after.restoreTeam) return [];
        }
        const teamManagers = managers.get(membership.teamId) ?? new Map();
        teamManagers.set(membership.account.id, membership.account);
        managers.set(membership.teamId, teamManagers);
    }
    // Once the Account of a Team's only active person ends, nobody is left to hand its items to.
    const teamsWithOthers = 'accountEnds' in input && input.accountEnds
        ? new Set(memberships.flatMap(({ teamId, account }) => account.id === input.accountId ? [] : [teamId])) : new Set(teamIds);
    const affectedTeams = teamIds.filter(teamId => teamsWithOthers.has(teamId)
        && [...departingByTeam.get(teamId)!].some(accountId => managers.get(teamId)?.has(accountId)));
    if (affectedTeams.length === 0) return [];

    const current = await readCurrentAccountResourceRecipientsInTx(tx, [
        ...new Set(affectedTeams.flatMap(teamId => [...managers.get(teamId)!.keys()])),
    ]);
    const activeTeams = new Set(affectedTeams);
    const affectedIds = [...new Set(departing.flatMap(({ artifactId, artifact, recipientAccountId }) =>
        artifact.ownerTeamId && activeTeams.has(artifact.ownerTeamId) && current.has(recipientAccountId) ? [artifactId] : []))];
    const wraps = (await Promise.all(portableQueryChunks({
        values: affectedIds, bindingsPerValue: 1,
    }).map(ids => tx.artifact.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, kind: true, ownerTeamId: true, dataEncryptionKey: true, provenanceDataEncryptionKey: true,
            keyEnvelopes: { select: { recipientAccountId: true, recipientContentPublicKeyFingerprint: true,
                encryptedDataKey: true, encryptedProvenanceDataKey: true } } },
    })))).flat();
    const loss: TeamArtifactCustodyLossV1[] = [];
    for (const artifact of wraps) {
        if (!artifact.ownerTeamId) continue;
        const teamManagers = managers.get(artifact.ownerTeamId);
        const departingAccounts = departingByTeam.get(artifact.ownerTeamId);
        const suite = artifactRecipientEnvelopeSuite(true, artifact.dataEncryptionKey);
        let departingWrap = false;
        let survivingWrap = false;
        for (const wrap of artifact.keyEnvelopes) {
            const account = teamManagers?.get(wrap.recipientAccountId);
            const recipient = current.get(wrap.recipientAccountId);
            if (!account || !recipient) continue;
            const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
            if (!projectResourceRecipientEnvelope(account, wrap, readiness, recipient, suite)) continue;
            if (artifact.provenanceDataEncryptionKey !== null && (!wrap.encryptedProvenanceDataKey
                || !projectResourceRecipientEnvelope(account, {
                    ...wrap, encryptedDataKey: wrap.encryptedProvenanceDataKey,
                }, readiness, recipient, suite))) continue;
            if (departingAccounts?.has(wrap.recipientAccountId)) departingWrap = true;
            else survivingWrap = true;
            if (survivingWrap) break;
        }
        if (departingWrap && !survivingWrap) {
            loss.push({ teamId: artifact.ownerTeamId, artifactId: artifact.id, kind: decodeArtifactKindV1(artifact.kind).kind });
        }
    }
    return loss;
}

export async function readTeamArtifactCustodyRefusalInTx(tx: Tx, input: AccountCustodyTransition): Promise<TeamArtifactKeyHandoffRefusal | null> {
    const items = await readTeamArtifactCustodyLossInTx(tx, input);
    return items.length > 0 ? { error: ARTIFACT_KEY_HANDOFF_REQUIRED_V1, items } : null;
}

export class TeamArtifactKeyHandoffRequiredError extends Error {
    readonly code = ARTIFACT_KEY_HANDOFF_REQUIRED_V1;

    constructor(readonly items: TeamArtifactCustodyLossV1[]) {
        super(ARTIFACT_KEY_HANDOFF_REQUIRED_V1);
        this.name = 'TeamArtifactKeyHandoffRequiredError';
    }
}

/** Withdraw only the transitioning Account's wraps in the admitted Account mutation. */
export async function withdrawAccountTeamArtifactRecipientsInTx(tx: Tx, accountId: string): Promise<void> {
    const refusal = await readTeamArtifactCustodyRefusalInTx(tx, { accountId, fence: 'account-mutation' });
    if (refusal) throw new TeamArtifactKeyHandoffRequiredError(refusal.items);
    await tx.artifactKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId, artifact: { ownerTeamId: { not: null } } } });
}


/** Account-owned content enters Team custody only along Sources that already use it. */
export async function planAccountDeploymentArtifactCustodyInTx(tx: Tx, accountId: string,
    sources: ReadonlyMap<string, { teamId: string; references: readonly ProjectSourceContentReference[] }>,
) {
    const artifactIds = [...new Set([...sources.values()].flatMap(source => source.references.map(ref => ref.contentArtifactId)))];
    const rows = (await Promise.all(portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 }).map(ids =>
        tx.artifact.findMany({ where: { accountId, id: { in: [...ids] }, deletedAt: null },
            select: { id: true, kind: true, bodyVersion: true, currentBlobId: true, dataEncryptionKey: true,
                provenanceDataEncryptionKey: true, revisions: { select: { bodyVersion: true, blobId: true } },
                keyEnvelopes: { where: { recipientAccountId: { not: accountId } }, select: { recipientAccountId: true,
                    recipientContentPublicKeyFingerprint: true, encryptedDataKey: true, encryptedProvenanceDataKey: true,
                    recipient: { select: RECIPIENT_READINESS_SELECT } } } },
        } as const),
    ))).flat();
    const artifacts = new Map(rows.map(row => [row.id, row]));
    const users = [...new Set(rows.flatMap(row => row.keyEnvelopes.map(wrap => wrap.recipientAccountId)))];
    const current = await readCurrentAccountResourceRecipientsInTx(tx, users);
    const teamIds = [...new Set([...sources.values()].map(({ teamId }) => teamId))];
    const teamsByAccount = new Map<string, Set<string>>();
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const memberships = await tx.teamMembership.findMany({ where: { teamId: { in: [...ids] },
            accountId: { not: accountId }, status: 'active', account: { status: 'active' } },
            select: { accountId: true, teamId: true } });
        for (const member of memberships) {
            const teams = teamsByAccount.get(member.accountId) ?? new Set<string>();
            teams.add(member.teamId);
            teamsByAccount.set(member.accountId, teams);
        }
    }
    const manageableSources = new Map<string, Set<string>>();
    for (const user of users) {
        const teams = teamsByAccount.get(user);
        if (!teams) continue;
        const ids = [...sources].flatMap(([id, source]) => teams.has(source.teamId) ? [id] : []);
        if (!ids.length) continue;
        const admitted = await resolveProjectSourcesAccessInTx(tx, user, ids, {}, { includeDeleted: true });
        manageableSources.set(user, new Set([...admitted].flatMap(([id, access]) => access.ok && access.canManage ? [id] : [])));
    }

    const plain = new Map<string, string>();
    const encrypted = new Map<string, { teamId: string; provenanceKey: Uint8Array<ArrayBuffer> | null;
        bodyVersion: number; promoteInlineHead: boolean }>();
    const revisions = new Map<string, Set<number>>();
    const usedInline = (artifact: typeof rows[number], version: number) => version === artifact.bodyVersion
        ? artifact.currentBlobId === null
        : artifact.revisions.some(revision => revision.bodyVersion === version && revision.blobId === null);
    // Source ids are opaque ASCII identifiers. Use the same ordering on every database.
    for (const sourceId of [...sources.keys()].sort()) {
        const { teamId, references } = sources.get(sourceId)!;
        for (const ref of references) {
            const row = artifacts.get(ref.contentArtifactId);
            if (!row || row.kind !== ref.expectedStoredKind || !usedInline(row, ref.contentBodyVersion)) continue;
            if (!plain.has(row.id) && !encrypted.has(row.id)) {
                if (isPlainArtifactDataKeyBytes(row.dataEncryptionKey)) {
                    plain.set(row.id, teamId);
                } else {
                    const holder = row.keyEnvelopes.find(wrap => {
                        if (!manageableSources.get(wrap.recipientAccountId)?.has(sourceId)) return false;
                        const recipient = current.get(wrap.recipientAccountId);
                        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(wrap.recipient);
                        if (!projectCurrentResourceRecipientEnvelope(wrap.recipient, wrap, readiness, recipient, true)) return false;
                        return row.provenanceDataEncryptionKey === null || (wrap.encryptedProvenanceDataKey !== null
                            && projectCurrentResourceRecipientEnvelope(wrap.recipient,
                                { ...wrap, encryptedDataKey: wrap.encryptedProvenanceDataKey }, readiness, recipient, true) !== null);
                    });
                    if (!holder) continue;
                    encrypted.set(row.id, { teamId, provenanceKey: holder.encryptedProvenanceDataKey
                        ? new Uint8Array(holder.encryptedProvenanceDataKey) : null, bodyVersion: row.bodyVersion,
                        promoteInlineHead: row.currentBlobId !== null });
                }
            }
            revisions.set(row.id, new Set([
                ...(row.currentBlobId === null ? [row.bodyVersion] : []),
                ...row.revisions.flatMap(revision => revision.blobId === null ? [revision.bodyVersion] : []),
            ]));
        }
    }
    return { plain, encrypted, revisions };
}
