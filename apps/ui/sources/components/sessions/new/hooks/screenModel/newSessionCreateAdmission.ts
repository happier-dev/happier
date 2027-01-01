import type { AgentPluginSettingsReadiness } from '@/agents/registry/registryUiBehavior';
import type { NewSessionAttachmentReadiness } from './useNewSessionComposerDocument';
import { needsEnrolledSessionProjectFilesOpenV1, readSessionStartCopyPlacementAttachmentV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { SessionPlacementSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import { canCreateSessionWithInitialAccess, type SessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';

export type NewSessionCreateRequirement = Readonly<{
    ready: boolean;
    /** Why it blocks, for the composer's status line; `null` when a control on the card already asks. */
    reason: string | null;
    /** The Home has no machine to run on: Send asks which one should join, rather than being off without a reason. */
    asksForMachine?: true;
    /** Nobody chose an Agent and the default one is still being read: Send keeps the message until it is known. */
    awaitsAgent?: true;
    /** The reason says what to choose instead, so the line wraps rather than cutting that off. */
    wrapText?: true;
}>;

/** The screen's ordered admission requirements, including their user-visible reason. */
export function resolveNewSessionCreateAdmission(requirements: ReadonlyArray<NewSessionCreateRequirement>): Readonly<{
    canCreate: boolean;
    disabledReason: string | null;
    asksForMachine?: true;
    awaitsAgent?: true;
    wrapText?: true;
}> {
    const blocker = requirements.find(requirement => !requirement.ready);
    return blocker
        ? { canCreate: false, disabledReason: blocker.reason, ...(blocker.asksForMachine ? { asksForMachine: true as const } : {}),
            ...(blocker.awaitsAgent ? { awaitsAgent: true as const } : {}),
            ...(blocker.wrapText ? { wrapText: true as const } : {}) }
        : { canCreate: true, disabledReason: null };
}

/**
 * The selected Agent's settings: loading is not a problem to report (the composer would read "Unavailable" while they
 * arrive), only settings that settled without being ready, or failed, are.
 */
export function resolveNewSessionAgentSettingsRequirement(input: Readonly<{
    /** `null` when the Agent declares no scoped settings. */
    readiness: AgentPluginSettingsReadiness | null;
    unavailableReason: string;
}>): NewSessionCreateRequirement {
    const { readiness } = input;
    if (!readiness || readiness.ready) return { ready: true, reason: null };
    return { ready: false, reason: readiness.settled || readiness.error ? input.unavailableReason : null };
}

type NewSessionTargetReasonKey = 'newSession.noMachineSelected' | 'newSession.noPathSelected' | 'newSession.machineUnavailableStatus' | 'session.machineNoLongerAvailable';

/**
 * Where the session runs: a target (machine or cloud machine), then a folder, then a machine that can start it.
 * With no machine on the Home yet (58d AF1) the "Run on…" chip is the ask, so the status line stays empty. A missing
 * folder is the folder chip's own resolving state, so it stays empty too: loading must not read as an error. Nothing
 * resolves one for a computer that is still to be made, so there the line asks for it.
 */
export function resolveNewSessionTargetRequirement(input: Readonly<{
    ready: boolean;
    hasTarget: boolean;
    /** The getting-started owner's "this Home has a machine" fact; `null` while unknown. */
    hasMachine: boolean | null;
    needsFolder: boolean;
    /** The target is a computer that does not exist yet. */
    newComputer?: boolean;
    /** The Home's settled list no longer names the chosen computer. */
    machineMissing?: boolean;
    /** A managed default placed a preset that still needs its review; the line names that step instead. */
    placedPresetReason?: string | null;
    translate: (key: NewSessionTargetReasonKey) => string;
}>): NewSessionCreateRequirement {
    const reason = !input.hasTarget
        ? input.placedPresetReason ?? (input.hasMachine === false ? null : input.translate('newSession.noMachineSelected'))
        : input.needsFolder ? input.newComputer ? input.translate('newSession.noPathSelected') : null
            : input.translate(input.machineMissing ? 'session.machineNoLongerAvailable' : 'newSession.machineUnavailableStatus');
    const asksForMachine = !input.ready && !input.hasTarget && input.hasMachine === false && !input.placedPresetReason;
    return { ready: input.ready, reason, ...(asksForMachine ? { asksForMachine: true as const } : {}) };
}

/**
 * How the content of a computer is kept that can seal its own person's folder for one copy to a shared computer, or null
 * where it can't. 0.2 publishes no operation capabilities and cannot open the sealed copy.
 */
export function readSealedCopySourceMode(source: Pick<Machine, 'access' | 'operationProtocolCapabilities' | 'managedMachineRef'> | null) {
    return source?.operationProtocolCapabilities && !source.managedMachineRef && source.access?.role === 'manage'
        ? source.access.resourceMode : null;
}

/** Cross-Account starts need a supported sealed copy to bring their own folder. */
export function resolveNewSessionProjectFilesRequirement(input: Readonly<{
    placement: SessionPlacementSelectionV1 | undefined;
    target: Pick<Machine, 'access' | 'accessClass' | 'operationProtocolCapabilities' | 'managedMachineRef'> | null;
    /** Null while the source computer is unknown, undefined when it has no custodian projection. */
    sourceCustodianAccountId: string | null | undefined;
    sealedCopySourceMode: ReturnType<typeof readSealedCopySourceMode>;
    accountId: string | undefined;
    reason: string | null;
}>): NewSessionCreateRequirement & Readonly<{ /** This start copies the person's own folder to somebody else's computer. */ copiesToOwner?: true }> {
    const { placement, target, sourceCustodianAccountId, sealedCopySourceMode, accountId } = input;
    const crossesAccounts = placement?.kind === 'machine' && placement.projectFilesSource !== undefined
        && readForeignMachineRole(target, accountId) !== undefined
        && sourceCustodianAccountId !== target?.access?.custodian.accountId
        && needsEnrolledSessionProjectFilesOpenV1({ placement, executionTarget: placement.target });
    const sealedCopy = (target?.accessClass === 'restricted' || target?.accessClass === 'full' && !!target.operationProtocolCapabilities) && !target.managedMachineRef
        && sealedCopySourceMode !== null && sourceCustodianAccountId === accountId
        // An encrypted guest's folder only goes to a computer whose own encrypted record names its keys.
        && (sealedCopySourceMode !== 'e2ee' || target.access?.resourceMode === 'e2ee')
        && readSessionStartCopyPlacementAttachmentV1(placement) !== null;
    if (!crossesAccounts) return { ready: true, reason: null };
    // The start itself reads a source computer this App doesn't know; the files still end up with the target's owner.
    return sealedCopy || sourceCustodianAccountId === null ? { ready: true, reason: null, copiesToOwner: true } : { ready: false, reason: input.reason, wrapText: true };
}

/** The Account's credential defaults: still arriving is not a problem to report, only a settled failure is. */
export function resolveNewSessionCredentialDefaultsRequirement(input: Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    unavailableReason: string;
}>): NewSessionCreateRequirement {
    return { ready: input.status === 'ready', reason: input.status === 'unavailable' ? input.unavailableReason : null };
}

/** Only a Session shared from the start needs to know whether this Home shares; a private one never waits for it. */
export function resolveNewSessionInitialAccessRequirement(input: Readonly<{
    access: SessionInitialAccessDraftV1 | null | undefined;
    availability: SessionCollaborationAvailabilityState;
    loadingReason: string;
    unsupportedReason: string;
}>): NewSessionCreateRequirement {
    const { availability } = input;
    return {
        ready: canCreateSessionWithInitialAccess(input.access, availability === 'loading' ? 'unavailable' : availability),
        reason: availability === 'loading' ? input.loadingReason : input.unsupportedReason,
    };
}

/**
 * Attachments seeded into the draft (an Ask's issue chip) wait for the selected Machine's projection. Start holds
 * while they wait, quietly while the projection is still arriving, and names the one it settled without.
 */
export function resolveNewSessionAttachmentsRequirement(input: Readonly<{
    readiness: NewSessionAttachmentReadiness;
    unavailableReason: (label: string) => string;
}>): NewSessionCreateRequirement {
    const { readiness } = input;
    return {
        ready: readiness.status === 'ready',
        reason: readiness.status === 'unavailable' ? input.unavailableReason(readiness.label) : null,
    };
}
