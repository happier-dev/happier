import { describe, expect, it } from 'vitest';

import type { ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import type { TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/providerModelSelectionV1.js';
import { prepareBorrowedBackgroundRunModelV1 } from './borrowedPoolModelV1.js';

describe('prepareBorrowedBackgroundRunModelV1', () => {
    it('keeps the same personal default when a shared Pool is saved or named', async () => {
        const poolKey = 'happier.agent.codex/openai-codex';
        const personalKey = 'example.agent.sign-in/personal';
        const poolChoice = { source: 'connected', selection: 'group', groupId: 'main' } as const;
        const personalChoice = { source: 'connected', selection: 'profile', profileId: 'my-account' } as const;
        const defaults: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [poolKey]: poolChoice,
            [personalKey]: personalChoice,
        } };
        const selection: TeamCredentialProviderModelSelectionV1 = {
            kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'lent-model',
            expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.codex/codex',
            modelId: 'team-model', deliveryMode: 'brokered',
        };
        const ports: Parameters<typeof prepareBorrowedBackgroundRunModelV1>[1] = {
            async readDefault(_target, serviceIds) {
                if (!serviceIds) return defaults;
                return { v: 2, bindingsByServiceId: Object.fromEntries(
                    Object.entries(defaults.bindingsByServiceId).filter(([id]) => serviceIds.has(id)),
                ) };
            },
            async readPoolMember(group) {
                if (group.groupId !== poolChoice.groupId) return null;
                return { kind: 'shared', poolName: 'Main', teamCredential: { teamId: 'team', resourceId: 'lent-model' } };
            },
            async selectBorrowedPoolModel() { return selection; },
        };
        const start = { sessionId: null, backendTarget: { kind: 'builtInAgent', agentId: 'codex' } };
        const saved = await prepareBorrowedBackgroundRunModelV1(start, ports);
        const named = await prepareBorrowedBackgroundRunModelV1({
            ...start,
            connectedServices: { v: 2, bindingsByServiceId: { [poolKey]: poolChoice } },
            connectedServicesDefaultServiceIds: [personalKey],
        }, ports);

        expect(saved).toEqual(named);
        expect(saved).toEqual({
            input: {
                ...start,
                connectedServices: { v: 2, bindingsByServiceId: { [personalKey]: personalChoice } },
                connectedServicesDefaultServiceIds: [],
                teamCredentialModel: selection,
            },
            defaultsByAgentTargetKey: {},
        });
    });
});
