import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { resolveSessionSpawnNewResultFailureMessage } from './sessionSpawnFailurePresentation';

function read(code: string, message: string, failureCause?: Readonly<Record<string, unknown>>): string {
    return resolveSessionSpawnNewResultFailureMessage({
        type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { kind: 'launch_error', code, message, ...(failureCause ? { failureCause: failureCause as never } : {}) },
    }, undefined, 'details');
}

describe('a start the Machine could not make because the Home did not answer', () => {
    const homeAway = t('workflows.readState.storageBody');

    it.each([
        ['ECONNREFUSED', 'Home identity probe returned 503', undefined],
        ['preparation_pending', 'Agent native Session construction failed', { phase: 'client_start', failureReason: 'unknown', code: 'preparation_pending' }],
        ['project_account_rows_unavailable', 'Agent native Session construction failed: project_account_rows_unavailable', {
            phase: 'client_start', failureReason: 'unknown', providerErrorCode: 'project_account_rows_unavailable', retryable: false,
        }],
    ])('says so for %s instead of the machine text', (code, message, cause) => {
        expect(read(code, message, cause)).toBe(homeAway);
    });

    it('does not blame the Home for the Agent’s own server or for a missing key', () => {
        expect(read('ECONNREFUSED', 'connect ECONNREFUSED', { phase: 'thread_open', failureReason: 'unknown', code: 'ECONNREFUSED' })).not.toContain(homeAway);
        expect(read('preparation_pending', 'This Machine needs Account encryption access.', { phase: 'client_start', failureReason: 'unknown', code: 'encryption-material-unavailable' }))
            .not.toContain(homeAway);
    });

    it('stays honestly unknown, without the internal sentence, for a code it does not know', () => {
        expect(read('something_new', 'Agent native Session construction failed')).toBe(t('newSession.failedToStart'));
    });
});
