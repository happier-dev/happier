import { expect, it, vi } from 'vitest';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/codex/src/agent/lifecycle/preflight/sessionControls';
import { withCodexAcpEngine } from './acp';
import { openSession } from './host';

it('uses the Account Codex mode for the picker, cache and Session launch', () => withCodexAcpEngine(async engine => {
  const cmd = engine.writePreflightExecutable('codex-acp');
  const pluginSettings = { account: { codexBackendMode: 'acp' } } as const;
  const entry = projectAgentPreflightSessionControlsCatalogEntry({
    agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, systemTools: [],
    managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
    resolveReadyManagedExecutable: async () => ({ command: cmd, args: [] }),
    retirementSignal: new AbortController().signal, isCurrent: () => true,
  });
  const params = { cwd: engine.cwd, env: engine.env, pluginSettings, bypassCache: true, timeoutMs: 10_000 };
  expect.soft(entry.resolveModelsProbeVariant?.(params)).toBe('codex:acp');
  expect.soft(entry.resolveSessionControlsProbeVariant?.(params)).toBe('codex:acp');

  const adapter = await entry.getPreflightSessionControlsProbeAdapter?.();
  expect.soft(await adapter?.probeModelsRaw?.(params)).toEqual(expect.arrayContaining([expect.objectContaining({ id: engine.model })]));
  expect.soft(await adapter?.probeModesRaw?.(params)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'plan' })]));
  expect.soft(await adapter?.probeConfigOptionsRaw?.(params)).toMatchObject({
    configOptions: expect.arrayContaining([expect.objectContaining({ id: 'effort' })]),
  });
  expect(entry.resolveModelsProbeVariant?.({ ...params, runtimeKindOverride: 'appServer' })).toBe('codex:appServer');
  expect(entry.resolveSessionControlsProbeVariant?.({ ...params, runtimeKindOverride: 'appServer' })).toBe('codex:appServer');
  expect(entry.resolveSessionControlsProbeVariant?.({ ...params, runtimeKindOverride: 'acp',
    runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
  })).toBe('codex:appServer');

  const unavailable = createUnavailablePluginServices();
  const native = await engine.runtime.sessions?.resolveTerminalPresentation?.({}, {
    settings: { ...unavailable.settings, forScope: scope => ({
      ...unavailable.settings.forScope(scope), get: async <T>(key: string) => {
        expect(scope.kind).toBe('account');
        expect(key).toBe('codexBackendMode');
        return pluginSettings.account.codexBackendMode as T;
      },
    }) },
    features: unavailable.features,
  });
  expect(native?.runtimeDescriptorV1?.agent).toMatchObject({ backendMode: 'acp' });
  const session = await openSession({ ...engine, env: { ...engine.env, ...native?.environmentOverlay } }, 'Answer from the selected route.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say('The ACP answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}, undefined, ['code', 'plan']));

it('delivers the first read-only input when Codex ACP has no saved rollout', () => withCodexAcpEngine(async engine => {
  const session = await openSession(engine, null);
  try {
    await session.send('Answer the first message without writing.', 'read-only');
    const delivery = await vi.waitFor(() => {
      const refusal = session.readOutcomes().find(outcome => outcome.status === 'failed');
      if (refusal) return refusal;
      const prompt = engine.vendor.prompts[0];
      if (!prompt) throw new Error('The first read-only input is still waiting');
      return prompt;
    });
    expect(delivery).toMatchObject({ text: expect.stringContaining('Answer the first message without writing.'), resumed: null });
    await engine.vendor.say('The read-only answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}));

it('resumes the saved Codex ACP conversation when permission changes after an answer', () => withCodexAcpEngine(async engine => {
  const session = await openSession(engine, 'Remember this conversation.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const savedConversation = engine.vendor.prompts[0]!.conversation;
    await engine.vendor.say('The first answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });

    await session.send('Continue without writing.', 'read-only');
    const delivery = await vi.waitFor(() => {
      const refusal = session.readOutcomes().find(outcome => outcome.status === 'failed');
      if (refusal) return refusal;
      const prompt = engine.vendor.prompts[1];
      if (!prompt) throw new Error('The continuation input is still waiting');
      return prompt;
    });
    expect(delivery).toMatchObject({
      text: expect.stringContaining('Continue without writing.'),
      conversation: savedConversation,
      resumed: savedConversation,
    });
    await engine.vendor.say('The continuation.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}));
