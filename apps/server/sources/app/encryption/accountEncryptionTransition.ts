import { clearScopedWorkflowOriginReportsInTx } from "@/app/workflows/scopedWorkflowOriginReportGrantStorage";
import { withdrawAccountFilteredVersionClosesInTx } from '@/app/automations/deploymentVersionCloseOccurrence';
import { withdrawHostedEscrowArmsInTx } from '@/app/automations/automationArmingGrant';
import { cancelAccountPendingDeploymentsInTx } from '@/app/deployments/deploymentPendingService';
import {
    deriveAccountEncryptionCurrentnessFromRow,
    type AccountEncryptionCurrentness,
    type AccountEncryptionInconsistencyReason,
    type VerifiedAccountContentKeyBinding,
} from "@/app/encryption/accountContentKeyAdmission";
import {
    resolveEffectiveAccountEncryptionModeFromAccountRow,
} from "@/app/encryption/accountEncryptionMode";
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import { parseAccountPasswordCredentialV1, type AccountPasswordCredentialV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { isE2eePasswordCredentialBoundToAccount } from "@/app/auth/password/e2eePasswordCredentialAccountBinding";
import {
    acquireAccountSessionOwnerMetadataFenceInTx,
    AccountSessionOwnerMetadataFenceAccountNotFoundError,
    type AccountAdmissionIntent,
} from "@/app/encryption/accountSessionOwnerMetadataFence";
import type { Tx } from "@/storage/inTx";
import { publishAccountEncryptionCurrentnessAfterTx, publishSessionRecipientReadinessAfterTx } from './accountEncryptionCurrentness';
import { withdrawAccountTeamArtifactRecipientsInTx } from '@/app/artifacts/artifactTeamCustody';
import { clearTeamUsageNamesOfAccountInTx } from '@/app/teams/usageSharing';

type AccountEncryptionTransitionFenceFailure =
    | Readonly<{ status: "account_not_found" }>
    | Readonly<{
        status: "account_inconsistent";
        reason: AccountEncryptionInconsistencyReason;
    }>;

type FencedAccountCurrentness = Readonly<{
    version: number;
    accountScopedWriteV2At: number | null;
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
    signingKeyFingerprint: string | null;
    contentKeyFingerprint: string | null;
    currentness: Readonly<AccountEncryptionCurrentness>;
}>;

export type ReadyAccountEncryptionTransitionFence = Readonly<{
    status: "ready";
    account: FencedAccountCurrentness;
    assertOwner(tx: Tx, accountId: string): void;
}>;
export type AccountEncryptionTransitionFenceResult = AccountEncryptionTransitionFenceFailure | ReadyAccountEncryptionTransitionFence;
type AccountEncryptionTransitionFenceWithSettingsVersionResult = AccountEncryptionTransitionFenceFailure
    | (ReadyAccountEncryptionTransitionFence & Readonly<{ account: Readonly<{ settingsVersion: number }> }>);
export type AccountEncryptionTransitionFenceWithSettingsResult = AccountEncryptionTransitionFenceFailure
    | (ReadyAccountEncryptionTransitionFence & Readonly<{ account: Readonly<{ settings: string | null; settingsVersion: number; tokenEpoch: number; status: AccountStatusV1; remoteAlertPolicy: unknown }> }>);

export function acquireAccountEncryptionTransitionFenceInTx(
    tx: Tx,
    accountId: string,
    intent: AccountAdmissionIntent,
    options: Readonly<{ includeSettings: true }>,
): Promise<AccountEncryptionTransitionFenceWithSettingsResult>;
export function acquireAccountEncryptionTransitionFenceInTx(
    tx: Tx,
    accountId: string,
    intent: AccountAdmissionIntent,
    options: Readonly<{ includeSettingsVersion: true }>,
): Promise<AccountEncryptionTransitionFenceWithSettingsVersionResult>;
export function acquireAccountEncryptionTransitionFenceInTx(
    tx: Tx,
    accountId: string,
    intent: AccountAdmissionIntent,
    options?: Readonly<{ includeSettings: false }>,
): Promise<AccountEncryptionTransitionFenceResult>;
export async function acquireAccountEncryptionTransitionFenceInTx(
    tx: Tx,
    accountId: string,
    intent: AccountAdmissionIntent,
    options?: Readonly<{ includeSettings?: boolean; includeSettingsVersion?: boolean }>,
): Promise<AccountEncryptionTransitionFenceResult | AccountEncryptionTransitionFenceWithSettingsResult> {
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, intent);
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) {
            return { status: "account_not_found" };
        }
        throw error;
    }
    const currentnessSelect = {
        publicKey: true, seq: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
        accountScopedWriteV2At: true,
    } as const;
    const settingsAccount = options?.includeSettings
        ? await tx.account.findUnique({ where: { id: accountId }, select: { ...currentnessSelect, settings: true, settingsVersion: true, tokenEpoch: true, status: true, remoteAlertPolicy: true } })
        : undefined;
    const account = settingsAccount !== undefined
        ? settingsAccount
        : options?.includeSettingsVersion
            ? await tx.account.findUnique({ where: { id: accountId }, select: { ...currentnessSelect, settingsVersion: true } })
            : await tx.account.findUnique({ where: { id: accountId }, select: currentnessSelect });
    if (!account) {
        return { status: "account_not_found" };
    }
    const currentness =
        deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status === "inconsistent") {
        return {
            status: "account_inconsistent",
            reason: currentness.reason,
        };
    }

    return {
        status: "ready",
        assertOwner(ownerTx, ownerAccountId) {
            if (ownerTx !== tx || ownerAccountId !== accountId) {
                throw new Error("Account encryption transition fence belongs to another transaction or Account");
            }
        },
        account: {
            version: account.seq,
            accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null,
            publicKey: account.publicKey,
            encryptionMode: account.encryptionMode,
            contentPublicKey: account.contentPublicKey,
            contentPublicKeySig: account.contentPublicKeySig,
            ...deriveAccountEncryptionMigrationKeyFingerprints(account),
            ...(settingsAccount ? {
                settings: settingsAccount.settings,
                settingsVersion: settingsAccount.settingsVersion,
                tokenEpoch: settingsAccount.tokenEpoch,
                status: settingsAccount.status,
                remoteAlertPolicy: settingsAccount.remoteAlertPolicy,
            } : "settingsVersion" in account ? { settingsVersion: account.settingsVersion } : {}),
            currentness: currentness.currentness,
        },
    };
}

export function deriveAccountEncryptionMigrationKeyFingerprints(
    account: Readonly<{
        publicKey: string | null;
        contentPublicKey: Uint8Array | null;
    }>,
): Readonly<{
    signingKeyFingerprint: string | null;
    contentKeyFingerprint: string | null;
}> {
    const signingPublicKey =
        typeof account.publicKey === "string"
        && account.publicKey.length === 64
        && /^[0-9a-f]+$/iu.test(account.publicKey)
            ? new Uint8Array(Buffer.from(account.publicKey, "hex"))
            : null;
    return {
        signingKeyFingerprint:
            signingPublicKey
                ? computeAccountEncryptionMigrateKeyFingerprintV1(
                    signingPublicKey,
                )
                : null,
        contentKeyFingerprint:
            account.contentPublicKey
                ? computeAccountEncryptionMigrateKeyFingerprintV1(
                    account.contentPublicKey,
                )
                : null,
    };
}

export async function applyAccountEncryptionTransitionInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        expectedVersion: number;
        toMode: "plain" | "e2ee";
        retainedPlainItemCommentIds?: ReadonlySet<string>;
        accountPublicKeyHex?: string;
        /** The person's sealed choice to turn encryption off. Turning it on again removes the stored one. */
        encryptionOffStatement?: string;
        /** Digests the person kept, when a signer change travels with this switch. */
        confirmedBrokerPermissions?: ReadonlySet<string>;
        passwordCredential?: Readonly<{
            expectedRevision: number;
            credential: AccountPasswordCredentialV1;
        }>;
        contentKey:
            | Readonly<{ kind: "preserve" }>
            | Readonly<{
                kind: "migration_replace";
                binding: VerifiedAccountContentKeyBinding;
            }>;
    }>,
): Promise<Readonly<{
    mode: "plain" | "e2ee";
    version: number;
    updatedAt: number;
}>> {
    const source = await tx.account.findUniqueOrThrow({
        where: { id: params.accountId },
        select: { encryptionMode: true, publicKey: true, AccountPasswordCredential: true },
    });
    const sourceMode = resolveEffectiveAccountEncryptionModeFromAccountRow(source);
    if (sourceMode.status === "inconsistent") {
        throw new Error("account_encryption_inconsistent");
    }
    if (sourceMode.mode === 'e2ee' && params.toMode === 'plain') {
        await withdrawAccountTeamArtifactRecipientsInTx(tx, params.accountId);
    }
    if (sourceMode.mode !== params.toMode) await clearTeamUsageNamesOfAccountInTx(tx, params.accountId);
    // Every ingress must leave independently owned Discussions in the target mode.
    // The Discussion migration can admit item comments that stay plaintext for their readers.
    const discussionModeMismatch = { ownerAccountId: params.accountId, encryptionMode: { not: params.toMode } };
    const retainedPlainItemCommentIds = params.retainedPlainItemCommentIds;
    const incompleteDiscussions = retainedPlainItemCommentIds?.size
        ? (await tx.discussion.findMany({ where: discussionModeMismatch, select: { id: true } }))
            .some(({ id }) => !retainedPlainItemCommentIds.has(id))
        : await tx.discussion.count({ where: discussionModeMismatch }) > 0;
    if (incompleteDiscussions) {
        throw new Error("discussion_encryption_transition_incomplete");
    }
    const currentCredential = source.AccountPasswordCredential;
    const replacement = params.passwordCredential;
    if (currentCredential) {
        const parsedCurrent = parseAccountPasswordCredentialV1(sourceMode.mode, currentCredential.credential);
        if (!parsedCurrent.ok || (parsedCurrent.mode === "e2ee"
            && !isE2eePasswordCredentialBoundToAccount(parsedCurrent.credential, source.publicKey))) {
            throw new Error("password_credential_inconsistent");
        }
        if (sourceMode.mode !== params.toMode && !replacement) {
            throw new Error("password_credential_transition_required");
        }
    }
    if (replacement) {
        if (!currentCredential || currentCredential.revision !== replacement.expectedRevision) {
            throw new Error("password_credential_revision_conflict");
        }
        const target = parseAccountPasswordCredentialV1(params.toMode, replacement.credential);
        if (!target.ok) throw new Error("password_credential_inconsistent");
        if (target.mode === "e2ee"
            && !isE2eePasswordCredentialBoundToAccount(
                target.credential,
                params.accountPublicKeyHex ?? source.publicKey,
            )) {
            throw new Error("password_credential_signing_key_mismatch");
        }
        const credentialMutation = await tx.accountPasswordCredential.updateMany({
            where: { accountId: params.accountId, revision: replacement.expectedRevision },
            data: { credential: target.credential, revision: { increment: 1 } },
        });
        if (credentialMutation.count !== 1) throw new Error("password_credential_revision_conflict");
    }
    const mutation = await tx.account.updateMany({
        where: {
            id: params.accountId,
            seq: params.expectedVersion,
            status: "active",
        },
        data: {
            encryptionMode: params.toMode,
            encryptionModeUpdatedAt: new Date(),
            encryptionOffStatement: params.toMode === "plain" ? params.encryptionOffStatement ?? null : null,
            // The next time encryption is turned off, that device makes a new key.
            ...(params.toMode === "e2ee" ? { plainBrokerSigningPublicKey: null } : {}),
            updatedAt: new Date(),
            ...(params.accountPublicKeyHex
                ? { publicKey: params.accountPublicKeyHex }
                : {}),
            ...(params.contentKey.kind === "migration_replace"
                ? {
                    contentPublicKey:
                        params.contentKey.binding.contentPublicKey,
                    contentPublicKeySig:
                        params.contentKey.binding
                            .contentPublicKeySignature,
                }
                : {}),
        },
    });
    if (mutation.count !== 1) {
        throw new Error(
            "Account encryption transition lost its Account currentness fence",
        );
    }
    if (sourceMode.mode === 'plain' && params.toMode === 'e2ee') {
        await withdrawAccountFilteredVersionClosesInTx(tx, params.accountId);
    }
    if (sourceMode.mode !== params.toMode) {
        await clearScopedWorkflowOriginReportsInTx(tx, { session: { accountId: params.accountId } });
        // Lookup equality belongs to the source mode; retaining a Plain tag after conversion would expose its identity.
        await tx.automationRun.updateMany({
            where: { accountId: params.accountId, repositoryWorkflowLookupKey: { not: null } },
            data: { repositoryWorkflowLookupKey: null },
        });
        // Missed trigger evidence is optional. Only retain evidence in the mode in which it was admitted.
        await tx.automationTriggerDisposition.updateMany({
            where: { automation: { accountId: params.accountId }, missedIssueEvidenceEnvelope: { not: null } },
            data: { missedIssueEvidenceEnvelope: null },
        });
        await cancelAccountPendingDeploymentsInTx(tx, params.accountId);
        await withdrawHostedEscrowArmsInTx(tx, params.accountId, new Date(), 'account_change', params.confirmedBrokerPermissions);
    }
    const updated = await tx.account.findUniqueOrThrow({
        where: { id: params.accountId },
        select: {
            seq: true,
            encryptionMode: true,
            encryptionModeUpdatedAt: true,
        },
    });
    const mode =
        resolveEffectiveAccountEncryptionModeFromAccountRow(updated);
    if (mode.status === "inconsistent") {
        throw new Error(
            "Account encryption transition wrote an invalid persisted mode",
        );
    }
    await publishAccountEncryptionCurrentnessAfterTx(tx, params.accountId);
    if (sourceMode.mode !== mode.mode) {
        publishSessionRecipientReadinessAfterTx(tx, params.accountId);
    }
    return {
        mode: mode.mode,
        version: updated.seq,
        updatedAt: updated.encryptionModeUpdatedAt.getTime(),
    };
}
