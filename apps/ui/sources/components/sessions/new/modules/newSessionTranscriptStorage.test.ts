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
    it.each(['claude', 'codex', 'opencode', 'kiro', 'acme.agent'])('is not offered for %s, whatever the Agent declares', (agentId) => {
        publishProjectedAgentUiBehaviorDescriptors({
            machineId: 'machine-a',
            descriptorsByAgentId: {
                'acme.agent': {
                    kind: 'plugin.ui.v1', pluginId: 'acme', agentId: 'acme.agent', version: 1,
                    behavior: { newSession: { transcriptStorageModes: ['persisted', 'direct'] } },
                },
            },
        });

        expect(supportsDirectTranscriptStorageForNewSession({ agentId, machineId: 'machine-a', settings: {} })).toBe(false);
    });
});
