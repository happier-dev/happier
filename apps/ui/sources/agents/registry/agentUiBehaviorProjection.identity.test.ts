import { describe, expect, it } from 'vitest';

import { resolveAgentUiBehavior } from './registryUiBehavior';
import { resolveBundledAgentUiBehaviorProjection } from './agentUiBehaviorProjection';

describe('Agent UI behavior identity boundaries', () => {
    it('keeps an external Agent neutral rather than projecting it as a bundled Agent', () => {
        expect(resolveBundledAgentUiBehaviorProjection('acme.agent')).toBeNull();
        expect(resolveAgentUiBehavior('acme.agent').agentId).toBeUndefined();
    });
});
