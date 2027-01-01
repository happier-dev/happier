import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { isPlainMachineDataKeyMarker, machineStoredContentMatchesAccountMode } from "@happier-dev/protocol/machines/machineStoredContent";
import { decodeMachineStoredContent, withMachineContentSelect } from "@/storage/sessionMachineStoredContent";
import { readInitialMachineRecipientPinContinuityInTx } from "@/app/encryption/accountContentKeyAdmission";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { MachineContentRootUpgradeSlotV1Schema } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { getActivePrismaRuntime } from "@/storage/db";
import { acquireAccountChangePublicationLocksInTx, markAccountChanged } from "@/app/changes/markAccountChanged";
import { buildUpdateMachineUpdate, eventRouter } from "@/app/events/eventRouter";
import { afterTx, TransactionReplayRequiredError } from "@/storage/inTx";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import type { Tx } from "@/storage/inTx";
import type { MachineReplacementSource } from "./validateMachineReplacement";
import { validateMachineReplacement } from "./validateMachineReplacement";
import { machineInstallationPublicKeysEqual, matchesMachineInstallationIdentity } from "./installationProof";
import { removeMachinePluginDeclarationsInTx } from "@/app/plugins/availability/machineDeclarationRemoval";
import { readMachineAccessKeySessionBindingsInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { catchUpAutomationRunLifecycleSourcesForRestoredMachineTx } from "@/app/automations/automationRunLifecycleAdmission";
import type { AutomationPresetPoolSelection } from '@/app/automations/automationPresetPoolSelection';
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { readMachineDevcontainerChildInTx } from './managed/managedRows';
import { resolveMachineAccessInTx } from './machineAccess';
import { invalidateManagedWakeControllerInTx, readManagedWakeControllerPublicationAccountIdsInTx } from './managed/managedWakeAvailability';

export type ApplyMachineReplacementParams = Readonly<{
    tx: Tx;
    accountId: string;
    oldMachineId: string;
    replacementMachineId: string;
    reason: string;
    source: MachineReplacementSource;
    actorUserId: string | null;
    confirmActiveOldMachine?: boolean;
    replacedAt?: Date;
    signInId?: string;
}>;

export class MachineReplacementWriteConflictError extends Error {
    constructor(readonly reason = "old_machine_replacement_conflict", readonly statusCode: 400 | 404 | 409 = 409) {
        super(reason);
    }
}

export async function applyMachineReplacement(params: ApplyMachineReplacementParams): Promise<Readonly<{
    status: 'applied' | 'alreadyApplied';
    retiredLivePredecessor: boolean;
}>> {
    // Reciprocal replacements touch different rows. The existing Account admission
    // serializes their one write-boundary validation before either row changes.
    const guestAccountIds = await readManagedWakeControllerPublicationAccountIdsInTx(params.tx, [params.oldMachineId]);
    await acquireAccountChangePublicationLocksInTx(params.tx, [params.accountId, ...guestAccountIds], {
        includeSingleAccount: true, intent: 'exclusive',
    });
    const machines = await params.tx.machine.findMany({
        where: { id: { in: [params.oldMachineId, params.replacementMachineId] } },
        select: {
            id: true,
            accountId: true,
            kind: true,
            active: true,
            revokedAt: true,
            installationId: true,
            installationPublicKey: true,
            installationMlDsa65PublicKey: true,
            contentPublicKeyFingerprint: true,
            replacedByMachineId: true,
            signInId: true,
            deploymentAppDeploymentId: true,
            contentRootUpgradeV1: true,
        },
    });
    const oldMachine = machines.find(machine => machine.id === params.oldMachineId) ?? null;
    const replacementMachine = machines.find(machine => machine.id === params.replacementMachineId) ?? null;
    const validation = await validateMachineReplacement({ accountId: params.accountId,
        oldMachine,
        replacementMachine,
        replacementMachineId: params.replacementMachineId, source: params.source,
        confirmActiveOldMachine: params.confirmActiveOldMachine,
        readInitialRecipientPinContinuity: () => readInitialMachineRecipientPinContinuityInTx(params.tx, params.accountId),
    });
    if (!validation.ok) throw new MachineReplacementWriteConflictError(validation.reason, validation.statusCode);
    if (validation.alreadyApplied && params.source === 'automatic') return { status: 'alreadyApplied', retiredLivePredecessor: false };
    const replacedAt = params.replacedAt ?? new Date();
    const oldSignInId = oldMachine?.signInId;
    const transferredSignInId = params.source === "automatic" && !oldMachine?.revokedAt && !oldMachine?.deploymentAppDeploymentId
        && oldSignInId && oldSignInId === params.signInId
        ? oldSignInId : null;
    const invalidatedSessionBindings = await readMachineAccessKeySessionBindingsInTx(params.tx, {
        accountId: params.accountId,
        machineId: params.oldMachineId,
    });
    const oldRootSlot = MachineContentRootUpgradeSlotV1Schema.safeParse(oldMachine?.contentRootUpgradeV1);
    const replacementData = {
        ...(oldMachine?.contentRootUpgradeV1 != null
            && (!oldRootSlot.success || oldRootSlot.data.phase !== "ready" || transferredSignInId)
            ? { contentRootUpgradeV1: getActivePrismaRuntime().DbNull } : {}),
        active: false,
        replacedByMachineId: params.replacementMachineId,
        replacedAt,
        replacementReason: params.reason,
        replacementSource: params.source,
        replacementActorUserId: params.actorUserId,
    };

    // Replacement is reversible machine-availability metadata, not permanent
    // revocation. Preserve Automation definition assignments and immutable Run
    // snapshots so clearing replacement naturally makes the old machine
    // eligible again. The canonical machine-availability owner keeps a
    // replaced machine out of new admission and claim while this marker is
    // present; permanent revoke remains the sole destructive Automation
    // assignment cleanup and stranded-Run settlement boundary.
    // Names alone are readable by other computers of the Account; only an equal proven key is the same installation here.
    const sameInstallation = !!oldMachine && !!replacementMachine && matchesMachineInstallationIdentity(oldMachine, replacementMachine)
        && machineInstallationPublicKeysEqual(oldMachine.installationMlDsa65PublicKey, replacementMachine.installationMlDsa65PublicKey);
    if (params.source === "automatic") {
        // A fresh reauthentication of the same installation retires its previous recorded sign-in.
        const retiredPredecessorSignIn = params.reason === "reauth" && oldMachine && oldSignInId
            && !transferredSignInId && !oldMachine.revokedAt && !oldMachine.deploymentAppDeploymentId
            && params.signInId && replacementMachine?.signInId === params.signInId
            && sameInstallation
            && await revokeAccountSignInInTx(params.tx, params.accountId, oldSignInId);
        const update = await params.tx.machine.updateMany({
            where: {
                accountId: params.accountId,
                id: params.oldMachineId,
                OR: [
                    { replacedByMachineId: null },
                    { replacedByMachineId: params.replacementMachineId },
                ],
            },
            data: { ...replacementData, ...(transferredSignInId || retiredPredecessorSignIn ? { signInId: null } : {}) },
        });
        if (update.count === 0) {
            const current = await params.tx.machine.findFirst({
                where: { accountId: params.accountId, id: params.oldMachineId },
                select: { replacedByMachineId: true },
            });
            if (current?.replacedByMachineId !== params.replacementMachineId) {
                throw new MachineReplacementWriteConflictError();
            }
        }
        if (transferredSignInId) {
            await params.tx.machine.update({
                where: { accountId_id: { accountId: params.accountId, id: params.replacementMachineId } },
                data: { signInId: transferredSignInId, contentRootUpgradeV1: getActivePrismaRuntime().DbNull },
                select: { id: true },
            });
        }
    } else {
        const updated = await params.tx.machine.updateMany({
            where: { accountId: params.accountId, id: params.oldMachineId,
                ...(params.confirmActiveOldMachine === true ? {} : { active: false }) },
            data: replacementData,
        });
        if (updated.count !== 1) throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }

    // The same installation now claims under its new Machine id, so the old id never claims again,
    // even if this replacement is undone. A different installation keeps its declarations for that undo.
    if (sameInstallation) {
        await removeMachinePluginDeclarationsInTx(params.tx, { accountId: params.accountId, machineId: params.oldMachineId });
    }
    await completeAccountContentRootUpgradeInTx(params.tx, params.accountId);
    await invalidateManagedWakeControllerInTx(params.tx, params.oldMachineId);
    const cursor = await markAccountChanged(params.tx, {
        accountId: params.accountId,
        kind: "machine",
        entityId: params.oldMachineId,
    });

    afterTx(params.tx, () => {
        eventRouter.disconnectMachineAndSessionSockets({
            accountId: params.accountId,
            machineId: params.oldMachineId,
            signInId: transferredSignInId ? null : oldSignInId,
            sessionBindings: invalidatedSessionBindings,
        });
        eventRouter.emitUpdate({
            userId: params.accountId,
            payload: buildUpdateMachineUpdate(
                params.oldMachineId,
                cursor.resolveCursor(),
                randomKeyNaked(12),
                undefined,
                undefined,
                {
                    active: false,
                    devcontainerChild: null,
                    replacedByMachineId: params.replacementMachineId,
                    replacedAt: replacedAt.getTime(),
                    replacementReason: params.reason,
                    replacementSource: params.source,
                    replacementActorUserId: params.actorUserId,
                },
            ),
            recipientFilter: { type: "user-scoped-only" },
        });
    });
    return { status: 'applied', retiredLivePredecessor: oldMachine?.revokedAt === null && !oldMachine.replacedByMachineId };
}

export async function clearMachineReplacement(params: Readonly<{
    tx: Tx;
    accountId: string;
    oldMachineId: string;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
    supportsCurrentStoredContentProtocol?: boolean;
}>): Promise<"cleared" | "not_found" | "upgrade_required" | "machine_storage_mode_mismatch"> {
    await acquireWorkflowPublicationLocksInTx(params.tx, {
        accountId: params.accountId,
        additionalAccountIds: await readManagedWakeControllerPublicationAccountIdsInTx(params.tx, [params.oldMachineId]),
        automationWhere: { accountId: params.accountId, enabled: true, deletedAt: null,
            assignments: { some: { machineId: params.oldMachineId, enabled: true } } },
        sourceTriggerWhere: { enabled: true, remainingOccurrences: 1, automation: { accountId: params.accountId,
            enabled: true, deletedAt: null, assignments: { some: { machineId: params.oldMachineId, enabled: true } } } },
    }, { intent: "exclusive" });
    const machine = await params.tx.machine.findUnique({
        where: { accountId_id: { accountId: params.accountId, id: params.oldMachineId } },
        select: withMachineContentSelect({
            replacedByMachineId: true,
            metadata: true,
            daemonState: true,
            dataEncryptionKey: true,
            account: { select: { encryptionMode: true } },
        }),
    }).then(decodeMachineStoredContent);
    if (!machine) return "not_found";
    if (params.supportsCurrentStoredContentProtocol === false && isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) {
        return "upgrade_required";
    }
    if (machine.replacedByMachineId !== null) {
        const accountMode = resolveEffectiveAccountEncryptionModeFromAccountRow(machine.account);
        if (accountMode.status !== "ready" || !machineStoredContentMatchesAccountMode({
            mode: accountMode.mode,
            storedRead: true,
            metadata: machine.metadata,
            ...(machine.daemonState === null ? {} : { daemonState: machine.daemonState }),
            dataEncryptionKey: machine.dataEncryptionKey,
        })) {
            return "machine_storage_mode_mismatch";
        }
    }

    await params.tx.machine.update({
        where: { accountId_id: { accountId: params.accountId, id: params.oldMachineId } },
        data: {
            replacedByMachineId: null,
            replacedAt: null,
            replacementReason: null,
            replacementSource: null,
            replacementActorUserId: null,
        },
        select: { id: true },
    });

    await catchUpAutomationRunLifecycleSourcesForRestoredMachineTx(params.tx, params.accountId, params.oldMachineId,
        params.presetPoolSelections);
    await invalidateManagedWakeControllerInTx(params.tx, params.oldMachineId);
    const child = await readMachineDevcontainerChildInTx(params.tx, params.oldMachineId);
    const access = await resolveMachineAccessInTx(params.tx, { actorAccountId: params.accountId, machineId: params.oldMachineId });
    const devcontainerChild = access?.accessState === 'ready' ? child : null;

    const cursor = await markAccountChanged(params.tx, {
        accountId: params.accountId,
        kind: "machine",
        entityId: params.oldMachineId,
    });

    afterTx(params.tx, () => {
        eventRouter.emitUpdate({
            userId: params.accountId,
            payload: buildUpdateMachineUpdate(
                params.oldMachineId,
                cursor.resolveCursor(),
                randomKeyNaked(12),
                undefined,
                undefined,
                {
                    replacedByMachineId: null,
                    devcontainerChild,
                    replacedAt: null,
                    replacementReason: null,
                    replacementSource: null,
                    replacementActorUserId: null,
                },
            ),
            recipientFilter: { type: "user-scoped-only" },
        });
    });
    return "cleared";
}
