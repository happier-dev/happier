import { expect, it } from 'vitest';

import { t } from '@/text';
import {
    resolveSessionSpawnNewActionFailureMessage,
    resolveSessionSpawnNewOperationFailureMessage,
    resolveSessionSpawnNewResultFailureMessage,
} from './sessionSpawnFailurePresentation';

it('says that a start somebody stopped was cancelled, not that it failed', () => {
    const cancelled = t('inbox.actionOperations.status.cancelled');
    expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'action_cancelled', error: 'action_cancelled' })).toBe(cancelled);
    expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'action_cancelled', error: 'action_cancelled' }, 'details')).toBe(cancelled);
    expect(resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'cancelled', retryable: false })).toBe(cancelled);
    expect(resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode: 'action_cancelled', error: 'action_cancelled' } })).toBe(cancelled);
});
