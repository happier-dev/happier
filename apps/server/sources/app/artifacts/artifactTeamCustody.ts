import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { acquireTeamMutationLockInTx } from '@/app/teams/actorContext';
import { resolveTeamMembershipCapabilities } from '@/app/teams/memberships/capabilities';
import { projectCurrentResourceRecipientEnvelope, projectResourceRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import { resolveProjectSourcesAccessInTx, type ProjectSourceAccessResult } from '@/app/projects/sources/projectSourceService';
import type { ProjectSourceContentReference } from '@/app/projects/sources/projectSourceContentReferences';
import { artifactRecipientEnvelopeSuite, isPlainArtifactDataKeyBytes } from './artifactStoredContent';
import type { TeamRole } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { lockArtifactWriteRowsInTx, resolveArtifactAudiencesInTx } from './artifactAccessService';
import { publishArtifactRetirementInTx } from './artifactWriteService';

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

/** Project the encrypted Team items this transition would leave without a usable holder. */
export async function readTeamArtifactCustodyLossInTx(tx: Tx, input: CustodyTransition): Promise<TeamArtifactCustodyLossV1[]> {
    const permanentEnd = 'accountEnds' in input && input.accountEnds === true;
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
            select: { teamId: true, accountId: true, status: true, role: true, team: { select: { archivedAt: true } } },
        }),
    ))).flat();
    const holdersByTeam = new Map<string, Map<string, boolean>>();
    for (const membership of memberships) {
        const facts = { role: membership.role, membershipStatus: membership.status,
            accountStatus: 'active' as const, teamArchivedAt: membership.team.archivedAt };
        const capability = resolveTeamMembershipCapabilities(facts);
        if (!permanentEnd && !capability.manageSettings && !capability.restoreTeam) continue;
        if ('nextRole' in input && input.nextRole !== undefined && membership.accountId === input.accountId) {
            const after = resolveTeamMembershipCapabilities({ ...facts, role: input.nextRole });
            if (after.manageSettings || after.restoreTeam) return [];
        }
        const holders = holdersByTeam.get(membership.teamId) ?? new Map();
        holders.set(membership.accountId, !permanentEnd || capability.manageSettings);
        holdersByTeam.set(membership.teamId, holders);
    }
    // A continuing Team may have direct grantees, including a departing grantee.
    const teamsWithOthers = permanentEnd
        ? new Set(memberships.flatMap(({ teamId, accountId }) => accountId === input.accountId ? [] : [teamId])) : new Set(teamIds);
    const affectedIds = [...new Set(departing.flatMap(({ artifactId, artifact, recipientAccountId }) =>
        artifact.ownerTeamId && teamsWithOthers.has(artifact.ownerTeamId)
            && (permanentEnd || holdersByTeam.get(artifact.ownerTeamId)?.has(recipientAccountId)) ? [artifactId] : []))];
    if (affectedIds.length === 0) return [];
    // A concurrent sharing write and permanent erasure settle under the same Artifact lock.
    if (permanentEnd && input.fence === 'account-mutation') {
        await lockArtifactWriteRowsInTx(tx, affectedIds);
    }
    const wraps = (await Promise.all(portableQueryChunks({
        values: affectedIds, bindingsPerValue: 1, fixedBindings: 1,
    }).map(ids => tx.artifact.findMany({
        where: { id: { in: [...ids] }, deletedAt: null, teamEncryptionMode: 'e2ee' },
        select: { id: true, kind: true, ownerTeamId: true, dataEncryptionKey: true, provenanceDataEncryptionKey: true,
            keyEnvelopes: { select: { recipientAccountId: true, recipientContentPublicKeyFingerprint: true,
                encryptedDataKey: true, encryptedProvenanceDataKey: true,
                recipient: { select: { ...RECIPIENT_READINESS_SELECT, status: true } } } } },
    })))).flat();

    // A wrap alone does not give a nonmember access. Use the same grant audience as ordinary Artifact reads.
    const externalCandidates = permanentEnd ? wraps.flatMap(({ id, ownerTeamId, keyEnvelopes }) => {
        if (!ownerTeamId) return [];
        const members = holdersByTeam.get(ownerTeamId);
        return keyEnvelopes.some(wrap => wrap.recipient.status === 'active' && !members?.has(wrap.recipientAccountId)) ? [id] : [];
    }) : [];
    const audiences = externalCandidates.length > 0 ? await resolveArtifactAudiencesInTx(tx, externalCandidates) : undefined;
    const candidates = wraps.map(artifact => {
        const members = artifact.ownerTeamId ? holdersByTeam.get(artifact.ownerTeamId) : undefined;
        const audience = audiences?.get(artifact.id);
        const recipients = artifact.keyEnvelopes.filter(wrap => wrap.recipient.status === 'active'
            && (members?.has(wrap.recipientAccountId) || audience?.includes(wrap.recipientAccountId)));
        return { artifact, members, recipients };
    });
    const current = await readCurrentAccountResourceRecipientsInTx(tx,
        [...new Set(candidates.flatMap(({ recipients }) => recipients.map(wrap => wrap.recipientAccountId)))]);
    const loss: TeamArtifactCustodyLossV1[] = [];
    for (const { artifact, members, recipients } of candidates) {
        if (!artifact.ownerTeamId) continue;
        const departingAccounts = departingByTeam.get(artifact.ownerTeamId);
        const suite = artifactRecipientEnvelopeSuite(true, artifact.dataEncryptionKey);
        let departingWrap = false;
        let survivingWrap = false;
        for (const wrap of recipients) {
            const account = wrap.recipient;
            const recipient = current.get(wrap.recipientAccountId);
            if (!recipient) continue;
            const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
            if (!projectResourceRecipientEnvelope(account, wrap, readiness, recipient, suite)) continue;
            if (members?.get(wrap.recipientAccountId) && artifact.provenanceDataEncryptionKey !== null
                && (!wrap.encryptedProvenanceDataKey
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

/** Hand already-retired ciphertext to the Account's existing row and file cleanup. */
export async function retireTeamArtifactsForAccountErasureInTx(
    tx: Tx, accountId: string, losses: readonly TeamArtifactCustodyLossV1[],
): Promise<void> {
    if (!losses.length) return;
    const ids = losses.map(({ artifactId }) => artifactId);
    const audiences = await resolveArtifactAudiencesInTx(tx, ids);
    const deletedAt = await readTransactionDatabaseTime(tx);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1 })) {
        const rows = await tx.artifact.findMany({ where: { id: { in: [...chunk] } },
            select: { id: true, ownerTeamId: true, bodyVersion: true } });
        for (const row of rows) {
            const recipients = await markAccountsChanged(tx, { accountIds: (audiences.get(row.id) ?? []).filter(id => id !== accountId),
                kind: 'artifact', entityId: row.id });
            await tx.artifact.update({ where: { id: row.id, ownerTeamId: row.ownerTeamId, deletedAt: null, teamEncryptionMode: 'e2ee' },
                data: { accountId, ownerTeamId: null, teamEncryptionMode: null, deletedAt } });
            await publishArtifactRetirementInTx(tx, { artifactId: row.id, bodyVersion: row.bodyVersion, recipients });
        }
    }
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
    const sourceAccessByRecipient = new Map<string, ReadonlyMap<string, ProjectSourceAccessResult>>();
    for (const user of users) {
        const teams = teamsByAccount.get(user);
        if (!teams) continue;
        const ids = [...sources].flatMap(([id, source]) => teams.has(source.teamId) ? [id] : []);
        if (!ids.length) continue;
        sourceAccessByRecipient.set(user, await resolveProjectSourcesAccessInTx(tx, user, ids, {}, { includeDeleted: true }));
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
                        const access = sourceAccessByRecipient.get(wrap.recipientAccountId)?.get(sourceId);
                        if (!access?.ok) return false;
                        const recipient = current.get(wrap.recipientAccountId);
                        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(wrap.recipient);
                        if (!projectCurrentResourceRecipientEnvelope(wrap.recipient, wrap, readiness, recipient, true)) return false;
                        return row.provenanceDataEncryptionKey === null || (access.canManage && wrap.encryptedProvenanceDataKey !== null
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
