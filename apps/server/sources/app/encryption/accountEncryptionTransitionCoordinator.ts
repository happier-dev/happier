import { type AccountEncryptionMigrateCollectionRowReplacement } from '@happier-dev/protocol/account/encryptionMigrate';
import { type VerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import type { SignedBrokerSignerChangeV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { type AccountPasswordCredentialV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { readSavedSecretAuthorizedAccountIdsInTx } from "@/app/account/savedSecrets/savedSecretRecipientAudience";
import { readCollectionSharingAudienceInTx } from '@/app/plugins/data/collections/sharingStorage';

import { assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { resolveArtifactAudiencesInTx } from "@/app/artifacts/artifactAccessService";
import { resolveDiscussionAudiencesInTx } from "@/app/discussions/access";
import { resolveTaskAudiencesInTx, taskRowsWhere } from '@/app/todos/taskGrantStorageAdapter';
import { readMachineAudienceAccountIdsForMachinesInTx } from "@/app/machines/machineRecipientWork";
import { readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { getWorkflowPublicationAudienceInTx } from "@/app/workflows/workflowPublicationAudience";
import { assertAccountActive } from "@/app/auth/accountStatus";
import {
    acquireAccountEncryptionTransitionFenceInTx,
    applyAccountEncryptionTransitionInTx,
    type AccountEncryptionTransitionFenceWithSettingsResult,
    type ReadyAccountEncryptionTransitionFence,
} from "@/app/encryption/accountEncryptionTransition";
import {
    applyPluginCollectionAccountEncryptionMigrationInTx,
} from "@/app/plugins/data/collections/accountEncryptionTransition";
import { retirePluginCollectionCandidatePreparationStagesTx } from "@/app/plugins/data/collections/candidatePreparationLifecycle";
import type {
    VerifiedAccountContentKeyBinding,
} from "@/app/encryption/accountContentKeyAdmission";
import { transactionResult, TransactionReplayRequiredError, type TransactionResult, type Tx } from "@/storage/inTx";
import { acquireAccountSessionOwnerMetadataFencesInTx } from "./accountSessionOwnerMetadataFence";
import { readConfirmedBrokerPermissions } from "./brokerSignerChange";

export type AccountEncryptionTransitionCoordinatorResult =
    | Readonly<{
        status: "applied";
        mode: "plain" | "e2ee";
        version: number;
        updatedAt: number;
        cursor: number;
    }>
    | Readonly<{ status: "account_not_found" }>
    | Readonly<{ status: "account_inconsistent" }>
    | Readonly<{ status: "source_mode_mismatch" }>
    | Readonly<{ status: "collections_migration_incomplete" }>
    | Readonly<{ status: "collections_invalid_content" }>;

type AppliedAccountEncryptionTransitionResult = Extract<AccountEncryptionTransitionCoordinatorResult, { status: "applied" }>;
export type AccountEncryptionTransitionCoordinatorInTxResult =
    | Exclude<AccountEncryptionTransitionCoordinatorResult, AppliedAccountEncryptionTransitionResult>
    | (Omit<AppliedAccountEncryptionTransitionResult, "cursor" | "version"> & TransactionResult<AppliedAccountEncryptionTransitionResult>);

/** Reuse each domain's current publication projection without taking resource locks. */
async function readAccountEncryptionTransitionAudienceInTx(tx: Tx, accountId: string): Promise<readonly string[]> {
    const sessions = await tx.session.findMany({ where: { accountId }, select: { id: true } });
    const workflow = await getWorkflowPublicationAudienceInTx(tx, {
        accountId, runWhere: { accountId }, automationWhere: { accountId },
    });
    const sessionAudience = await readSessionAccountCursorAudienceInTx(
        tx, [...sessions.map(session => session.id), ...workflow.sessionIds], workflow.accountIds,
        { includeLifecyclePublications: true },
    );
    const accountIds = new Set([accountId, ...sessionAudience.accountIds]);
    const machines = await tx.machine.findMany({ where: { accountId }, select: { id: true } });
    if (machines.length > 0) {
        for (const recipients of (await readMachineAudienceAccountIdsForMachinesInTx(tx, machines.map(machine => machine.id))).values()) {
            for (const recipient of recipients) accountIds.add(recipient);
        }
    }
    const artifacts = await tx.artifact.findMany({ where: { accountId }, select: { id: true } });
    if (artifacts.length > 0) {
        for (const recipients of (await resolveArtifactAudiencesInTx(tx, artifacts.map(artifact => artifact.id))).values()) {
            for (const recipient of recipients) accountIds.add(recipient);
        }
    }
    const discussions = await tx.discussion.findMany({ where: { ownerAccountId: accountId }, select: { id: true } });
    if (discussions.length > 0) {
        for (const recipients of (await resolveDiscussionAudiencesInTx(tx, discussions.map(discussion => discussion.id))).values()) {
            for (const recipient of recipients) accountIds.add(recipient);
        }
    }
    const tasks = await tx.userKVStore.findMany({ where: { accountId, ...taskRowsWhere, grants: { some: {} } }, select: { id: true } });
    if (tasks.length > 0) {
        for (const recipients of (await resolveTaskAudiencesInTx(tx, tasks.map(task => task.id))).values()) {
            for (const recipient of recipients) accountIds.add(recipient);
        }
    }
    const secrets = await tx.savedSecretResource.findMany({ where: { ownerAccountId: accountId }, select: { id: true } });
    for (const recipient of await readSavedSecretAuthorizedAccountIdsInTx(tx, secrets.map(secret => secret.id))) {
        accountIds.add(recipient);
    }
    for (const recipient of await readCollectionSharingAudienceInTx(tx, { accountId, deletedAt: null })) accountIds.add(recipient);
    return [...accountIds].sort();
}

/**
 * Account migration admits its complete publication
 * audience exclusively before domain work. Taking only the target first can
 * deadlock reciprocal shared resources against another Account's transition.
 * Nested calls retain that target fence; conversion preserves identities and
 * grant writers must admit their owner, so they cannot extend the audience.
 */
export async function acquireAccountEncryptionTransitionCoordinatorFenceInTx(
    tx: Tx,
    accountId: string,
): Promise<AccountEncryptionTransitionFenceWithSettingsResult> {
    const accountIds = await readAccountEncryptionTransitionAudienceInTx(tx, accountId);
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, "exclusive");
    const admitted = new Set(accountIds);
    const validateAudience = async (client: Tx) => {
        const current = await readAccountEncryptionTransitionAudienceInTx(client, accountId);
        if (current.some(id => !admitted.has(id))) {
            throw new TransactionReplayRequiredError("transaction-account-audience-changed");
        }
    };
    // A grant committed while the ordered admission was waiting may have
    // enlarged the audience. Replay instead of extending it out of order.
    await validateAudience(tx);
    beforeAccountChangePublication(tx, accountIds, async client => {
        // Observe the final audience after the rows and Account mode have moved together.
        // During conversion, a Discussion can temporarily project as locked.
        assertAccountChangePublicationAudienceInTx(client, await readAccountEncryptionTransitionAudienceInTx(client, accountId));
    });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "exclusive", { includeSettings: true });
    if (fence.status !== "account_not_found") {
        const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true } });
        assertAccountActive(account.status);
    }
    return fence;
}

/**
 * Final Account-owned transition boundary. Domain-specific migrations happen
 * before this call under the same transaction; this owner rechecks Account
 * currentness, applies the complete Collection replacements,
 * publishes the sole Account cursor, and flips the persisted mode atomically.
 */
export async function finalizeAccountEncryptionTransitionCoordinatorInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        fence: ReadyAccountEncryptionTransitionFence;
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
        ordinaryCollectionMigration: Readonly<{
            fromMode: "plain" | "e2ee";
            items: readonly AccountEncryptionMigrateCollectionRowReplacement[];
        }>;
        ownerContentPublicKeyFingerprint?: string | null;
        targetRecipient?: VerifiedOtherResourceRecipientV1;
        accountPublicKeyHex?: string;
        contentKey:
            | Readonly<{ kind: "preserve" }>
            | Readonly<{
                kind: "migration_replace";
                binding: VerifiedAccountContentKeyBinding;
            }>;
        passwordCredential?: Readonly<{
            expectedRevision: number;
            credential: AccountPasswordCredentialV1;
        }>;
        encryptionOffStatement?: string;
        brokerSignerChange?: SignedBrokerSignerChangeV1;
        accountChangeHint: unknown;
        retainedPlainItemCommentIds?: ReadonlySet<string>;
    }>,
): Promise<AccountEncryptionTransitionCoordinatorInTxResult> {
    params.fence.assertOwner(params.tx, params.accountId);
    const fence = await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "exclusive");
    if (fence.status === "account_not_found") return fence;
    if (fence.status === "account_inconsistent") {
        return { status: "account_inconsistent" };
    }
    if (fence.account.currentness.encryptionMode !== params.fromMode) {
        return { status: "source_mode_mismatch" };
    }

    const collections = await applyPluginCollectionAccountEncryptionMigrationInTx({
        tx: params.tx,
        accountId: params.accountId,
        fromMode: params.ordinaryCollectionMigration.fromMode,
        toMode: params.toMode,
        items: params.ordinaryCollectionMigration.items,
        ownerContentPublicKeyFingerprint: params.ownerContentPublicKeyFingerprint,
        targetRecipient: params.targetRecipient,
    });
    if (collections.status === "migration_incomplete") {
        return { status: "collections_migration_incomplete" };
    }
    if (collections.status === "invalid_content") {
        return { status: "collections_invalid_content" };
    }
    await retirePluginCollectionCandidatePreparationStagesTx({ tx: params.tx, accountId: params.accountId });

    const updated = await applyAccountEncryptionTransitionInTx(params.tx, {
        accountId: params.accountId,
        expectedVersion: fence.account.version,
        toMode: params.toMode,
        ...(params.accountPublicKeyHex
            ? { accountPublicKeyHex: params.accountPublicKeyHex }
            : {}),
        contentKey: params.contentKey,
        ...(params.passwordCredential
            ? { passwordCredential: params.passwordCredential }
            : {}),
        encryptionOffStatement: params.encryptionOffStatement,
        confirmedBrokerPermissions: readConfirmedBrokerPermissions(params.brokerSignerChange),
        retainedPlainItemCommentIds: params.retainedPlainItemCommentIds,
    });
    // The returned Account cursor includes domain changes made during the transition.
    const publication = await markAccountChanged(params.tx, {
        accountId: params.accountId,
        kind: "account",
        entityId: "self",
        hint: params.accountChangeHint,
    });
    const result = { status: "applied" as const, mode: updated.mode, updatedAt: updated.updatedAt };
    return Object.assign(transactionResult(() => ({
        ...result,
        cursor: publication.resolveCursor(),
        version: publication.resolveCursor(),
    })), result);
}
