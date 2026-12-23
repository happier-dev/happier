import { describe, expect, it } from 'vitest';
import { projectResourceRequesterContext } from './daemonContributionRegistryProjection';

describe('Resource requester projection', () => {
    it.each(['present_user', 'account_automation'] as const)('preserves %s when neither caller is a Session agent', async authority => {
        expect(await projectResourceRequesterContext({ callerAuthority: authority, signal: new AbortController().signal })).toEqual({ agentCaller: false, authority });
    });
});
