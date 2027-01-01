import { expect, it } from 'vitest';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { t } from '@/text';

import { formatAgentLikeIdForDisplay } from './formatAgentLikeIdForDisplay';

it('names an Agent the person does not have without its internal id', () => {
    for (const id of ['happier.agent.custom-acp/custom-acp', 'custom-acp', 'customAcp', 'acp:stand-in',
        buildBackendTargetKeyV2(buildConfiguredAcpAgentSelectionV1('stand-in').agentTarget)]) {
        expect(formatAgentLikeIdForDisplay(id)).toBe(t('crews.customAgent'));
        expect(resolveAgentCatalogTitle(id)).toBe(t('crews.customAgent'));
    }
    expect(formatAgentLikeIdForDisplay('acme.tools/review-helper')).toBe('Review Helper');
    expect(formatAgentLikeIdForDisplay('agent:acme.tools/review-helper')).toBe('Review Helper');
    expect(formatAgentLikeIdForDisplay('claude')).toBe('Claude');
});

it('formats unknown Agent ids into readable names', () => {
    expect(formatAgentLikeIdForDisplay('acme.review-backend.v2')).toBe('Acme Review Backend V2');
    expect(formatAgentLikeIdForDisplay('  plugin_backend  ')).toBe('Plugin Backend');
    expect(formatAgentLikeIdForDisplay('')).toBe('Unknown Backend');
});

it('names an Agent a 0.2 draft still holds without its registry id', () => {
    const target = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'goose' });
    if (target.kind !== 'backend') throw new Error('Expected the configured Goose definition');
    expect(formatAgentLikeIdForDisplay(target.backendId)).toBe('Goose');
    expect(resolveAgentCatalogTitle(target.backendId)).toBe('Goose');
});
