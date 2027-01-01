import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { presentCapabilityInvokeFailure } from './presentCapabilityInvokeFailure';

describe('presentCapabilityInvokeFailure', () => {
    it.each([
        ['agent_isolation_unavailable', 'errors.agentIsolationUnavailable'],
        ['member_not_prepared', 'newSession.requesterFoldersSetupPending'],
    ] as const)('says what separate users need instead of pointing to Provider settings (%s)', (errorCode, key) => {
        expect(presentCapabilityInvokeFailure({ errorCode })).toBe(t(key));
    });

    it('keeps the code of a reason it has no words for', () => {
        expect(presentCapabilityInvokeFailure({ errorCode: 'some_unfamiliar_code' })).toContain('(some_unfamiliar_code)');
    });
});
