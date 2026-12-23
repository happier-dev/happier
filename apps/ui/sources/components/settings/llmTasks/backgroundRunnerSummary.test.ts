import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { LlmTaskRunnerConfigV1Schema } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { describe, expect, it } from 'vitest';

import { backgroundRunnerSummary } from './backgroundRunnerSummary';

const agentTargetKey = buildBackendTargetKeyV2(AgentExecutionTargetV1Schema.parse({ kind: 'agent',
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }));
const runner = (modelId: string, providerConnectionId: string | null = null) => LlmTaskRunnerConfigV1Schema.parse({
    v: 1, modelSelection: { agentTargetKey, providerConnectionId, modelId }, permissionMode: 'no_tools',
});

describe('backgroundRunnerSummary', () => {
    it("names the chosen model as the Agent's catalog does", () => {
        expect(backgroundRunnerSummary(runner('claude-sonnet-5-5'), 'auto')).toBe('Sonnet 5.5');
    });

    it('keeps the id of a model no catalog names, and of one reached through a connection', () => {
        expect(backgroundRunnerSummary(runner('my-own-model'), 'auto')).toBe('my-own-model');
        expect(backgroundRunnerSummary(runner('claude-sonnet-5-5', 'connection-1'), 'auto')).toBe('claude-sonnet-5-5');
    });
});
