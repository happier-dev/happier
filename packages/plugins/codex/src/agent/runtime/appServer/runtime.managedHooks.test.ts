import { expect, it, vi } from 'vitest';
import { createJsonRpcApplicationError } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { DisposableCodexAppServerClient } from './client.js';
import { createCodexNativeEventFixture } from './client.test-support.js';
import hooksListRecording from './hooksList.recording.json';
import { createCodexNativeAppServerSessionRuntime } from './native.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime } from './runtime.js';

it('lists hooks for the loaded Codex thread and changes only the reported unmanaged hook', async () => {
  const localKey = '/workspace/.codex/hooks.json:stop:0:0';
  const managedKey = '/policy/requirements.toml:stop:0:0';
  const requests: Array<{ method: string; params: unknown }> = [];
  let refusal: 'hooks/list' | 'config/batchWrite' | undefined;
  let enabled = true;
  const hook = {
    key: localKey,
    eventName: 'stop',
    handlerType: 'command',
    isManaged: false,
    sourcePath: '/workspace/.codex/hooks.json',
    source: 'project',
    displayOrder: 0,
    enabled: true,
    currentHash: 'sha256:example',
    trustStatus: 'trusted',
    timeoutSec: 8,
    command: 'secret-command',
  };
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: createCodexNativeEventFixture().onNativeEvent,
    launchFeatures: { realtimeConversationAdvertised: false },
    async request(method, params) {
      requests.push({ method, params });
      if (refusal === method) throw createJsonRpcApplicationError({ method, code: -32601 });
      if (method === 'thread/start') return { thread: { id: 'vendor-thread' } };
      if (method === 'hooks/list') {
        return { data: [{ cwd: '/workspace', warnings: [], errors: [], hooks: [
          { ...hook, enabled },
          { ...hook, key: managedKey, sourcePath: '/policy/requirements.toml', source: 'mdm', isManaged: true, trustStatus: 'managed' },
        ] }] };
      }
      if (method === 'config/batchWrite') {
        expect(params).toEqual({ edits: [{ keyPath: 'hooks.state', value: { [localKey]: { enabled: false } }, mergeStrategy: 'upsert' }], reloadUserConfig: true });
        enabled = false;
        return { status: 'ok', version: 'latest', filePath: '/home/user/.codex/config.toml', overriddenMetadata: null };
      }
      return {};
    },
    notify: async () => {},
    registerNotificationHandler: () => () => {},
    registerRequestHandler: () => () => {},
    onExit: () => () => {},
    dispose: async () => {},
  };
  const core = createCodexAppServerRuntime({ happierSessionId: 'session', directory: '/workspace',
    host: { baseProcessEnv: {}, logger: { debug: vi.fn(), warn: vi.fn() }, createClient: async () => client } });
  const session = createCodexNativeAppServerSessionRuntime(core, 'session');

  try {
    await startCodexAppServerRuntime(core);
    const hooks = session.managedSessionHooks;
    if (!hooks?.setEnabled) throw new Error('Managed Codex hook toggle is unavailable');
    const inventory = await hooks.list();
    expect(inventory).toMatchObject({ ok: true, hooks: [
      { id: localKey, enabled: true, scope: 'workspace', policyReadOnly: false },
      { id: managedKey, enabled: true, scope: 'managed', policyReadOnly: true },
    ] });
    expect(JSON.stringify(inventory)).not.toContain('secret-command');
    await expect(hooks.setEnabled({ hookId: managedKey, enabled: false }))
      .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied' } });
    await expect(hooks.setEnabled({ hookId: 'forged-hook', enabled: false }))
      .resolves.toMatchObject({ ok: false, diagnostic: { code: 'hook_not_found' } });
    await expect(hooks.setEnabled({ hookId: localKey, enabled: false }))
      .resolves.toEqual({ ok: true, enabled: false, restartRequired: false });
    await expect(hooks.list()).resolves.toMatchObject({ ok: true, hooks: [
      { id: localKey, enabled: false }, { id: managedKey, enabled: true },
    ] });
    expect(requests.filter(({ method }) => method === 'config/batchWrite')).toHaveLength(1);
    expect(requests.filter(({ method }) => method === 'hooks/list').map(({ params }) => params))
      .toEqual(Array.from({ length: 5 }, () => ({ threadId: 'vendor-thread' })));
    refusal = 'hooks/list';
    await expect(hooks.list()).resolves.toEqual({
      ok: false, diagnostic: { code: 'unsupported', retryable: false },
    });
    refusal = 'config/batchWrite';
    await expect(hooks.setEnabled({ hookId: localKey, enabled: true })).resolves.toEqual({
      ok: false, diagnostic: { code: 'unsupported', retryable: false },
    });
    expect(enabled).toBe(false);
  } finally {
    await session.dispose();
  }
});

it.each(Object.entries(hooksListRecording))('lists and toggles hooks from the Codex 0.177.3 %s reply', async (_name, recording) => {
  const response = structuredClone(recording);
  const target = response.data[0]!.hooks.at(-1)!;
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: createCodexNativeEventFixture().onNativeEvent,
    launchFeatures: { realtimeConversationAdvertised: false },
    async request(method, params) {
      if (method === 'thread/start') return { thread: { id: 'vendor-thread' } };
      if (method === 'hooks/list') return response;
      if (method === 'config/batchWrite') {
        const enabled = !target.enabled;
        expect(params).toEqual({ edits: [
          { keyPath: 'hooks.state', value: { [target.key]: { enabled } }, mergeStrategy: 'upsert' },
        ], reloadUserConfig: true });
        target.enabled = enabled;
        return { status: 'ok' };
      }
      return {};
    },
    notify: async () => {},
    registerNotificationHandler: () => () => {},
    registerRequestHandler: () => () => {},
    onExit: () => () => {},
    dispose: async () => {},
  };
  const core = createCodexAppServerRuntime({ happierSessionId: 'session', directory: '/work',
    host: { baseProcessEnv: {}, logger: { debug: vi.fn(), warn: vi.fn() }, createClient: async () => client } });
  const session = createCodexNativeAppServerSessionRuntime(core, 'session');
  try {
    await startCodexAppServerRuntime(core);
    const hooks = session.managedSessionHooks;
    if (!hooks?.setEnabled) throw new Error('Managed Codex hook toggle is unavailable');
    await expect(hooks.list()).resolves.toMatchObject({ ok: true, hooks: response.data[0]!.hooks.map(row => ({
      id: row.key, event: row.eventName, enabled: true,
    })) });
    for (const enabled of [false, true]) {
      await expect(hooks.setEnabled({ hookId: target.key, enabled }))
        .resolves.toEqual({ ok: true, enabled, restartRequired: false });
      await expect(hooks.list()).resolves.toMatchObject({ ok: true, hooks: expect.arrayContaining([
        expect.objectContaining({ id: target.key, enabled }),
      ]) });
    }
  } finally {
    await session.dispose();
  }
});
