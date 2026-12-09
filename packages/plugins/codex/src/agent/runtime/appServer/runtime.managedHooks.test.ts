import { expect, it, vi } from 'vitest';
import type { DisposableCodexAppServerClient } from './client.js';
import { createCodexNativeEventFixture } from './client.test-support.js';
import { createCodexNativeAppServerSessionRuntime } from './native.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime } from './runtime.js';

it('lists hooks for the loaded Codex thread and changes only the reported unmanaged hook', async () => {
  const localKey = '/workspace/.codex/hooks.json:stop:0:0';
  const managedKey = '/policy/requirements.toml:stop:0:0';
  const requests: Array<{ method: string; params: unknown }> = [];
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
  } finally {
    await session.dispose();
  }
});
