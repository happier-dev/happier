import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { isBrowserOffline, SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { ScopedRpcSocketConnectionTimeoutError } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';

import { readSafeVoiceRuntimeFailureCode, readSafeVoiceRuntimeFailureFacts } from './voiceRuntimeFailureCode';

/** Whether a speech request failed because this App has no connection to the Home. */
export function isVoiceHomeUnreachableFailure(error: unknown): boolean {
    const code = readSafeVoiceRuntimeFailureCode(error);
    const { failureCause } = readSafeVoiceRuntimeFailureFacts(error);
    return error instanceof ScopedRpcSocketConnectionTimeoutError
        || (code === RPC_ERROR_CODES.OUTCOME_UNKNOWN && isBrowserOffline())
        || code === SERVER_UNREACHABLE_ERROR_CODE
        || Boolean(failureCause && 'errorCode' in failureCause && failureCause.errorCode === SERVER_UNREACHABLE_ERROR_CODE);
}
