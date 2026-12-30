import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

export function createNotAuthenticatedError(status?: 401 | 403, requestId?: string): HappyError {
    return new HappyError(t('session.accountSignedOut.detail'), false, {
        status,
        kind: 'auth',
        code: 'not_authenticated',
        requestId,
    });
}

export function isAuthenticationResponseStatus(status: unknown): status is 401 | 403 {
    return status === 401 || status === 403;
}

export function isTerminalAuthError(error: unknown): boolean {
    if (error instanceof HappyError) {
        return error.kind === 'auth' && (error.canTryAgain === false || error.code === 'not_authenticated');
    }
    if (!error || typeof error !== 'object') {
        return false;
    }
    const candidate = error as {
        canTryAgain?: unknown;
        code?: unknown;
        kind?: unknown;
    };
    return (
        candidate.kind === 'auth'
        && (candidate.canTryAgain === false || candidate.code === 'not_authenticated')
    );
}
