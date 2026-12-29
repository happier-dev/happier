import type { ActionFailureCauseV1 } from '../../actions/actionFailureCauseV1.js';

export function readManagedWakeFailureCopyKind(cause: ActionFailureCauseV1 | null | undefined) {
    if (cause?.phase !== 'machines.managed.wake' || !('nativeErrorReason' in cause)) return undefined;
    switch (cause.nativeErrorReason) {
        case 'managed_start_failed':
            return 'startFailed';
        case 'controller_unavailable':
            return 'controllerUnavailable';
        default:
            return undefined;
    }
}

export const managedWakeFailureEnglish = {
    startFailed: (machine = 'This machine') => `${machine} couldn’t start.`,
    controllerUnavailable: 'The computer that manages this machine needs to be online.',
} as const;
