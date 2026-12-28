import {
    SPAWN_SESSION_ERROR_CODES,
    normalizeSpawnSessionErrorDetail as normalizeProtocolSpawnSessionErrorDetail,
    type SpawnSessionErrorCode,
    type SpawnSessionErrorDetail,
    type SpawnSessionResult,
} from '@happier-dev/protocol/spawnSession';
import { isSocketIoAckTimeoutError } from '@happier-dev/sync-client';

import { t } from '@/text';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSpawnSessionErrorCode(value: unknown): value is SpawnSessionErrorCode {
    if (typeof value !== 'string') return false;
    return (Object.values(SPAWN_SESSION_ERROR_CODES) as string[]).includes(value);
}

/**
 * Carry only a RECOGNIZED structured spawn-error detail through normalization. Unknown/legacy detail
 * shapes are dropped so the UI never reacts to a detail it cannot interpret (D2: additive + safe).
 */
function normalizeSpawnSessionErrorDetail(value: unknown): SpawnSessionErrorDetail | undefined {
    return normalizeProtocolSpawnSessionErrorDetail(value);
}

function buildSpawnSessionErrorResult(params: Readonly<{
    errorCode: unknown;
    errorMessage: string;
    errorDetail?: unknown;
}>): Extract<SpawnSessionResult, { type: 'error' }> {
    const errorDetail = normalizeSpawnSessionErrorDetail(params.errorDetail);
    // session.open reports a refused resume attempt with its Action-level code.
    const errorCode = params.errorCode === 'resume_failed'
        ? SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED
        : isSpawnSessionErrorCode(params.errorCode) ? params.errorCode : SPAWN_SESSION_ERROR_CODES.UNEXPECTED;
    return {
        type: 'error',
        errorCode,
        errorMessage: params.errorMessage,
        ...(errorDetail ? { errorDetail } : {}),
    };
}

export function normalizeSpawnSessionResult(value: unknown): SpawnSessionResult {
    if (!isPlainObject(value)) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: 'Malformed spawn result',
        };
    }

    const type = value.type;
    if (type === 'success') {
        const sessionId = typeof value.sessionId === 'string' && value.sessionId.trim().length > 0
            ? value.sessionId.trim()
            : undefined;
        const spawnNonce = typeof value.spawnNonce === 'string' && value.spawnNonce.trim().length > 0
            ? value.spawnNonce.trim()
            : undefined;
        const sessionIdStatus = value.sessionIdStatus === 'pending' || value.sessionIdStatus === 'available'
            ? value.sessionIdStatus
            : value.status === 'pending'
                ? 'pending'
                : undefined;
        return {
            type: 'success',
            ...(sessionId ? { sessionId } : {}),
            ...(spawnNonce ? { spawnNonce } : {}),
            ...(sessionIdStatus ? { sessionIdStatus } : {}),
        };
    }

    if (type === 'requestToApproveDirectoryCreation') {
        const directory = typeof value.directory === 'string' ? value.directory : '';
        if (!directory) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'Missing directory in spawn result',
            };
        }
        return { type: 'requestToApproveDirectoryCreation', directory };
    }

    if (type === 'error') {
        const errorMessage = typeof value.errorMessage === 'string' ? value.errorMessage : 'Failed to spawn session';
        return buildSpawnSessionErrorResult({ errorCode: value.errorCode, errorMessage, errorDetail: value.errorDetail });
    }

    if (value.success === false || value.ok === false) {
        const errorMessage = typeof value.errorMessage === 'string'
            ? value.errorMessage
            : typeof value.error === 'string'
                ? value.error
                : 'Failed to spawn session';
        return buildSpawnSessionErrorResult({ errorCode: value.errorCode, errorMessage, errorDetail: value.errorDetail });
    }

    return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: t('toolView.pending.unknownDescription'),
    };
}
