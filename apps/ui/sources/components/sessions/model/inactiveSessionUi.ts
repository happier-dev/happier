import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON, SessionLifecycleStateReasonSchema, type MachineDeletedSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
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
    lifecycleStateReason?: SessionLifecycleStateReason | MachineDeletedSessionLifecycleReason;
    metadataLifecycleStateReason?: unknown;
    /** Null means the viewer has no owner facts; it is not an unsupported-context verdict. */
    isResumable: boolean | null;
    isMachineOnline: boolean | null;
    /** An archived Session says so. It takes no message until it is resumed, which unarchives it. */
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

    const reason = opts.lifecycleStateReason
        ?? (opts.metadataLifecycleStateReason === undefined
            ? undefined : SessionLifecycleStateReasonSchema.safeParse(opts.metadataLifecycleStateReason).data);
    if (reason === MACHINE_DELETED_SESSION_LIFECYCLE_REASON) {
        return { shouldShowInput: opts.allowInputWhileInactive === true || opts.isResumable === true,
            inactiveStatusTextKey: 'session.machineDeleted', noticeKind: 'none' };
    }

    if (reason === 'machine_access_withdrawn') {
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

    if (!opts.isResumable) {
        if (opts.externalWayForward) {
            return { shouldShowInput: false, inactiveStatusTextKey: null, noticeKind: 'none' };
        }
        return {
            shouldShowInput: false,
            inactiveStatusTextKey: opts.isArchived ? 'session.inactiveArchived' : 'session.inactiveNotResumable',
            noticeKind: 'not-resumable',
        };
    }

    if (opts.isMachineOnline === null) {
        return { shouldShowInput: true, inactiveStatusTextKey: null, noticeKind: 'none' };
    }
    if (!opts.isMachineOnline) {
        return {
            shouldShowInput: true,
            inactiveStatusTextKey: 'session.inactiveMachineOffline',
            noticeKind: 'machine-offline',
        };
    }

    return {
        shouldShowInput: true,
        inactiveStatusTextKey: opts.isArchived ? 'session.inactiveArchived' : 'session.inactiveResumable',
        noticeKind: 'none',
    };
}
