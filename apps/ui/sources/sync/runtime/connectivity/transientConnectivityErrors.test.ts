import { describe, expect, it } from 'vitest';

import { HappyError } from '@/utils/errors/errors';
import { ServerReachabilityOfflineError, ServerReachabilityWaitTimeoutError } from './serverReachabilitySupervisorPool';
import { SERVER_UNREACHABLE_ERROR_CODE, isExplicitlyRetryableError, isTransientConnectivityError, readServerUnreachableFetchCode, shouldRetryError } from './transientConnectivityErrors';

describe('connectivity retry policy', () => {
    it('recognizes native fetch failure at the shared owner', () => {
        expect(isTransientConnectivityError(new TypeError('Network request failed'))).toBe(true);
    });

    it('reads a request held back because the Home is offline as an unreachable Home', () => {
        expect(readServerUnreachableFetchCode(new ServerReachabilityOfflineError('Server unreachable'))).toBe(SERVER_UNREACHABLE_ERROR_CODE);
        expect(readServerUnreachableFetchCode(new ServerReachabilityWaitTimeoutError())).toBe(SERVER_UNREACHABLE_ERROR_CODE);
        expect(readServerUnreachableFetchCode(new Error('Server request refused'))).toBeNull();
    });

    it('keeps explicit endpoint-offline and terminal auth failures terminal', () => {
        expect(shouldRetryError(new HappyError('offline', true, { kind: 'network', code: 'endpoint_offline' }))).toBe(false);
        expect(shouldRetryError(new HappyError('auth', false, { kind: 'auth', code: 'not_authenticated' }))).toBe(false);
    });

    it('does not treat a non-network TypeError as a retryable transport failure', () => {
        expect(isExplicitlyRetryableError(new TypeError('Invalid URL'))).toBe(false);
        expect(isExplicitlyRetryableError(new TypeError('Network request failed'))).toBe(true);
        expect(isExplicitlyRetryableError(new HappyError('temporarily unavailable', true, { kind: 'server' }))).toBe(true);
    });
});
