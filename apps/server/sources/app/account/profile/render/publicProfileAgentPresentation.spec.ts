import { describe, expect, it } from 'vitest';

import { createPublicProfileAgentPresentation } from './publicProfileAgentPresentation';

describe('public profile Agent presentation', () => {
    it('names Agents from the catalog and keeps the neutral only for unattributed usage', () => {
        const agent = createPublicProfileAgentPresentation({ agentMix: [
            { agentId: 'codex', share: 0.6, coverage: { status: 'partial', method: 'runtime' } },
            { agentId: 'custom-acp', share: 0.4, coverage: { status: 'partial', method: 'runtime' } },
        ] }, 'dark', () => 'ramp');
        expect(agent('legacy')).toEqual({ id: 'legacy', name: 'Unknown', color: '#6C625D' });
        expect(agent('codex')).toEqual({ id: 'codex', name: 'Codex', color: '#3987e5' });
        expect(agent('custom-acp')).toMatchObject({ id: 'custom-acp', name: 'Custom ACP Agent' });
        expect(agent('custom-acp').color).not.toBe('#6C625D');
    });
});
