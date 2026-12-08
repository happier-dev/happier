import { describe, expect, it } from 'vitest';
import { WorkflowStepExecutionSelectionSchema } from '@happier-dev/protocol/workflows/workflowV1';

import {
  readLocalConversationVoiceSettings,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';

import {
  applyVoiceAgentRunnerChange,
  projectVoiceAgentRunnerSelection,
} from './voiceAgentRunnerSelection';

const CLAUDE = 'agent:happier.agent.claude/claude';
const CODEX = 'agent:happier.agent.codex/codex';
const entry = (agentId: 'claude' | 'codex') => ({
  agentId,
  backendTargetKey: agentId === 'claude' ? CLAUDE : CODEX,
  identity: { pluginId: `happier.agent.${agentId}`, localId: agentId },
  projectionGeneration: null,
  isBuiltIn: true,
});
const resolveCatalogEntry = (key: string) =>
  key === CLAUDE ? entry('claude') : key === CODEX ? entry('codex') : null;
const target = (agentId: string) => ({
  kind: 'agent' as const,
  identity: { pluginId: `happier.agent.${agentId}`, localId: agentId },
});
const effort = (value: string) => ({
  v: 1 as const,
  updatedAt: 1,
  overrides: { reasoning_effort: { value, updatedAt: 1 } },
});

function voiceWithAgent(agent: Record<string, unknown>): VoiceSettings {
  const base = voiceSettingsParse({ providerId: 'local_conversation' });
  const cfg = readLocalConversationVoiceSettings(base);
  return writeLocalConversationVoiceSettings(base, {
    ...cfg,
    conversationMode: 'agent',
    agent: { ...cfg.agent, ...agent } as typeof cfg.agent,
  });
}
const agentOf = (voice: VoiceSettings) =>
  readLocalConversationVoiceSettings(voice).agent;

describe('Voice agent runner selection', () => {
  it('projects the fixed Voice agent, its model, effort and route as the shared engine selection', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'claude',
      agentTargetKey: CLAUDE,
      chatModelSource: 'custom',
      chatModelId: 'sonnet',
      chatModelSelection: {
        agentTargetKey: CLAUDE,
        providerConnectionId: null,
        modelId: 'sonnet',
      },
      sessionConfigOptionOverrides: effort('high'),
      connectedServices: null,
    });
    const selection = WorkflowStepExecutionSelectionSchema.parse(
      projectVoiceAgentRunnerSelection(agentOf(voice)),
    );
    expect(selection).toMatchObject({
      agentTarget: target('claude'),
      modelSelection: { ref: { agentTargetKey: CLAUDE, modelId: 'sonnet' } },
      sessionConfigOptionOverrides: {
        overrides: { reasoning_effort: { value: 'high' } },
      },
      connectedServices: null,
    });
  });

  it('has no engine while the Voice agent still follows the session, and choosing one fixes it', () => {
    const voice = voiceWithAgent({ agentSource: 'session' });
    expect(
      projectVoiceAgentRunnerSelection(agentOf(voice)).agentTarget,
    ).toBeUndefined();
    const next = applyVoiceAgentRunnerChange(
      voice,
      { agentTarget: target('codex') },
      { resolveCatalogEntry },
    );
    expect(next && agentOf(next)).toMatchObject({
      agentSource: 'agent',
      agentId: 'codex',
      agentTargetKey: CODEX,
      chatModelId: 'default',
    });
  });

  it('keeps a model, its effort and its credential together in one write', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'claude',
      agentTargetKey: CLAUDE,
    });
    const next = applyVoiceAgentRunnerChange(
      voice,
      {
        modelSelection: {
          v: 1,
          updatedAt: 2,
          ref: {
            agentTargetKey: CLAUDE,
            providerConnectionId: null,
            modelId: 'opus',
          },
        },
        sessionConfigOptionOverrides: effort('medium'),
      },
      { resolveCatalogEntry },
    );
    expect(next && agentOf(next)).toMatchObject({
      chatModelSource: 'custom',
      chatModelId: 'opus',
      chatModelSelection: { modelId: 'opus' },
      sessionConfigOptionOverrides: {
        overrides: { reasoning_effort: { value: 'medium' } },
      },
    });
  });

  it('stores a brokered Team model as the Voice Team tuple and projects it back', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'codex',
      agentTargetKey: CODEX,
    });
    const next = applyVoiceAgentRunnerChange(
      voice,
      {
        modelSelection: null,
        teamCredentialBindings: [
          {
            v: 1,
            slot: { kind: 'provider_model' },
            resourceId: 'muse',
            teamId: 'team-b',
            expectedResourceRevision: 1,
            deliveryMode: 'brokered',
            providerModelSelection: {
              agentTargetKey: CODEX,
              modelId: 'muse-1',
              executionMachineId: 'machine-a',
            },
          },
        ],
      },
      { resolveCatalogEntry },
    );
    expect(next && agentOf(next).chatModelSelection).toMatchObject({
      kind: 'team_credential_provider_model',
      teamId: 'team-b',
      resourceId: 'muse',
      modelId: 'muse-1',
    });
    expect(
      projectVoiceAgentRunnerSelection(agentOf(next!)).modelSelection,
    ).toMatchObject({
      v: 2,
      ref: { source: 'team_resource', resourceId: 'muse' },
    });
  });

  it('switching Agents does not carry the outgoing model, effort or route along', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'claude',
      agentTargetKey: CLAUDE,
      chatModelId: 'opus',
      chatModelSelection: {
        agentTargetKey: CLAUDE,
        providerConnectionId: null,
        modelId: 'opus',
      },
      sessionConfigOptionOverrides: effort('high'),
      connectedServices: null,
    });
    const next = applyVoiceAgentRunnerChange(
      voice,
      { agentTarget: target('codex') },
      { resolveCatalogEntry },
    );
    const agent = agentOf(next!);
    expect(agent).toMatchObject({
      agentTargetKey: CODEX,
      chatModelId: 'default',
      chatModelSelection: null,
    });
    expect(agent.sessionConfigOptionOverrides).toBeUndefined();
    expect(agent.connectedServices).toBeUndefined();
  });

  it('refuses an engine the catalog does not offer and leaves the settings unchanged', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'claude',
      agentTargetKey: CLAUDE,
    });
    expect(
      applyVoiceAgentRunnerChange(
        voice,
        { agentTarget: target('ghost') },
        { resolveCatalogEntry },
      ),
    ).toBeNull();
  });

  it('writes the Auth route alone without touching the model', () => {
    const voice = voiceWithAgent({
      agentSource: 'agent',
      agentId: 'claude',
      agentTargetKey: CLAUDE,
      chatModelSource: 'session',
    });
    const next = applyVoiceAgentRunnerChange(
      voice,
      { connectedServices: null },
      { resolveCatalogEntry },
    );
    expect(next && agentOf(next)).toMatchObject({
      connectedServices: null,
      chatModelSource: 'session',
    });
  });
});
