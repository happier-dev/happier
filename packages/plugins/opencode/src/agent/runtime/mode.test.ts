import { PluginError } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService } from '@happier-dev/plugin-sdk/settings';
import { describe, expect, it } from 'vitest';

import { resolveOpenCodeBackendMode, resolveOpenCodeStart } from './mode.js';
import { createOpenCodeAgentRuntime } from './nativeRuntime.js';

describe('resolveOpenCodeBackendMode for execution runs', () => {
  it.each([
    ['plain', 'remote'],
    [undefined, 'remote'],
    ['herdr_core', 'remote'],
    ['herdr', 'terminal'],
    ['zellij', 'terminal'],
    ['tmux', 'terminal'],
    ['agent_manager', 'terminal'],
  ] as const)(
    'keeps shared attach available without starting an invisible client for host %s',
    async (requestedHost, startingMode) => {
      const runtime = await createOpenCodeAgentRuntime({
        plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
        agent: { id: 'opencode' }, signal: new AbortController().signal,
      });
      if (!runtime.sessions?.resolveTerminalPresentation) throw new Error('OpenCode presentation owner is unavailable');
      const selected = await runtime.sessions.resolveTerminalPresentation({
        requestedHost,
        launchEnvironment: { values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' } },
      }, {
        settings: { forScope() { throw new Error('Explicit OpenCode selection must not read account settings'); } },
        features: { isEnabled() { throw new Error('Explicit OpenCode selection must not read feature policy'); } },
      });
      expect(selected).toMatchObject({
        kind: 'provider_attach',
        startingMode,
        runtimeDescriptorV1: { agentId: 'opencode', agent: { backendMode: 'server' } },
        environmentOverlay: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' },
      });
    },
  );

  it('keeps captured ACP headless even when a terminal host is selected', async () => {
    const runtime = await createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal: new AbortController().signal,
    });
    const selected = await runtime.sessions?.resolveTerminalPresentation?.({
      requestedHost: 'herdr',
      runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'acp' } },
      launchEnvironment: { values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' } },
    }, {
      settings: { forScope() { throw new Error('Captured OpenCode selection must not read account settings'); } },
      features: { isEnabled() { throw new Error('Captured OpenCode selection must not read feature policy'); } },
    });
    expect(selected).toMatchObject({ kind: 'none', runtimeDescriptorV1: { agent: { backendMode: 'acp' } } });
    expect(selected?.startingMode).toBeUndefined();
  });

  it('honors explicit typed session mode over the ambient legacy launch environment', async () => {
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal: new AbortController().signal });
    await expect(runtime.sessions?.resolveTerminalPresentation?.({
      configuration: {
        options: { opencodeBackendMode: { value: 'server', updatedAtMs: 1 } },
      },
      launchEnvironment: { values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' } },
    }, {
      settings: { forScope() { throw new Error('Explicit OpenCode runtime mode must not consult account settings'); } },
      features: { isEnabled() { throw new Error('Explicit OpenCode runtime mode must not consult feature policy'); } },
    })).resolves.toMatchObject({ kind: 'provider_attach', runtimeDescriptorV1: { agent: { backendMode: 'server' } } });
  });
  it('falls back to server only for a start without an Account of its own', async () => {
    const settings = (code: string) => ({ forScope() { throw new PluginError({ code, message: code }); } });
    await expect(resolveOpenCodeStart({}, { settings: settings('plugin_settings_scope_unavailable') })).resolves.toEqual({ backendMode: 'server' });
    await expect(resolveOpenCodeStart({}, { settings: settings('plugin_settings_persistence_unavailable') }))
      .rejects.toMatchObject({ code: 'plugin_settings_persistence_unavailable' });
  });

  const account = (values: Readonly<Record<string, unknown>>) => ({
    forScope: () => ({ get: async (id: string) => values[id] ?? null }) as unknown as ScopedSettingsService });
  const own = { opencodeServerBaseUrlByServerIdV1: { 'home-a': 'http://127.0.0.1:4096', 'old-id': 'http://127.0.0.1:4097', 'home-c': '' },
    opencodeServerBaseUrl: 'http://127.0.0.1:4098' };
  it.each([
    ['its own Home', own, ['home-a', 'old-id'], 'http://127.0.0.1:4096/'],
    ['a Home saved under the id 0.2 used', own, ['home-b', 'old-id'], 'http://127.0.0.1:4097/'],
    ['a Home whose address was cleared', own, ['home-c', 'old-id'], undefined],
    ['another Home, whatever is saved for the others', own, ['home-b'], undefined],
    ['ACP, which has no server', { ...own, opencodeBackendMode: 'acp' }, ['home-a'], undefined],
  ])('starts on the server address the Account saved for %s', async (_case, values, ids, serverBaseUrl) => {
    const start = await resolveOpenCodeStart({}, { settings: account(values), homeServerIds: async () => ids });
    expect(start.serverBaseUrl).toBe(serverBaseUrl);
  });

  it('attaches a start to the saved server, and leaves one that names its server alone', async () => {
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal: new AbortController().signal });
    const context = { settings: account(own), homeServerIds: async () => ['home-a'], features: { isEnabled: () => false } };
    await expect(runtime.sessions?.resolveTerminalPresentation?.({ configuration: { options: {
      opencodeBackendMode: { value: 'server', updatedAtMs: 1 } } } }, context)).resolves.toMatchObject({ kind: 'provider_attach',
      runtimeDescriptorV1: { agent: { backendMode: 'server', serverBaseUrl: 'http://127.0.0.1:4096/', serverBaseUrlExplicit: true } } });
    await expect(runtime.sessions?.resolveTerminalPresentation?.({ configuration: { options: {
      opencodeServerBaseUrl: { value: 'http://127.0.0.1:5000/', updatedAtMs: 1 } } } }, context)).resolves.toMatchObject({
      runtimeDescriptorV1: { agent: { serverBaseUrl: 'http://127.0.0.1:5000/' } } });
    // The start's own environment names its server closer than the Account does.
    await expect(runtime.sessions?.resolveTerminalPresentation?.({ launchEnvironment: { values: {
      HAPPIER_OPENCODE_SERVER_URL: 'http://127.0.0.1:5001' } } }, context)).resolves.toMatchObject({
      runtimeDescriptorV1: { agent: { serverBaseUrl: 'http://127.0.0.1:5001/' } } });
    // The saved server is a preference: what this start asks for comes first.
    const managed = await runtime.sessions?.resolveTerminalPresentation?.({ needsManagedServer: true, configuration: { options: {
      opencodeBackendMode: { value: 'server', updatedAtMs: 1 } } } }, context);
    expect(managed?.runtimeDescriptorV1?.agent).not.toHaveProperty('serverBaseUrl');
    // A resumed conversation stays on the managed server it was made on.
    const resumed = await runtime.sessions?.resolveTerminalPresentation?.({
      runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'server', providerSessionId: 'ses_1' } } }, context);
    expect(resumed?.runtimeDescriptorV1?.agent).not.toHaveProperty('serverBaseUrl');
  });
  it('retains the saved Home base path when starting and resuming a Session', async () => {
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal: new AbortController().signal });
    const resolvePresentation = runtime.sessions?.resolveTerminalPresentation;
    if (!resolvePresentation) throw new Error('Expected OpenCode Session presentation');
    const start = await resolvePresentation({}, {
      settings: account({ opencodeServerBaseUrlByServerIdV1: { 'home-a': 'http://127.0.0.1:4096/proxy?X=1#hash' } }),
      homeServerIds: async () => ['home-a'],
      features: { isEnabled: () => false },
    });
    const descriptor = start?.runtimeDescriptorV1;
    if (!descriptor) throw new Error('Expected the retained OpenCode runtime descriptor');
    const resumed = await resolvePresentation({
      runtimeDescriptorV1: { ...descriptor, agent: { ...descriptor.agent, providerSessionId: 'ses_1' } },
    }, {
      settings: account({ opencodeServerBaseUrlByServerIdV1: { 'home-a': 'http://127.0.0.1:4097' } }),
      homeServerIds: async () => ['home-a'],
      features: { isEnabled: () => false },
    });
    for (const presentation of [start, resumed]) {
      expect.soft(presentation).toMatchObject({ kind: 'provider_attach', runtimeDescriptorV1: {
        agent: { serverBaseUrl: 'http://127.0.0.1:4096/proxy', serverBaseUrlExplicit: true },
      } });
    }
  });

  it('defaults OpenCode execution runs to server mode', () => {
    expect(resolveOpenCodeBackendMode({ env: undefined })).toBe('server');
  });

  it('lets execution-run isolation env prefer ACP over account settings', () => {
    expect(resolveOpenCodeBackendMode({
      env: { HAPPIER_OPENCODE_BACKEND_MODE: ' acp ' },
      accountSettings: {
        opencodeBackendMode: 'server',
      },
    })).toBe('acp');
  });

  it('uses account settings when no explicit env override is present', () => {
    expect(resolveOpenCodeBackendMode({
      env: {},
      accountSettings: {
        opencodeBackendMode: 'acp',
      },
    })).toBe('acp');
  });
});
