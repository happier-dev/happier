import { afterEach, describe, expect, it } from 'vitest';

import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { resetDynamicModelProbeCacheForTests, writeDynamicModelProbeCacheSuccess } from '@/sync/domains/models/dynamicModelProbeCache';

import { describeRoleEngineChoice, resolveRoleEngineTargetKey } from './useRoleEnginePresentation';

describe('describeRoleEngineChoice', () => {
    afterEach(resetDynamicModelProbeCacheForTests);

    it('names the model and effort with the Agent catalog words, not raw ids', () => {
        expect(describeRoleEngineChoice('claude', {
            agentTargetKey: 'agent:claude', modelId: 'claude-sonnet-4-6', effort: 'low',
        })).toEqual({ model: 'Sonnet 4.6', effort: 'Low' });
    });

    it('reads the Agent from the engine key while the Agent catalog is not loaded', () => {
        expect(describeRoleEngineChoice(null, {
            agentTargetKey: 'backend:claude', modelId: 'claude-sonnet-4-6', effort: 'low',
        })).toEqual({ model: 'Sonnet 4.6', effort: 'Low' });
    });

    it('names a Provider model the Agent itself does not declare', () => {
        expect(describeRoleEngineChoice('claude', { agentTargetKey: 'agent:claude', modelId: 'glm-4.7' }).model).toBe('GLM-4.7');
    });

    it('names a model by the list last read from the same Agent on the same Home, and by no other', () => {
        const scope = { serverId: 'home-a', accountId: 'account-a' };
        const engine = { agentTargetKey: resolveRoleEngineTargetKey('agent:opencode'), modelId: 'mimo-v2.6-flash-free' };
        const remember = (serverId: string, name: string) => writeDynamicModelProbeCacheSuccess(buildDynamicModelProbeCacheKey({
            machineId: 'machine-a', targetKey: engine.agentTargetKey, providerConnectionId: null, serverId,
        })!, { availableModels: [{ id: engine.modelId, name }], supportsFreeform: true });
        remember('home-b', 'Other Home name');
        expect(describeRoleEngineChoice('opencode', engine, scope).model).toBe('mimo-v2.6-flash-free');
        remember('home-a', 'MiMo V2.6 Flash Free');
        expect(describeRoleEngineChoice('opencode', engine, scope).model).toBe('MiMo V2.6 Flash Free');
    });

    it('keeps an id the catalog cannot name rather than inventing one', () => {
        expect(describeRoleEngineChoice('claude', {
            agentTargetKey: 'agent:claude', modelId: 'claude-private-preview', effort: 'turbo',
        })).toEqual({ model: 'claude-private-preview', effort: 'turbo' });
        expect(describeRoleEngineChoice(null, { agentTargetKey: 'agent:unknown' })).toEqual({ model: null, effort: null });
    });
});
