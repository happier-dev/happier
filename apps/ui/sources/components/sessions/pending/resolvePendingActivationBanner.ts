import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { PendingActivationAuthorizationV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { SessionAutoResumeAdmissionV1, SessionInputHeldCauseV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { isNextTurnHostInput } from '@/sync/domains/session/input/hostAuthoredInput';
import type { ManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';

export type PendingActivationBannerPresentation = Readonly<{
    kind: 'waiting_offline' | 'waiting' | 'waking' | 'failed' | 'queued' | 'queued_offline' | 'held' | 'held_offline'
        /** The viewer may write but not start this Session, and no start is on its way: the message waits until its owner resumes it. */
        | 'waiting_for_owner'
        /** A terminal window from before 0.3 still holds the running Session: the message waits until somebody closes it. */
        | 'open_in_older_terminal';
    row: PendingMessage | null;
    primaryAction: 'retry' | 'resume' | 'process_when_online' | null;
    secondaryAction: 'keep_queued' | null;
    settingsAction: 'settings';
    managedWakeProjection?: ManagedWakeProjection;
    holdReason?: PendingMessage['pendingActivationHoldReason'];
    /** Whose Stop holds a `held` Session. */
    holdCause?: SessionInputHeldCauseV1;
    titleKey?: 'managedWake.refused' | 'managedWake.presetAccessEnded' | 'errors.stoppedSessionOnOthersMachine'
        | 'managedWake.rentalOwnerWakeRequired' | 'managedWake.ownRentalWakeRequired' | 'session.pendingActivation.queued.title';
    detailKey?: 'managedWake.refusedDetail' | 'managedWake.presetAccessEndedDetail' | 'session.pendingActivation.queued.title';
}>;

/** Only somebody else can start the computer: the line says why and whom to ask, and offers no start. */
const START_REFUSALS: Partial<Record<NonNullable<PendingMessage['pendingActivationHoldReason']>,
    Required<Pick<PendingActivationBannerPresentation, 'titleKey' | 'detailKey'>>>> = {
    [MANAGED_RENTAL_OWNER_WAKE_REQUIRED]: {
        titleKey: 'managedWake.rentalOwnerWakeRequired', detailKey: 'session.pendingActivation.queued.title',
    },
    managed_power_required: { titleKey: 'managedWake.refused', detailKey: 'managedWake.refusedDetail' },
    managed_preset_access_ended: { titleKey: 'managedWake.presetAccessEnded', detailKey: 'managedWake.presetAccessEndedDetail' },
};

function isEligiblePendingUserRow(message: PendingMessage): boolean {
    if (message.localId == null || message.messageRole !== 'user') return false;
    if (message.pendingRequestedActionMalformed === true) return false;
    if (message.pendingOutboxOperation === 'cancel') return false;
    if (
        message.pendingDeliveryStatus === 'blocked'
        || message.pendingDeliveryStatus === 'server_delivering'
        || message.deliveryStatus === 'accepted'
    ) return false;
    return message.pendingDeliveryStatus === 'server_queued'
        || message.deliveryStatus === 'queued';
}

function comparePendingRows(left: PendingMessage, right: PendingMessage): number {
    if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
    return (left.localId ?? left.id).localeCompare(right.localId ?? right.id);
}

/** A waiting start for the retired Machine needs a fresh Resume. Home can omit its retired target from owner detail. */
export function readReplacedMachinePendingActivation(
    session: Pick<Session, 'active' | 'activeAt' | 'pendingActivationAuthorization' | 'replacementContinuation'> | null,
) {
    const activation = session?.pendingActivationAuthorization;
    const replacement = session?.replacementContinuation;
    if (!session || session.active || replacement?.status !== 'resume' || activation?.status !== 'waiting'
        || activation.requestedAt <= session.activeAt || activation.managedWakeTargetV1) return null;
    const admittedTarget = activation.admittedTarget;
    return !admittedTarget || admittedTarget.machineId === replacement.predecessorMachineId ? activation : null;
}

export function resolvePendingActivationBanner(input: Readonly<{
    authorization?: PendingActivationAuthorizationV1 | null;
    activeAt: number;
    active: boolean;
    machineReachable: boolean | null;
    canWrite: boolean;
    /** Whether the viewer may start this Session (`canStartSession`); a writer who may not is offered no start. */
    canStart?: boolean;
    /** The viewer rented this Session's computer, so its Start is theirs. */
    viewerRentsMachine?: boolean;
    resumingAt?: number | null;
    startingInput?: boolean;
    pendingMessages: readonly PendingMessage[];
    ownerAccountId?: string;
    managedWakeProjection?: ManagedWakeProjection | null;
    autoResumeAdmission?: SessionAutoResumeAdmissionV1;
    holdCause?: SessionInputHeldCauseV1 | null;
    /** `isSessionOpenInOlderTerminal`. */
    openInOlderTerminal?: boolean;
}>): PendingActivationBannerPresentation | null {
    if (!input.canWrite) return null;
    if (input.startingInput) {
        return { kind: 'waiting', row: null, primaryAction: null, secondaryAction: null, settingsAction: 'settings' };
    }
    const canStart = input.canStart !== false;
    const managedWakeProjection = input.managedWakeProjection;
    const rows = input.pendingMessages
        .filter(row => isEligiblePendingUserRow(row) && !isNextTurnHostInput(row, input.ownerAccountId))
        .sort(comparePendingRows);
    // Home says this only to an Embed's visitor. It is all they learn, whatever else is known about the computer.
    const waitsForPerson = input.active ? undefined : rows.find(row => row.pendingActivationHoldReason === 'waits_for_person');
    if (waitsForPerson) return { kind: 'waiting_for_owner', row: waitsForPerson, holdReason: 'waits_for_person',
        primaryAction: null, secondaryAction: null, settingsAction: 'settings' };
    if (canStart && !input.active && input.resumingAt == null && rows.length > 0 && input.autoResumeAdmission === 'held_by_person') {
        return { kind: input.machineReachable === false ? 'held_offline' : 'held', row: rows[0], primaryAction: input.machineReachable === true ? 'resume' : null,
            secondaryAction: null, settingsAction: 'settings', ...(input.holdCause ? { holdCause: input.holdCause } : {}) };
    }
    const waitsForSignIn = !input.active && input.resumingAt == null
        ? rows.find(row => row.pendingActivationHoldReason === SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1) : undefined;
    if (waitsForSignIn) return { kind: 'queued', row: waitsForSignIn, holdReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1,
        titleKey: 'errors.stoppedSessionOnOthersMachine', primaryAction: canStart && input.machineReachable ? 'resume' : null,
        secondaryAction: null, settingsAction: 'settings' };
    // Current refusal can outlive a retained target after a grant downgrade.
    // Actual native progress/loss still wins over an older queue diagnostic.
    const held = !input.machineReachable && input.resumingAt == null
        && (!managedWakeProjection || managedWakeProjection.kind === 'unknown' || managedWakeProjection.kind === 'waiting'
            || managedWakeProjection.kind === 'agentStartFailed' && managedWakeProjection.canRequestWake)
        ? rows.find(row => row.pendingActivationHoldReason) : undefined;
    const startRefusal = held?.pendingActivationHoldReason && START_REFUSALS[held.pendingActivationHoldReason];
    if (held) return {
        kind: input.machineReachable === false ? 'queued_offline' : 'queued', row: held, holdReason: held.pendingActivationHoldReason,
        ...startRefusal,
        ...(input.viewerRentsMachine && held.pendingActivationHoldReason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED
            ? { titleKey: 'managedWake.ownRentalWakeRequired' as const } : {}),
        primaryAction: input.machineReachable === null || startRefusal ? null : 'process_when_online',
        secondaryAction: null, settingsAction: 'settings',
    };
    if (managedWakeProjection) {
        // The managed badge owns observed native stages, including runtime resume,
        // absence and uncertain custody; the generic banner must not reinterpret them.
        const row = rows.find(candidate => candidate.localId === input.authorization?.requestId) ?? null;
        // Stopped input needs the same recovery as before its first wake
        // attempt. Keep native progress in the badge; rearming uses the existing
        // queue status line and its Process when online control.
        // Until the start is submitted natively, an accepted one is said on that line: the message is waking the computer.
        if (row && managedWakeProjection.canRequestWake) return {
            kind: input.authorization?.status === 'waiting' ? 'waking'
                : input.machineReachable === false ? 'queued_offline' : 'queued', row,
            primaryAction: input.machineReachable === null ? null : 'process_when_online',
            secondaryAction: null, settingsAction: 'settings',
        };
        return {
            kind: managedWakeProjection.kind === 'agentStartFailed' ? 'failed'
                : managedWakeProjection.kind === 'starting' || managedWakeProjection.kind === 'connecting' ? 'waking' : input.machineReachable === false ? 'waiting_offline' : 'waiting',
            managedWakeProjection, row,
            primaryAction: !row || !canStart ? null : managedWakeProjection.canRetryAgentStart ? 'retry'
                : managedWakeProjection.canResumeRuntime ? 'resume' : null,
            secondaryAction: null,
            settingsAction: 'settings',
        };
    }
    if (input.resumingAt != null) return null;
    if (input.active && input.machineReachable) return input.openInOlderTerminal && rows.length > 0
        ? { kind: 'open_in_older_terminal', row: rows[0], primaryAction: null, secondaryAction: null, settingsAction: 'settings' }
        : null;
    const authorization = input.authorization && input.authorization.requestedAt > input.activeAt
        ? input.authorization
        : null;
    if (!canStart && !input.active && rows.length > 0 && authorization?.status !== 'waiting') return {
        kind: input.machineReachable === false ? 'queued_offline' : 'waiting_for_owner', row: rows[0], primaryAction: null, secondaryAction: null, settingsAction: 'settings',
    };
    if (authorization) {
        const row = rows.find((candidate) => candidate.localId === authorization.requestId) ?? null;
        if (authorization.status === 'failed') {
            return {
                kind: 'failed',
                row,
                primaryAction: row && canStart && input.machineReachable !== null
                    ? (input.machineReachable ? 'retry' : 'process_when_online')
                    : null,
                secondaryAction: row ? 'keep_queued' : null,
                settingsAction: 'settings',
            };
        }
        return {
            // A guest's message wakes the owner's computer; they read its name only where they see it.
            kind: input.machineReachable === false ? 'waiting_offline' : !canStart && input.machineReachable ? 'waking' : 'waiting',
            // Without a share of the computer they can't know whether it is on, so nothing here may promise a start.
            ...(!canStart && input.machineReachable === null ? { titleKey: 'session.pendingActivation.queued.title' as const } : {}),
            row,
            primaryAction: null,
            secondaryAction: row ? 'keep_queued' : null,
            settingsAction: 'settings',
        };
    }
    if (rows.length === 0) return null;
    return {
        kind: input.machineReachable === false ? 'queued_offline' : 'queued',
        row: rows[0],
        primaryAction: !canStart || input.machineReachable === null ? null : input.machineReachable ? 'resume' : 'process_when_online',
        secondaryAction: null,
        settingsAction: 'settings',
    };
}
