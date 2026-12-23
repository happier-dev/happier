import { describe, expect, it } from 'vitest';

import { readSessionConnectedAccountRouteBindings } from './readSessionConnectedAccountRouteBindings';

const purpose = { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose: 'openrouter-upstream' };
const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
const selection = { source: 'connected_account' as const, agentTargetKey: 'agent:happier.agent.opencode/opencode',
    modelId: 'openai/gpt-5', endpointTemplateId: 'cliproxyapi-openai-responses', purpose };
const metadata = (binding: unknown) => ({ connectedServices: { v: 2, bindingsByServiceId: {
    'happier.provider.openrouter/openrouter-api-key': binding } } });

describe('readSessionConnectedAccountRouteBindings', () => {
    it('reads the account a Session runs on from its own bindings before any Machine projection arrives', () => {
        const read = (binding: unknown) => readSessionConnectedAccountRouteBindings({ selection, metadata: metadata(binding), agentId: 'opencode', projection: null });
        expect(read({ source: 'connected', selection: 'profile', profileId: 'mine' }))
            .toEqual([{ purpose, target: { kind: 'account', account: { service, accountId: 'mine' } } }]);
        expect(read({ source: 'connected', selection: 'group', groupId: 'pool', profileId: 'mine' }))
            .toEqual([{ purpose, target: { kind: 'group', service, groupId: 'pool' } }]);
        expect(read({ source: 'native' })).toEqual([]);
    });

    it('names no account for another purpose or a route without a connected account', () => {
        const connected = metadata({ source: 'connected', selection: 'profile', profileId: 'mine' });
        expect(readSessionConnectedAccountRouteBindings({ selection: { ...selection, purpose: { ...purpose, purpose: 'gemini-upstream' } },
            metadata: connected, agentId: 'opencode', projection: null })).toEqual([]);
        expect(readSessionConnectedAccountRouteBindings({ selection: null, metadata: connected, agentId: 'opencode', projection: null })).toEqual([]);
    });
});
