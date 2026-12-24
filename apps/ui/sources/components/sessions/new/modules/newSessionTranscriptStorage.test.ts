import { afterEach, describe, expect, it } from 'vitest';

import {
    clearProjectedAgentUiBehaviorDescriptors,
    publishProjectedAgentUiBehaviorDescriptors,
} from '@/agents/registry/agentUiBehaviorProjection';

import { supportsDirectTranscriptStorageForNewSession } from './newSessionTranscriptStorage';

afterEach(() => {
    clearProjectedAgentUiBehaviorDescriptors();
});

describe('Direct storage for a new Session', () => {
    it.each([
        ['claude', true], ['codex', true], ['opencode', true], ['kiro', false], ['acme.agent', false],
    ])('is offered for %s: %s, whatever the Agent declares', (agentId, offered) => {
        publishProjectedAgentUiBehaviorDescriptors({
            machineId: 'machine-a',
            descriptorsByAgentId: {
                'acme.agent': {
                    kind: 'plugin.ui.v1', pluginId: 'acme', agentId: 'acme.agent', version: 1,
                    behavior: { newSession: { transcriptStorageModes: ['persisted', 'direct'] } },
                },
            },
        });

        expect(supportsDirectTranscriptStorageForNewSession({ agentId, machineId: 'machine-a', settings: {} })).toBe(offered);
    });
});
