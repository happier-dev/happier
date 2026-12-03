import { describe, expect, it, vi } from 'vitest';

import { runEphemeralExecutionRunTextPromptWithRunnerConfig, runLlmTaskTextPrompt } from './textPromptWithRunnerConfig';
import { LlmTaskRunnerUnavailableError } from './llmTaskRunner';
import { SessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';

const CODEX = 'agent:happier.agent.codex/codex';
const CLAUDE = 'agent:happier.agent.claude/claude';

function startSucceeds() {
  return vi.fn(async (_input: unknown, _context: unknown) => ({
    ok: true as const,
    result: { runId: 'run_1', wait: { ok: true, status: 'succeeded', result: { latestToolResult: 'ok' } } },
  }));
}

describe('background task text prompts', () => {
  it('dispatches a configured Team model through the canonical Run Team carrier', async () => {
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const ref = { source: 'team_resource' as const, agentTargetKey, modelId: 'team-model',
      resourceId: 'team-resource', teamId: 'team', expectedResourceRevision: 3, deliveryMode: 'brokered' as const };
    const runner = { v: 1 as const, modelSelection: SessionModelRefSchema.parse(ref) };
    let admitted: ReturnType<typeof ExecutionRunStartRequestSchema.parse> | undefined;
    const executeStart = async (input: unknown) => {
      admitted = ExecutionRunStartRequestSchema.parse(input);
      return { ok: true as const,
        result: { runId: 'team-run', wait: { ok: true, status: 'succeeded', result: { latestToolResult: 'Team answer' } } } };
    };
    const params = { runner, sessionId: 'team-parent', permissionMode: 'no_tools' as const,
      intent: 'task' as const, prompt: 'Return OK', executeStart };
    await expect(runEphemeralExecutionRunTextPromptWithRunnerConfig(params)).resolves.toBe('Team answer');
    expect(admitted).toMatchObject({ teamCredentialModel: { kind: 'team_credential_provider_model',
      agentTargetKey, modelId: 'team-model', resourceId: 'team-resource', teamId: 'team',
      expectedResourceRevision: 3, deliveryMode: 'brokered' } });
    expect(admitted).not.toHaveProperty('modelSelection');
  });

  it('starts a configured ACP runner through the canonical action instead of constructing a local runtime', async () => {
    const executeStart = startSucceeds();
    await expect(runEphemeralExecutionRunTextPromptWithRunnerConfig({
      sessionId: 'sess-1',
      runner: { v: 1, modelSelection: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot', providerConnectionId: null, modelId: 'default' } },
      permissionMode: 'no_tools',
      intent: 'task',
      prompt: 'Return OK',
      executeStart,
    })).resolves.toBe('ok');

    expect(executeStart).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' },
      intent: 'task',
      permissionMode: 'no_tools',
      waitForCompletion: true,
    }), { surface: 'cli', authority: 'account_automation', defaultSessionId: 'sess-1' });
  });

  it('runs Auto on the ready model the owner picks, with its connected route, effort and permission', async () => {
    const executeStart = startSucceeds();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
    await runLlmTaskTextPrompt({
      task: 'memory_hints', choice: { v: 1, mode: 'auto', permissionMode: 'read_only' }, sessionAgentTargetKey: CODEX,
      sessionId: null, intent: 'memory_hints', prompt: 'Summarize', executeStart,
      readCandidates: async () => ({ unavailableAgents: [], candidates: [
        { modelSelection: { agentTargetKey: CLAUDE, providerConnectionId: null, modelId: 'claude-haiku-5-5' }, title: 'Haiku', costTier: 'low', structuredOutput: 'supported' },
        { modelSelection: { agentTargetKey: CODEX, providerConnectionId: null, modelId: 'gpt-6-luna' }, title: 'Luna', costTier: 'low', structuredOutput: 'supported', connectedServices },
      ] }),
    });
    expect(executeStart).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: null,
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: { agentTargetKey: CODEX, providerConnectionId: null, modelId: 'gpt-6-luna' },
      connectedServices,
      permissionMode: 'read_only',
    }), expect.anything());
  });

  it('fails with a typed reason and starts nothing when no Agent is ready', async () => {
    const executeStart = startSucceeds();
    const unavailableAgents = [{ agentTargetKey: CLAUDE, reason: 'sign_in_required' as const }];
    const run = runLlmTaskTextPrompt({ task: 'session_replay_summary', choice: null, sessionId: 'sess-1', intent: 'task', prompt: 'x',
      executeStart, readCandidates: async () => ({ candidates: [], unavailableAgents }) });
    await expect(run).rejects.toBeInstanceOf(LlmTaskRunnerUnavailableError);
    await expect(run).rejects.toMatchObject({ code: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_ready_agent', unavailableAgents });
    expect(executeStart).not.toHaveBeenCalled();
  });
});
