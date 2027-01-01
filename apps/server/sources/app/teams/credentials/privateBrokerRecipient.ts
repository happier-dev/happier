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
import type { DeploymentHostedCredentialPinV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { admitHostedDeploymentCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { db } from '@/storage/db';
import {
    resolveTeamCredentialEntitlementForResourceInTx, resolveTeamCredentialEntitlementInTx,
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
} from './resourceAccess';
import { readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { decodeTeamCredentialRecipientMaterial, encodeTeamCredentialRecipientMaterial } from './recipientMaterialStorage';
import type { TeamCredentialRecipientMaterialBatchItemInput, TeamCredentialRecipientMaterialUpsertResult } from './recipientMaterial';
import type { TeamCredentialEntitlementDecision } from './resourceAccess';
import { projectTeamCredentialBrokerPersonSource } from './sourceResolution';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { resolveTeamCredentialResourceSourceInTx } from './resourceSourceResolver';

export const teamCredentialBrokerRecipientKeySelect = {
    ...plainBrokerSigningDirectoryAccountSelect, pqSigningPublicKey: true,
} as const;

export function readTeamCredentialBrokerRecipientKey(account: Readonly<{
    status: string; encryptionMode: string; pqSigningPublicKey: Uint8Array | null; plainBrokerSigningPublicKey: Uint8Array | null;
}>): {
    recipientMode: TeamCredentialRecipientMaterialBatchItemInput['recipientMode'];
    signingPublicKey: string;
    fingerprint: string;
} | null {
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
    source: NonNullable<ReturnType<typeof projectTeamCredentialBrokerPersonSource>>,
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
    source: NonNullable<ReturnType<typeof projectTeamCredentialBrokerPersonSource>>;
    binding: Extract<TeamCredentialSourceBindingV1, { kind: 'connected_account' | 'saved_secret' }>;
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
    const binding = input.binding;
    const savedPin = binding.kind === 'saved_secret' ? source.sourceVersion : null;
    const plainOwner = ownerAccount?.encryptionMode !== 'plain' ? null
        : binding.kind === 'saved_secret' && 'pin' in source ? source.pin.plainOwner
        : binding.kind === 'connected_account' ? await readPlainBrokerPermissionOwnerInTx(tx, {
            accountId: resource.custodianAccountId, homeId: input.homeId, ref: binding.target.account,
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
            || (binding.kind === 'saved_secret'
                ? subject.savedSecret?.resourceId !== binding.resourceId || subject.savedSecret.resourceRevision !== binding.resourceRevision
                    || permission.entries[0]?.entryDigest !== savedPin || 'computerStart' in permission
                    || (ownerAccount?.encryptionMode === 'plain' ? subject.savedSecret.name.content.t !== 'plain'
                        : subject.savedSecret.name.content.t !== 'encrypted')
                : subject.savedSecret !== undefined)
            || (plainOwner !== null && (plainOwner.brokerId !== permission.brokerId
                || ('homeId' in plainOwner && plainOwner.homeId !== permission.homeId)
                || ('entryDigest' in plainOwner && plainOwner.entryDigest !== permission.entries[0]?.entryDigest)))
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
        select: { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, sourceBindingJson: true,
            custodianAccount: { select: { status: true, encryptionMode: true, pqSigningPublicKey: true } } },
    });
    if (!resource?.enabled || resource.teamId !== input.teamId) return null;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || (source.data.kind !== 'connected_account' && source.data.kind !== 'saved_secret')) return null;
    const resolution = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId, source: source.data,
    });
    const brokerSource = projectTeamCredentialBrokerPersonSource(resolution);
    if (!brokerSource) return null;
    if (source.data.kind === 'saved_secret') {
        const entitlement = await resolveTeamCredentialEntitlementForResourceInTx(tx, { resource, accountId: input.accountId });
        if (!entitlement.ok || !entitlement.mayBroker) return null;
        const admitted = await readSavedSecretTeamPermissionInTx(tx, {
            teamId: input.teamId, resourceId: input.resourceId, accountId: input.accountId,
            custodianAccountId: resource.custodianAccountId, source: source.data, resolution,
        });
        if (!admitted.ok) return admitted.errorCode === 'broker_signer_unavailable'
            || admitted.errorCode === 'share_again_required' ? admitted.errorCode : null;
        return { kind: 'saved_secret' as const, ownerSigningPublicKey: admitted.ownerSigningPublicKey, stored: admitted.stored };
    }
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

async function readSavedSecretTeamPermissionInTx(tx: Tx, input: Readonly<{
    teamId: string; resourceId: string; accountId: string; custodianAccountId: string; homeId?: string;
    source: Extract<TeamCredentialSourceBindingV1, { kind: 'saved_secret' }>;
    resolution: Awaited<ReturnType<typeof resolveTeamCredentialResourceSourceInTx>>;
}>) {
    const resolution = input.resolution;
    if (resolution.status !== 'current' || resolution.requestPolicyCurrentness.kind !== 'saved_secret' || !resolution.usageSourceMemberKey) {
        return { ok: false as const, errorCode: 'broker_credential_replaced' as const };
    }
    const pin = resolution.requestPolicyCurrentness.pin;
    const key = { resourceId: input.resourceId, recipientAccountId: input.accountId, sourceMemberKey: resolution.usageSourceMemberKey };
    const row = await tx.teamCredentialRecipientMaterial.findUnique({ where: { resourceId_recipientAccountId_sourceMemberKey: key } });
    const active = readActiveTeamCredentialBrokerPermission(row);
    if (row && !active) return { ok: false as const, errorCode: 'broker_credential_withdrawn' as const };
    const accounts = await tx.account.findMany({
        where: { id: { in: [input.accountId, input.custodianAccountId] } },
        select: { id: true, ...teamCredentialBrokerRecipientKeySelect },
    });
    const recipientAccount = accounts.find(account => account.id === input.accountId);
    const owner = accounts.find(account => account.id === input.custodianAccountId);
    const recipient = recipientAccount && readTeamCredentialBrokerRecipientKey(recipientAccount);
    if (!recipient) return { ok: false as const, errorCode: 'broker_signer_unavailable' as const };
    // The standing consent for background signing lives in the sharer's private Account record.
    if (!row || !active) return { ok: false as const, errorCode: 'share_again_required' as const };
    const { ownerSigningPublicKey: pinnedOwnerKey, ...stored } = active;
    const { permission, signature } = stored;
    const { subject } = permission;
    if (recipient.fingerprint !== row.recipientContentPublicKeyFingerprint
        || recipient.recipientMode !== row.recipientMode || subject.kind !== 'person'
        || subject.accountId !== input.accountId || subject.signingPublicKey !== recipient.signingPublicKey) {
        return { ok: false as const, errorCode: 'share_again_required' as const };
    }
    const ownerSigningPublicKey = owner?.status !== 'active' ? null : pinnedOwnerKey ?? (
        owner.encryptionMode === 'plain' ? pin.plainOwner?.signingPublicKey : readLegacyBrokerPermissionOwnerKey(owner)
    );
    if (!ownerSigningPublicKey
        || subject.teamId !== input.teamId || subject.resourceId !== input.resourceId
        || permission.ownerAccountId !== input.custodianAccountId
        || (input.homeId !== undefined && permission.homeId !== input.homeId)
        || (pin.plainOwner && (permission.homeId !== pin.plainOwner.homeId || permission.brokerId !== pin.plainOwner.brokerId))
        || subject.savedSecret?.resourceId !== input.source.resourceId || subject.savedSecret.resourceRevision !== input.source.resourceRevision
        || permission.entries.length !== 1 || permission.entries[0]?.entryDigest !== pin.entryDigest || row.sourceVersion !== pin.entryDigest
        || !await verifyBrokerOwnerSignatureV1(ownerSigningPublicKey, signature, createBrokerPermissionSigningInputV1(permission))) {
        return { ok: false as const, errorCode: 'broker_credential_replaced' as const };
    }
    return { ok: true as const, ownerSigningPublicKey, stored, entryDigest: pin.entryDigest };
}

export async function readHostedDeploymentCredentialUseInTx(tx: Tx, input: Readonly<{
    homeId: string;
    requesterAccountId: string;
    authentication: Partial<TeamOperationAuthenticationContext>;
    environment: { id: string; owner: ProjectSourceOwnerV1 };
    credential: ReturnType<typeof DeploymentHostedCredentialPinV1Schema.parse>;
}>) {
    const { credential, environment, requesterAccountId } = input;
    const resourceId = credential.teamCredentialResourceId;
    async function admitOwn() {
        const own = await admitHostedDeploymentCredentialPinInTx(tx, requesterAccountId, credential, input.authentication);
        if (!own) return { ok: false as const, errorCode: 'broker_credential_owner_required' as const };
        if ('error' in own) return { ok: false as const, errorCode: own.error };
        return { ok: true as const, kind: 'own' as const, ...own };
    }
    if (resourceId === undefined) return admitOwn();
    if (environment.owner.kind !== 'team') return { ok: false as const, errorCode: 'deployment_access_denied' as const };
    const { teamId } = environment.owner;
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: resourceId }, select: { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, sourceBindingJson: true },
    });
    if (!resource) return { ok: false as const, errorCode: 'broker_credential_withdrawn' as const };
    if (resource.teamId !== teamId) return { ok: false as const, errorCode: 'deployment_access_denied' as const };
    const entitlement = await resolveTeamCredentialEntitlementForResourceInTx(tx, { resource, accountId: requesterAccountId });
    if (!entitlement.ok) return {
        ok: false as const, errorCode: entitlement.reason === 'disabled' ? 'broker_credential_withdrawn' as const : entitlement.reason,
    };
    if (!entitlement.mayBroker) return { ok: false as const, errorCode: 'access_removed' as const };
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || source.data.kind !== 'saved_secret' || source.data.resourceId !== credential.resourceId
        || source.data.resourceRevision !== credential.resourceRevision) {
        return { ok: false as const, errorCode: 'broker_credential_replaced' as const };
    }
    if (resource.custodianAccountId === requesterAccountId) return admitOwn();
    const decision = await readSavedSecretTeamPermissionInTx(tx, {
        homeId: input.homeId, teamId, resourceId, accountId: requesterAccountId, custodianAccountId: resource.custodianAccountId,
        source: source.data, resolution: await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: resource.custodianAccountId, source: source.data,
        }),
    });
    if (!decision.ok) return decision;
    const { permission } = decision.stored;
    return {
        ok: true as const, kind: 'shared' as const, custody: 'broker' as const, entryDigest: decision.entryDigest,
        ownerAccountId: permission.ownerAccountId, teamId, teamCredentialResourceId: resourceId,
        permission: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) },
    };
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
