import type { AgentAcpRuntimeOptions, AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';
import type { AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountBindingEvent } from '@happier-dev/plugin-sdk/connected-accounts';
import { createOpenCodeAgentRuntime } from './nativeRuntime.js';
import { unsetAccountSettings } from './server/assembly.managedServices.testkit.js';

describe('OpenCode finite-run admission lifetime', () => {
  it('keeps an admitted run alive through account changes and refuses invalidation before the next open', async () => {
    const listeners = new Set<(event: ConnectedAccountBindingEvent) => unknown>();
    const purpose = 'openai-api-key';
    const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
    const notify = () => { for (const listener of listeners) listener({ kind: 'resync', authorityChanged: true }); };
    let invalidateBeforeOpen = false;
    const dispose = vi.fn(async () => {});
    const native = { send: vi.fn(async () => ({ status: 'admitted' as const })),
      stop: vi.fn(async () => ({ status: 'requested' as const })),
      watch: () => ({ dispose() {} }), dispose };
    // Host account transport and native ACP process are the only substituted boundaries.
    const open = vi.fn(async () => { notify(); return native; });
    const context = { signal: new AbortController().signal,
      scope: { kind: 'execution_run', executionRunId: 'admitted-run' },
      executionRun: { id: 'admitted-run', services: {} }, services: { settings: unsetAccountSettings, connectedAccounts: {
      async getBinding(requestedPurpose: string) {
        return requestedPurpose === purpose
          ? { purpose, service, account: { service, accountId: 'selected' }, target: { kind: 'account', displayName: 'Selected' } }
          : null;
      },
      async materialize() {
        if (invalidateBeforeOpen) notify();
        return { kind: 'environment', env: { OPENAI_API_KEY: 'selected-key' } };
      },
      watch(watchedPurpose: string, listener: (event: ConnectedAccountBindingEvent) => unknown) {
        if (watchedPurpose === purpose) listeners.add(listener);
        queueMicrotask(() => listener({ kind: 'resync', authorityChanged: false }));
        return { dispose() { listeners.delete(listener); } };
      },
    } }, protocols: { acp: { openExecutionRunConversationV1: open } } } as unknown as AgentExecutionRunRuntimeContextV1;
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal: context.signal });
    const request = { kind: 'create' as const, runId: 'admitted-run', cwd: '/workspace',
      profile: { pluginId: 'happier.agent.opencode', localId: 'default' }, input: { text: 'Work.' },
      configuration: {
        model: { value: 'openai/gpt-5.2', updatedAtMs: 1 },
        mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
      },
      runtimeDescriptorV1: { v: 1 as const, agentId: 'opencode', agent: { backendMode: 'acp' } } };
    const run = await (runtime.sessions?.open as AgentConversationOpener)(request, context);
    try {
      expect(dispose).not.toHaveBeenCalled();
      await expect(run.send({ text: 'Continue.' })).resolves.toMatchObject({ status: 'admitted' });
      invalidateBeforeOpen = true;
      await expect((runtime.sessions?.open as AgentConversationOpener)({ ...request, runId: 'next-run' }, context))
        .rejects.toMatchObject({ code: 'credential_unavailable' });
      expect(open).toHaveBeenCalledOnce();
    } finally { await run.dispose(); }
    expect(dispose).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
  });
  it('names a bound model over ACP as its Provider does, without the source name of the launch config', async () => {
    const nativeId = 'happier_source/vendor/model';
    const open = vi.fn(async (..._args: unknown[]) => ({ send: vi.fn(), stop: vi.fn(), watch: () => ({ dispose() {} }), dispose: vi.fn(async () => {}) }));
    const context = { signal: new AbortController().signal,
      scope: { kind: 'execution_run', executionRunId: 'bound-run' },
      executionRun: { id: 'bound-run', services: {} }, services: { settings: unsetAccountSettings, connectedAccounts: {
        async getBinding() { return null; }, async materialize() { throw new Error('No selected account'); },
        watch(_purpose: string, listener: (event: ConnectedAccountBindingEvent) => unknown) {
          queueMicrotask(() => listener({ kind: 'resync', authorityChanged: false })); return { dispose() {} };
        },
      } }, protocols: { acp: { openExecutionRunConversationV1: open } } } as unknown as AgentExecutionRunRuntimeContextV1;
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal: context.signal });
    const run = await (runtime.sessions?.open as AgentConversationOpener)({ kind: 'create', runId: 'bound-run', cwd: '/workspace',
      profile: { pluginId: 'happier.agent.opencode', localId: 'default' }, input: { text: 'Work.' },
      runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'acp' } },
      providerBinding: { connectionId: 'pc_custom', upstream: { protocol: 'openai-chat', normalizedUrl: 'https://models.example/v1', credential: 'apiKey' },
        model: { id: 'vendor/model', name: 'Vendor: Model' }, materialization: { v: 1, kind: 'spawnEnv' } },
      launchEnvironment: { values: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: nativeId }) }, unset: [] } }, context);
    try {
      const models = (open.mock.calls[0]![1] as AgentAcpRuntimeOptions).definition?.models;
      const other = { id: 'other/model', name: 'Other/Model' };
      expect(models?.projectModelState?.({ normalizedModelState: { currentModelId: nativeId,
        availableModels: [{ id: nativeId, name: 'Happier provider/Vendor: Model' }, other] } }))
        .toEqual({ currentModelId: nativeId, availableModels: [{ id: nativeId, name: 'Vendor: Model' }, other] });
    } finally { await run.dispose(); }
  });
});
