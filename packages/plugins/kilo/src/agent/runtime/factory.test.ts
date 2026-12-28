import type {
  AgentAcpRuntimeOptions,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

import { PLUGIN_MANIFEST } from '../../manifest.js';
import { createKiloAgentRuntime } from './factory.js';

async function launch(
  mode: string,
  intent: NonNullable<AgentExecutionRunOpenRequest['configuration']>['permissionIntent']['value'],
  values: Readonly<Record<string, string>> = {},
  toolPolicy?: Pick<NonNullable<AgentExecutionRunOpenRequest['configuration']>, 'allowedTools' | 'unlistedTools'>,
) {
  const signal = new AbortController().signal;
  const runtime = createKiloAgentRuntime({
    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
    agent: { id: 'kilo' },
    signal,
  });
  const reply = { status: 'admitted' } as const;
  const open = vi.fn(async (_request: AgentExecutionRunOpenRequest, _options: AgentAcpRuntimeOptions) => ({
    send: async () => reply,
  }));
  const context = { protocols: { acp: { openExecutionRunConversationV1: open } } } as unknown as AgentExecutionRunRuntimeContextV1;
  const conversation = await runtime.sessions.open({
    kind: 'create',
    runId: 'native',
    cwd: '/workspace',
    profile: { pluginId: PLUGIN_MANIFEST.id, localId: 'kilo' },
    input: { text: 'Start' },
    launchEnvironment: { values, unset: [] },
    configuration: {
      model: { value: null, updatedAtMs: 0 },
      mode: { value: mode, updatedAtMs: 0 },
      permissionIntent: { value: intent, updatedAtMs: 0 },
      options: {},
      ...toolPolicy,
    },
  }, context);
  const [request, { transport }] = open.mock.calls[0]!;
  if (transport.kind !== 'stdio') throw new Error('Expected native stdio');
  const content = request.launchEnvironment?.values.KILO_CONFIG_CONTENT ?? transport.env?.KILO_CONFIG_CONTENT;
  const outcome = await conversation.send({ inputIds: ['first'], input: { text: 'Start' },
    delivery: { kind: 'newTurn', turnId: 'first' } }, { permissionIntent: intent });
  return { outcome, config: JSON.parse(content ?? '{}') };
}

describe('Kilo launch permissions', () => {
  it('keeps native Plan shell patterns and blocks unpromptable edits under Default', async () => {
    const { outcome, config } = await launch('plan', 'default');
    expect(outcome).toEqual({ status: 'admitted' });
    expect(config.agent.plan.permission).toEqual({ edit: 'deny' });
  });

  it('restores allowed reads after the Read-only catch-all and denies Plan edits', async () => {
    const { outcome, config } = await launch('plan', 'read-only');
    expect(outcome).toEqual({ status: 'admitted' });
    expect(config.agent.plan.permission).toEqual(expect.objectContaining({
      read: 'allow', grep: 'allow', glob: 'allow', list: 'allow', bash: 'deny', edit: 'deny',
    }));
  });

  it.each(['plan', 'ask'])('preserves the launch restriction on a scoped shell ask in %s', async mode => {
    const { config } = await launch(mode, 'default', {}, { allowedTools: ['Bash(pnpm test:*)'], unlistedTools: 'deny' });
    expect(config.agent[mode].permission.bash).toBe('deny');
  });

  it('leaves Plan workspace edits, shell patterns, and delegation targets to the native guards under YOLO', async () => {
    const { outcome, config } = await launch('plan', 'yolo');
    expect(outcome).toEqual({ status: 'admitted' });
    expect(config.agent.plan.permission).toEqual({});
  });

  it.each(['code', 'plan'])('refuses %s when user config replaces the generated agent rules', async mode => {
    const content = '{"agent":{"plan":{"permission":{"bash":"allow"}}}}';
    const { outcome, config } = await launch(mode, 'default', { KILO_CONFIG_CONTENT: content });
    expect(outcome).toMatchObject({
      status: 'unsupported', diagnostic: { code: 'execution_run_permission_intent_unsupported' },
    });
    expect(config).toEqual(JSON.parse(content));
  });
});
