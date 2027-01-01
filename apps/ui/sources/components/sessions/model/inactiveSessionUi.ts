import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON, type HomeSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineReplaced } from '@/sync/domains/machines/identity/machineIdentityTypes';
import { isMachineRevoked } from '@/sync/domains/machines/identity/resolveReplacementAwareMachineRpcTarget';

export type InactiveSessionNoticeKind = 'none' | 'not-resumable' | 'machine-offline';

export type InactiveSessionUiState = Readonly<{
    shouldShowInput: boolean;
    inactiveStatusTextKey: 'session.inactiveResumable' | 'session.inactiveArchived' | 'session.inactiveMachineOffline' | 'session.inactiveNotResumable' | 'session.accessWithdrawn' | 'session.machineDeleted' | 'newSession.startingSession' | null;
    resumeBlockedWhileStarting?: true;
    noticeKind: InactiveSessionNoticeKind;
}>;

export function getInactiveSessionUiState(opts: {
    isSessionActive: boolean;
    lifecycleState?: unknown;
    /** Earlier launch writers expose only the first message owned by the launch. */
    localLaunchStarting?: boolean;
    lifecycleStateReason?: HomeSessionLifecycleReason;
    /** The scoped Machine row is retained with a revocation marker for its owner. */
    machine?: Pick<Machine, 'revokedAt' | 'replacedByMachineId'> | null;
    /** The access-loss owner's answer (`isSessionMachineAccessRemoved`); the record alone doesn't decide it. */
    machineAccessRemoved?: boolean;
    /** Null means the viewer has no owner facts; it is not an unsupported-context verdict. */
    isResumable: boolean | null;
    isMachineOnline: boolean | null;
    /** Show the archive status while the Session is still archived. */
    isArchived?: boolean;
    allowInputWhileInactive?: boolean;
    /**
     * The external Session's way forward is already on screen: a pending import or takeover card, or the external
     * control row's Take over, Continue in a new session, Import into Happier or the reader's request in flight. The
     * Session then says nothing about not being resumable beside it.
     */
    externalWayForward?: boolean;
}): InactiveSessionUiState {
    if (opts.isSessionActive) {
        return { shouldShowInput: true, inactiveStatusTextKey: null, noticeKind: 'none' };
    }

    if (opts.lifecycleStateReason === MACHINE_DELETED_SESSION_LIFECYCLE_REASON
        || (!opts.machineAccessRemoved && isMachineRevoked(opts.machine) && !isMachineReplaced(opts.machine))) {
        return { shouldShowInput: opts.allowInputWhileInactive === true || opts.isResumable === true,
            inactiveStatusTextKey: 'session.machineDeleted', noticeKind: 'none' };
    }

    if (opts.machineAccessRemoved) {
        return { shouldShowInput: opts.allowInputWhileInactive === true || opts.isResumable === true,
            inactiveStatusTextKey: 'session.accessWithdrawn', noticeKind: 'none' };
    }

    const starting = opts.lifecycleState === 'starting'
        || (opts.lifecycleState === undefined && opts.localLaunchStarting === true);
    if (starting) {
        const shouldShowInput = opts.allowInputWhileInactive === true || opts.isResumable === true;
        if (opts.isMachineOnline === false) {
            return { shouldShowInput, inactiveStatusTextKey: 'session.inactiveMachineOffline',
                noticeKind: 'machine-offline', resumeBlockedWhileStarting: true };
        }
        return {
            shouldShowInput,
            inactiveStatusTextKey: opts.isMachineOnline === true ? 'newSession.startingSession' : null,
            noticeKind: 'none',
            resumeBlockedWhileStarting: true,
        };
    }

    if (opts.allowInputWhileInactive) {
        return { shouldShowInput: true, inactiveStatusTextKey: null, noticeKind: 'none' };
    }

    if (opts.isResumable === null) {
        return { shouldShowInput: false, inactiveStatusTextKey: null, noticeKind: 'none' };
    }

    if (!opts.isResumable && opts.externalWayForward) {
        return { shouldShowInput: false, inactiveStatusTextKey: null, noticeKind: 'none' };
    }

    if (opts.isMachineOnline === false) {
        return {
            shouldShowInput: opts.isResumable,
            inactiveStatusTextKey: 'session.inactiveMachineOffline',
            noticeKind: 'machine-offline',
        };
    }

    if (!opts.isResumable) {
        return {
            shouldShowInput: false,
            inactiveStatusTextKey: opts.isArchived ? 'session.inactiveArchived' : 'session.inactiveNotResumable',
            noticeKind: 'not-resumable',
        };
    }

    if (opts.isMachineOnline === null) {
        return { shouldShowInput: true, inactiveStatusTextKey: null, noticeKind: 'none' };
    }
    return {
        shouldShowInput: true,
        inactiveStatusTextKey: opts.isArchived ? 'session.inactiveArchived' : 'session.inactiveResumable',
        noticeKind: 'none',
    };
}
