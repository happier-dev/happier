import { expect, it, vi } from 'vitest';
import { readAcpConfigOptionIntentFromMetadata } from '@happier-dev/agents';

import {
  withAntigravityEngine, withAuggieEngine, withCodeBuddyEngine, withCopilotEngine, withCursorEngine,
  withCustomAcpEngine, withDevinEngine, withDroidEngine, withFxEngine, withGeminiEngine, withGrokEngine,
  withKiloEngine, withKimiEngine, withKiroEngine, withOhMyPiEngine, withQwenEngine,
} from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine, withConnectedCodexEngine } from './codex';
import { describeEngineEffort } from './engineContract';
import { openSession } from './host';
import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { withMuseEngine } from './muse';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';

it('reopens a Session with the changed effort from its metadata', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort]));
    await engine.vendor.say('First answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    const changed = engine.effort === 'high' ? 'low' : 'high';
    await session.chooseEffort(changed);
    expect(readAcpConfigOptionIntentFromMetadata(session.readMetadata() ?? {}, engine.effortOption)?.value).toBe(changed);
    await session.send('Use my new effort.');
    await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort, changed]));
    await engine.vendor.say('Answer at the chosen effort.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });

    const reopened = await session.reopen('Message after reopening');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort, changed, changed]));
      await engine.vendor.say('Second answer.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(reopened.shownChoice().effort).toBe(changed);
    } finally {
      await reopened.dispose();
    }
  } finally {
    await session.dispose();
  }
}));

for (const [agent, withEngine, protocol] of [
  ['Claude', withClaudeEngine, 'anthropic'],
  ['Codex', withCodexEngine, 'openai-responses'],
] as const) {
  it.each([['high', 'medium'], ['low', 'low']])('%s is reflected in the next vendor turn after changing a Team model (' + agent + ')',
    (effort, expected) => withEngine(async engine => {
      const firstModel = engine.model;
      const secondModel = 'standin-2';
      const selection = (modelId: string): SessionModelSelectionV2 => ({
        v: 2, updatedAt: 0, ref: { source: 'team_resource', teamId: 'team', resourceId: 'shared',
          agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: engine.agentId }), expectedResourceRevision: 1, deliveryMode: 'direct', modelId },
      });
      const catalogModel = (modelId: string): AgentSessionProviderBinding['model'] => {
        const first = modelId === firstModel;
        return { id: modelId, name: modelId, capabilities: { reasoningControls: 'supported' }, modelOptions: [{
          id: engine.effortOption, name: 'Thinking', type: 'select', currentValue: first ? 'high' : 'medium',
          options: (first ? ['low', 'high'] : ['low', 'medium']).map(value => ({ value, name: value })),
        }] };
      };
      const binding = (modelId: string): AgentSessionProviderBinding => {
        const first = modelId === firstModel;
        const defaultEffort = first ? 'high' : 'medium';
        return {
          source: { kind: 'team_resource', resourceId: 'shared', resourceRevision: 1, reasoningEffortDefault: defaultEffort, reasoningEffortAtAdmission: defaultEffort },
          upstream: { protocol, normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
          materialization: protocol === 'openai-responses' ? { v: 1, kind: 'engineConfig', engineConfig: {
            v: 1, modelProvider: 'happier_0123456789abcdef0123456789abcdef',
            config: { 'model_providers.happier_0123456789abcdef0123456789abcdef': {
              name: 'Happier provider', base_url: 'http://127.0.0.1:8741/v1', wire_api: 'responses',
              env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY', requires_openai_auth: false, supports_websockets: false,
            } },
          } } : { v: 1, kind: 'spawnEnv' },
          // The Direct lease carries the allowed efforts for the share.
          model: { ...catalogModel(modelId), modelOptions: catalogModel(modelId).modelOptions?.map(option => ({
            ...option, options: first ? option.options : [...(option.options ?? []), { value: 'high', name: 'high' }],
          })) },
        };
      };
      // The credential transport returns the selected model; the shipped plugin sends the vendor request.
      const configured = { ...engine, effort, sessionPlan: { ...engine.sessionPlan,
        prepareTeamCredentialProviderBinding: async ({ modelId }: { modelId: string }) => ({
          providerBinding: binding(modelId), environmentOverlay: [], additionalRedactionValues: [],
        }),
      } };
      const initial = await openSession(configured, null);
      try {
        await initial.chooseTeamModel(selection(firstModel), catalogModel(firstModel));
        await initial.chooseEffort(effort);
        await initial.send('First model');
        await vi.waitFor(() => expect(engine.vendor.prompts.at(-1)?.effort).toBe(effort));
        await engine.vendor.say('First answer.');
        await engine.vendor.finishTurn();
        expect((await initial.outcome()).status).toBe('completed');
        await initial.chooseTeamModel(selection(secondModel), catalogModel(secondModel));

        // A second client reads the committed Session before a different runner opens it.
        const stored = initial.readMetadata()!;
        const messageChoices = readAcpConfigOptionIntentFromMetadata(stored, engine.effortOption);
        await initial.dispose();
        const reopened = await openSession(configured, 'Second model', stored, undefined, undefined, 'default', [], undefined,
          undefined, sessionModelSelectionV2TeamBindingIntent(selection(secondModel)));
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts.at(-1)).toMatchObject({ model: secondModel, effort: expected }));
          expect(messageChoices?.value).toBe(effort === 'high' ? null : effort);
          await engine.vendor.say('Second answer.');
          await engine.vendor.finishTurn();
          expect((await reopened.outcome()).status).toBe('completed');
        } finally {
          await reopened.dispose();
        }
      } finally {
        await initial.dispose();
      }
    }));
}

for (const [agent, withEngine] of [
  ['Antigravity', withAntigravityEngine],
  ['Auggie', withAuggieEngine],
  ['Claude', withClaudeEngine],
  ['CodeBuddy', withCodeBuddyEngine],
  ['Codex Connected Account', withConnectedCodexEngine],
  ['Copilot', withCopilotEngine],
  ['Cursor', withCursorEngine],
  ['Custom ACP', withCustomAcpEngine],
  ['Devin', withDevinEngine],
  ['Droid', withDroidEngine],
  ['FX', withFxEngine],
  ['Gemini', withGeminiEngine],
  ['Grok', withGrokEngine],
  ['Kilo', withKiloEngine],
  ['Kimi', withKimiEngine],
  ['Kiro', withKiroEngine],
  ['Muse', withMuseEngine],
  ['Oh My Pi', withOhMyPiEngine],
  ['OpenCode', withOpenCodeEngine],
  ['Pi', withPiEngine],
  ['Qwen', withQwenEngine],
] as const) {
  describeEngineEffort(agent, withEngine);
}
