import { core } from 'zod/mini';

import { AccountEncryptionCurrentnessReadinessError } from '@/sync/api/account/accountEncryptionCurrentnessReadinessError';
import { HappyError } from '@/utils/errors/errors';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/sync-client';
import { isTransientConnectivityError, readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export type AccountStorageCurrentnessUnavailableReason =
    | 'encryption-material-unavailable'
    | 'scope-retired'
    | 'unauthorized'
    | 'forbidden'
    | 'unsupported'
    | 'unreachable';

/** The Account-storage owner’s typed currentness refusal, shared by readers and custody adapters. */
export class AccountStorageCurrentnessUnavailableError extends Error {
    constructor(
        readonly cause?: unknown,
        readonly reason: AccountStorageCurrentnessUnavailableReason = 'unreachable',
        readonly code: 'account_storage_currentness_unavailable' | 'action_home_signed_out' = 'account_storage_currentness_unavailable',
    ) {
        super(code === 'action_home_signed_out' ? code : 'Account storage currentness is unavailable');
        this.name = 'AccountStorageCurrentnessUnavailableError';
        Object.assign(this, projectActionExecuteFailure({ ok: false, errorCode: code, error: this.message }));
    }
}

export type AccountStorageReadFailureReason = AccountStorageCurrentnessUnavailableReason
    | 'cancelled'
    /** The read failed for another reason: the Home may well have answered. Never shown as offline. */
    | 'failed'
    | 'account-mode-mismatch'
    | 'invalid-stored-content';

function authorizationDenialReason(error: unknown): 'unauthorized' | 'forbidden' | null {
    if (!(error instanceof HappyError)) return null;
    return error.status === 401 ? 'unauthorized' : error.status === 403 ? 'forbidden' : null;
}

/**
 * The currentness reader writes one code for four facts. Only an unreachable or busy Home is retryable offline;
 * a readiness refusal or incomplete answer means this device cannot open the Account's data, and a Home without
 * the route cannot answer at all.
 */
function classifyAccountEncryptionCurrentnessRefusal(error: HappyError): AccountStorageCurrentnessUnavailableReason {
    if (error instanceof AccountEncryptionCurrentnessReadinessError) return 'encryption-material-unavailable';
    if (error.status === 404 && error.kind === 'config') return 'unsupported';
    if (error.status === 200 && error.kind === 'server') return 'encryption-material-unavailable';
    return 'unreachable';
}

/** Private catalog readers share the Account admission boundary, not an offline fallback. */
export function classifyAccountStorageReadFailure(error: unknown, signal?: AbortSignal): AccountStorageReadFailureReason {
    if (signal?.aborted) return 'cancelled';
    if (error instanceof AccountStorageCurrentnessUnavailableError) return error.reason;
    const denial = authorizationDenialReason(error);
    if (denial) return denial;
    if (error instanceof HappyError && error.code === 'account-encryption-currentness-unavailable') {
        return classifyAccountEncryptionCurrentnessRefusal(error);
    }
    const code = error !== null && typeof error === 'object' && 'code' in error ? error.code
        : error instanceof Error ? error.message : undefined;
    switch (code) {
        case 'action_account_scope_changed': case 'action_home_not_found': case 'scope-retired':
            return 'scope-retired';
        // Nobody is signed in to this Home any more, for example after it refused the sign-in one read ago.
        case 'action_home_signed_out': case 'not_authenticated': case 'unauthorized': return 'unauthorized';
        case 'forbidden': case 'unsupported': case 'account-mode-mismatch': case 'encryption-material-unavailable':
        case 'invalid-stored-content': return code;
        case 'account_storage_currentness_unavailable': case 'account_encryption_currentness_unavailable':
        case 'account-encryption-recovery-required': case 'account_settings_encryption_material_unavailable':
        case ACCOUNT_MODE_DOWNGRADE_UNVERIFIED:
            return 'encryption-material-unavailable';
        // An Artifact this person cannot read: no readable content or key for them on the Home, or content this app cannot open.
        case 'account_settings_content_invalid': case 'account_settings_content_unreadable':
        case 'content_unavailable': case 'artifact_content_unavailable':
            return 'invalid-stored-content';
        case 'unreachable': case 'server_unreachable': return 'unreachable';
        default:
            if (error instanceof core.$ZodError) return 'invalid-stored-content';
            return isTransientConnectivityError(error) || readServerUnreachableFetchCode(error) ? 'unreachable' : 'failed';
    }
}
