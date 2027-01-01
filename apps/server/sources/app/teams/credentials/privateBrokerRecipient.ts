import {
    BrokerPermissionWithdrawalReceiptV1Schema,
    computeBrokerPermissionDigestV1,
    createBrokerPermissionSigningInputV1,
    createBrokerPermissionWithdrawalReceiptSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerConnectedAccountCredentialV1Schema, createBrokerEntrySigningInputV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { verifyBrokerOwnerSignatureV1, type SignedBrokerSignerChangeV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    TeamCredentialBrokerPermissionStoredV1Schema,
    type TeamCredentialBrokerPermissionStoredV1,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import {
    plainBrokerSigningDirectoryAccountSelect, projectCurrentPlainBrokerSigningKeyFromAccount,
} from '@/app/encryption/plainBrokerSigningDirectory';
import { db } from '@/storage/db';
import { resolveTeamCredentialEntitlementInTx } from './resourceAccess';
import { readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { decodeTeamCredentialRecipientMaterial, encodeTeamCredentialRecipientMaterial } from './recipientMaterialStorage';
import type { TeamCredentialRecipientMaterialBatchItemInput, TeamCredentialRecipientMaterialUpsertResult } from './recipientMaterial';
import type { TeamCredentialEntitlementDecision } from './resourceAccess';
import { projectTeamCredentialBrokerAccountSource } from './sourceResolution';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { resolveTeamCredentialResourceSourceInTx } from './resourceSourceResolver';

export const teamCredentialBrokerRecipientKeySelect = {
    ...plainBrokerSigningDirectoryAccountSelect, pqSigningPublicKey: true,
} as const;

export function readTeamCredentialBrokerRecipientKey(account: Readonly<{
    status: string; encryptionMode: string; pqSigningPublicKey: Uint8Array | null; plainBrokerSigningPublicKey: Uint8Array | null;
}>) {
    const { encryptionMode: recipientMode } = account;
    if (account.status !== 'active' || (recipientMode !== 'plain' && recipientMode !== 'e2ee')) return null;
    const key = recipientMode === 'plain' ? projectCurrentPlainBrokerSigningKeyFromAccount(account) : account.pqSigningPublicKey;
    if (key?.length !== ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) return null;
    return {
        recipientMode,
        signingPublicKey: encodeBase64(key, 'base64url'),
        fingerprint: computeCanonicalDomainSeparatedDigest('happier:team-credential-broker-recipient:v1', [key]),
    };
}

function readLegacyBrokerPermissionOwnerKey(account: Readonly<{
    encryptionMode: string; pqSigningPublicKey: Uint8Array | null;
}>): string | null {
    const { encryptionMode, pqSigningPublicKey: key } = account;
    return (encryptionMode === 'plain' || encryptionMode === 'e2ee') && key?.length === ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES
        ? encodeBase64(key, 'base64url') : null;
}

export function readStoredTeamCredentialBrokerPermission(row: Readonly<{
    resourceId: string; recipientAccountId: string; sourceMemberKey: string; recipientMode: string; storedMaterial: Uint8Array;
}>): TeamCredentialBrokerPermissionStoredV1 | null {
    if (row.recipientMode !== 'plain' && row.recipientMode !== 'e2ee') return null;
    const stored = decodeTeamCredentialRecipientMaterial({ ...row, recipientMode: row.recipientMode }, row.storedMaterial);
    return stored.ok && stored.stored.t === 'broker_permission' ? stored.stored : null;
}

export function readActiveTeamCredentialBrokerPermission(
    row: Parameters<typeof readStoredTeamCredentialBrokerPermission>[0] | null,
) {
    const stored = row ? readStoredTeamCredentialBrokerPermission(row) : null;
    return stored && !stored.ending ? stored : null;
}

export function readTeamCredentialBrokerPermissionForSource(
    row: (Parameters<typeof readStoredTeamCredentialBrokerPermission>[0] & { sourceVersion: string }) | null,
    source: NonNullable<ReturnType<typeof projectTeamCredentialBrokerAccountSource>>,
) {
    const stored = readActiveTeamCredentialBrokerPermission(row);
    if (!row || !stored) return { status: 'missing' as const };
    // A replacement typed value retires the entry this grant signed for.
    // Other Broker sources can carry a standing grant through a reconnect.
    if (source.permissionVersionBound && row.sourceVersion !== source.sourceVersion) {
        return { status: 'share_again_required' as const };
    }
    return { status: 'ready' as const, stored };
}

async function readPlainBrokerPermissionOwnerInTx(tx: Tx, input: Readonly<{
    accountId: string;
    homeId: string;
    ref: Parameters<typeof readQualifiedConnectedServiceCredential>[0]['ref'];
}>) {
    const source = await readQualifiedConnectedServiceCredential({ accountId: input.accountId, ref: input.ref, tx });
    if (source.status !== 'resolved' || source.credential.content.t !== 'plain') return null;
    const credential = BrokerConnectedAccountCredentialV1Schema.safeParse(source.credential.content.v);
    if (!credential.success) return null;
    const { entry, signature } = credential.data.signedEntry;
    if (entry.accountId !== input.accountId || entry.homeId !== input.homeId || 'savedSecret' in entry.ref
        || !sameQualifiedConnectedAccountRef(entry.ref, input.ref)
        || !await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))) return null;
    return { signingPublicKey: entry.ownerSigningPublicKey, entryDigest: credential.data.entryDigest, brokerId: entry.brokerId };
}

export async function writeTeamCredentialBrokerPermissionsInTx(tx: Tx, input: Readonly<{
    homeId: string;
    resource: { id: string; teamId: string; custodianAccountId: string; revision: number };
    source: NonNullable<ReturnType<typeof projectTeamCredentialBrokerAccountSource>>;
    ref: Parameters<typeof readQualifiedConnectedServiceCredential>[0]['ref'];
    items: readonly TeamCredentialRecipientMaterialBatchItemInput[];
    entitlements: ReadonlyMap<string, TeamCredentialEntitlementDecision>;
}>): Promise<readonly TeamCredentialRecipientMaterialUpsertResult[]> {
    const { resource, source } = input;
    const recipients = input.items.filter(item => input.entitlements.get(item.recipientAccountId)?.ok);
    const recipientIds = [...new Set(recipients.map(item => item.recipientAccountId))];
    const accounts = await tx.account.findMany({
        where: { id: { in: [...new Set([resource.custodianAccountId, ...recipientIds])] } },
        select: { id: true, ...teamCredentialBrokerRecipientKeySelect },
    });
    const accountsById = new Map(accounts.map(account => [account.id, readTeamCredentialBrokerRecipientKey(account)]));
    const ownerAccount = accounts.find(account => account.id === resource.custodianAccountId);
    const plainOwner = ownerAccount?.encryptionMode === 'plain' ? await readPlainBrokerPermissionOwnerInTx(tx, {
        accountId: resource.custodianAccountId, homeId: input.homeId, ref: input.ref,
    }) : null;
    // An entry keeps the key it was signed with. After a signer change, the owner signs with the key in the directory.
    const ownerSigningPublicKeys = new Set((ownerAccount?.encryptionMode === 'plain'
        ? plainOwner ? [plainOwner.signingPublicKey, accountsById.get(resource.custodianAccountId)?.signingPublicKey] : []
        : ownerAccount?.encryptionMode === 'e2ee' ? [readLegacyBrokerPermissionOwnerKey(ownerAccount)] : []).flatMap(key => key ?? []));
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: resource.id, sourceMemberKey: source.sourceMemberKey, recipientAccountId: { in: recipientIds } },
    });
    const previousByAccount = new Map(rows.map(row => [row.recipientAccountId, row]));
    const results: TeamCredentialRecipientMaterialUpsertResult[] = [];
    const seen = new Set<string>();
    for (const item of input.items) {
        const recipientAccountId = item.recipientAccountId;
        const key = { resourceId: resource.id, sourceMemberKey: source.sourceMemberKey, recipientAccountId };
        const entitlement = input.entitlements.get(recipientAccountId);
        const recipient = accountsById.get(recipientAccountId);
        const candidate = TeamCredentialBrokerPermissionStoredV1Schema.safeParse(item.stored);
        if (item.expectedResourceRevision !== resource.revision) {
            results.push({ ok: false, reason: 'resource_changed' });
            continue;
        }
        if (!entitlement?.ok || !entitlement.mayBroker) {
            results.push({ ok: false, reason: entitlement?.ok === false && entitlement.reason === 'team_seat_required'
                ? 'team_seat_required' : 'access_removed' });
            continue;
        }
        if (!ownerSigningPublicKeys.size || !recipient || recipient.fingerprint !== item.recipientContentPublicKeyFingerprint
            || recipient.recipientMode !== item.recipientMode) {
            results.push({ ok: false, reason: 'recipient_binding_changed' });
            continue;
        }
        if (!candidate.success || candidate.data.ending || candidate.data.ownerSigningPublicKey !== undefined || item.sourceMemberKey !== source.sourceMemberKey || item.sourceVersion !== source.sourceVersion
            || seen.has(recipientAccountId)) {
            results.push({ ok: false, reason: 'invalid_material' });
            continue;
        }
        seen.add(recipientAccountId);
        const { permission, signature } = candidate.data;
        const { subject, replaces } = permission;
        const ownerSigningPublicKey = await findOwnerSigningKey(ownerSigningPublicKeys, permission, signature);
        if (subject.kind !== 'person' || subject.resourceId !== resource.id || subject.teamId !== resource.teamId
            || subject.accountId !== recipientAccountId || subject.signingPublicKey !== recipient.signingPublicKey
            || permission.ownerAccountId !== resource.custodianAccountId || permission.homeId !== input.homeId
            || permission.entries.length !== 1
            || (plainOwner !== null && (plainOwner.brokerId !== permission.brokerId
                || plainOwner.entryDigest !== permission.entries[0]?.entryDigest))
            || !ownerSigningPublicKey) {
            results.push({ ok: false, reason: 'invalid_material' });
            continue;
        }
        const previous = previousByAccount.get(recipientAccountId);
        const storedPrevious = previous && readStoredTeamCredentialBrokerPermission(previous);
        if (storedPrevious?.ending) {
            results.push({ ok: false, reason: 'material_changed' });
            continue;
        }
        const previousPermission = storedPrevious?.permission;
        const same = previousPermission && previousPermission.permissionId === permission.permissionId
            && computeBrokerPermissionDigestV1(previousPermission) === computeBrokerPermissionDigestV1(permission);
        const changesKey = previousPermission?.subject.kind === 'person'
            && previousPermission.subject.signingPublicKey !== subject.signingPublicKey;
        if (!same && ((previous?.sourceVersion ?? null) !== item.expectedStoredSourceVersion || (changesKey && !replaces))) {
            results.push({ ok: false, reason: 'material_changed' });
            continue;
        }
        if (!same || previous?.sourceVersion !== source.sourceVersion) {
            const material = {
                sourceVersion: source.sourceVersion,
                recipientMode: recipient.recipientMode,
                recipientContentPublicKeyFingerprint: recipient.fingerprint,
                storedMaterial: encodeTeamCredentialRecipientMaterial(key, {
                    ...candidate.data, ...(plainOwner ? { ownerSigningPublicKey } : {}),
                }),
            };
            await tx.teamCredentialRecipientMaterial.upsert({
                where: { resourceId_recipientAccountId_sourceMemberKey: key },
                create: { ...key, ...material },
                update: material,
            });
        }
        results.push({ ok: true, ...key, sourceVersion: source.sourceVersion, changed: !same || previous?.sourceVersion !== source.sourceVersion });
    }
    return results;
}

async function findOwnerSigningKey(keys: Iterable<string>, permission: TeamCredentialBrokerPermissionStoredV1['permission'], signature: string) {
    for (const key of keys) {
        if (await verifyBrokerOwnerSignatureV1(key, signature, createBrokerPermissionSigningInputV1(permission))) return key;
    }
    return undefined;
}

/**
 * The owner's next key takes over. A confirmed permission gets its new signature. The others keep the key they were signed with,
 * so the member's App still accepts them and shows the Broker's own reason.
 */
export async function carryTeamBrokerPermissionsInTx(tx: Tx, { statement, confirmations }: SignedBrokerSignerChangeV1): Promise<void> {
    const { accountId, signingPublicKey, nextSigningPublicKey } = statement;
    const confirmed = new Set(statement.confirmed);
    const signatures = new Map(confirmations.map(({ permissionDigest, signature }) => [permissionDigest, signature]));
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resource: { custodianAccountId: accountId } }, select: brokerPermissionWithdrawalRowSelect,
    });
    for (const row of rows) {
        const stored = readActiveTeamCredentialBrokerPermission(row);
        if (!stored || stored.permission.ownerAccountId !== accountId
            || (stored.ownerSigningPublicKey !== undefined && stored.ownerSigningPublicKey !== signingPublicKey)) continue;
        const digest = computeBrokerPermissionDigestV1(stored.permission);
        const signature = confirmed.has(digest) ? signatures.get(digest) : undefined;
        const moved = signature !== undefined && await findOwnerSigningKey([nextSigningPublicKey], stored.permission, signature)
            ? { signature, ownerSigningPublicKey: nextSigningPublicKey } : { ownerSigningPublicKey: signingPublicKey };
        await tx.teamCredentialRecipientMaterial.update({ where: { id: row.id }, select: { id: true },
            data: { storedMaterial: encodeTeamCredentialRecipientMaterial(row, { ...stored, ...moved }) } });
    }
}

export async function readTeamCredentialBrokerPermissionInTx(tx: Tx, input: Readonly<{
    teamId: string; resourceId: string; accountId: string;
}>) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { teamId: true, custodianAccountId: true, enabled: true, sourceBindingJson: true,
            custodianAccount: { select: { encryptionMode: true, pqSigningPublicKey: true } } },
    });
    if (!resource?.enabled || resource.teamId !== input.teamId) return null;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || source.data.kind !== 'connected_account') return null;
    const resolution = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId, source: source.data,
    });
    const brokerSource = projectTeamCredentialBrokerAccountSource(resolution);
    if (!brokerSource) return null;
    const row = await tx.teamCredentialRecipientMaterial.findUnique({
        where: { resourceId_recipientAccountId_sourceMemberKey: {
            resourceId: input.resourceId, recipientAccountId: input.accountId, sourceMemberKey: brokerSource.sourceMemberKey,
        } },
    });
    const permission = readTeamCredentialBrokerPermissionForSource(row, brokerSource);
    if (permission.status === 'share_again_required') return permission.status;
    if (permission.status === 'missing') {
        if (row) return null;
        const requester = await tx.account.findUnique({
            where: { id: input.accountId, status: 'active', encryptionMode: 'plain' }, select: { id: true },
        });
        if (!requester) return null;
        const entitlement = await resolveTeamCredentialEntitlementInTx(tx, {
            resourceId: input.resourceId, accountId: input.accountId,
        });
        return entitlement.ok && entitlement.mayBroker ? 'broker_signer_unavailable' as const : null;
    }
    const { ownerSigningPublicKey: pinnedOwnerKey, ...signedPermission } = permission.stored;
    const ownerSigningPublicKey = pinnedOwnerKey ?? readLegacyBrokerPermissionOwnerKey(resource.custodianAccount);
    return ownerSigningPublicKey ? {
        account: source.data.target.account, ownerSigningPublicKey, stored: signedPermission,
    } : null;
}

export const brokerPermissionWithdrawalRowSelect = {
    id: true, resourceId: true, recipientAccountId: true, sourceMemberKey: true,
    sourceVersion: true, recipientMode: true, storedMaterial: true,
} as const;

export type TeamCredentialBrokerWithdrawalRow = Readonly<{
    id: string; resourceId: string; recipientAccountId: string; sourceMemberKey: string;
    sourceVersion: string; recipientMode: string; storedMaterial: Uint8Array;
}>;

export async function beginTeamCredentialBrokerWithdrawalInTx(
    tx: Tx, row: TeamCredentialBrokerWithdrawalRow, stored: TeamCredentialBrokerPermissionStoredV1,
) {
    if (stored.ending) return row;
    const updated = await tx.teamCredentialRecipientMaterial.update({
        where: { id: row.id },
        data: { storedMaterial: encodeTeamCredentialRecipientMaterial(row, { ...stored, ending: true }) },
        select: brokerPermissionWithdrawalRowSelect,
    });
    return updated;
}

export async function finishTeamCredentialBrokerWithdrawal(
    row: TeamCredentialBrokerWithdrawalRow, actorAccountId: string, signal: AbortSignal,
): Promise<boolean> {
    const stored = readStoredTeamCredentialBrokerPermission(row);
    if (!stored?.ending || stored.permission.subject.kind !== 'person') return false;
    const { subject, homeId, brokerId, permissionId, ownerAccountId, receiptPublicKey } = stored.permission;
    const permissionDigest = computeBrokerPermissionDigestV1(stored.permission);
    const result = await submitPrivateBrokerRequestWithStatus(BROKER_WITHDRAW_PERMISSION_PATH_V1, {
        kind: 'team',
        request: { v: 1, homeId, brokerId, permissionId, permissionDigest, ownerAccountId,
            teamId: subject.teamId, memberAccountId: subject.accountId, actorAccountId },
    }, BrokerPermissionWithdrawalReceiptV1Schema, signal);
    const refusal = ActionExecuteFailureSchema.safeParse(result.body);
    const alreadyAbsent = result.status === 404 && refusal.success && refusal.data.errorCode === 'broker_permission_not_found';
    if (!alreadyAbsent) {
        const parsed = BrokerPermissionWithdrawalReceiptV1Schema.safeParse(result.body);
        if (!parsed.success) return false;
        const { receiptSignature, ...receipt } = parsed.data;
        if (receipt.homeId !== homeId || receipt.brokerId !== brokerId || receipt.permissionId !== permissionId
            || receipt.permissionDigest !== permissionDigest
            || !await verifyBrokerOwnerSignatureV1(receiptPublicKey, receiptSignature,
                createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt))) return false;
    }
    await db.teamCredentialRecipientMaterial.deleteMany({
        where: { id: row.id, sourceVersion: row.sourceVersion, storedMaterial: Buffer.from(row.storedMaterial) },
    });
    return true;
}

export async function removeTeamCredentialRecipientRowsInTx(
    tx: Tx,
    rows: readonly TeamCredentialBrokerWithdrawalRow[],
    broker: Readonly<{ kind: 'preserve' } | { kind: 'end'; actorAccountId?: string }>,
): Promise<void> {
    const directIds = [];
    const ending: Array<{ row: TeamCredentialBrokerWithdrawalRow; actor: string }> = [];
    for (const row of rows) {
        const stored = readStoredTeamCredentialBrokerPermission(row);
        if (!stored) directIds.push(row.id);
        else if (broker.kind === 'end') {
            ending.push({
                row: await beginTeamCredentialBrokerWithdrawalInTx(tx, row, stored),
                actor: broker.actorAccountId ?? stored.permission.ownerAccountId,
            });
        }
    }
    for (const ids of portableQueryChunks({ values: directIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        await tx.teamCredentialRecipientMaterial.deleteMany({ where: { id: { in: [...ids] } } });
    }
    if (!ending.length) return;
    afterTx(tx, async () => {
        const results = await Promise.allSettled(ending.map(({ row, actor }) =>
            finishTeamCredentialBrokerWithdrawal(row, actor, new AbortController().signal)));
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    });
}

export async function endTeamBrokerPermissionsInTx(tx: Tx, teamId: string, actorAccountId: string): Promise<void> {
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resource: { teamId } }, select: brokerPermissionWithdrawalRowSelect,
    });
    const brokerRows = rows.filter(row => readStoredTeamCredentialBrokerPermission(row) !== null);
    await removeTeamCredentialRecipientRowsInTx(tx, brokerRows, { kind: 'end', actorAccountId });
}
