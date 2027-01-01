import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  resolveClaudeLaunchSettingsOverlayArgs,
  resolveClaudeNativeBaseLaunchEnvironment,
  resolveClaudeNativeLaunchSettings,
  resolveClaudeSessionLaunchSettingsOverlayArgs,
} from './launchSettings.js';

describe('resolveClaudeNativeLaunchSettings', () => {
  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)('disables only the sandbox for %s launches', interactionKind => {
    const args = resolveClaudeLaunchSettingsOverlayArgs({ args: ['--settings', JSON.stringify({
      sandbox: { enabled: true, excludedCommands: ['trusted-tool'] }, permissions: { defaultMode: 'default' },
    })], interactionKind, permissionMode: 'default', launchSettings: {}, nativeSandbox: 'off' });
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
    expect(settings.sandbox).toEqual({ enabled: false, excludedCommands: ['trusted-tool'] });
    expect(settings.permissions.defaultMode).toBe('default');
  });
  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)('keeps sandboxed writes in approval for %s', interactionKind => {
    const args = resolveClaudeLaunchSettingsOverlayArgs({ args: ['--settings', JSON.stringify({
      sandbox: { enabled: true, autoAllowBashIfSandboxed: true }, permissions: { defaultMode: 'auto' },
    })], interactionKind, permissionMode: 'default', launchSettings: {}, workspaceWrites: 'ask' });
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
    expect(settings.sandbox).toEqual({ enabled: true, autoAllowBashIfSandboxed: false });
    expect(settings.permissions).toMatchObject({
      defaultMode: 'default', disableAutoMode: 'disable', disableBypassPermissionsMode: 'disable',
    });
  });

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)('brings command questions in plan mode to Happier for %s launches', interactionKind => {
    // The mode can change while Claude runs, so every start with a chosen mode carries the setting.
    for (const permissionMode of ['default', 'plan', 'auto', 'bypassPermissions']) {
      const args = resolveClaudeLaunchSettingsOverlayArgs({ args: ['--settings', JSON.stringify({ useAutoModeDuringPlan: true })],
        interactionKind, permissionMode, launchSettings: {} });
      expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}').useAutoModeDuringPlan).toBe(false);
    }
  });
  it('reads explicit settings files relative to the actual child working directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-relative-settings-'));
    try {
      await writeFile(join(root, 'relative-settings.json'), JSON.stringify({ theme: 'session-file' }));
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', 'relative-settings.json'], cwd: root,
        interactionKind: 'interactive_terminal', permissionMode: null, launchSettings: {},
      });
      expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}').theme).toBe('session-file');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps an explicit settings file as a file when no launch overlay is required', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-settings-noop-'));
    try {
      const path = join(root, 'settings.json');
      await writeFile(path, JSON.stringify({ env: { PRIVATE_FILE_VALUE: 'file-only' } }));
      expect(resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', path], interactionKind: 'noninteractive_sdk', permissionMode: null, launchSettings: {},
      })).toEqual(['--settings', path]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects malformed explicit user settings instead of silently replacing them', () => {
    expect(() => resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--settings', '{broken'], interactionKind: 'interactive_terminal',
      permissionMode: 'default', launchSettings: {},
    })).toThrow(expect.objectContaining({ message: 'Unable to read Claude launch settings', cause: expect.objectContaining({ code: 'ENOENT' }), failureCause: expect.objectContaining({ phase: 'client_start', actionCause: expect.objectContaining({ errorCode: 'ENOENT' }) }) }));
  });

  it.each([
    { rawDays: 1, nativeDays: 365, sameHome: false, expected: 365 },
    { rawDays: 1, nativeDays: 7, sameHome: false, expected: 365 },
    { rawDays: 1000, nativeDays: 365, sameHome: false, expected: 1000 },
    { rawDays: 1, nativeDays: 365, sameHome: true, expected: 1 },
  ])('resolves raw retention $rawDays with native retention $nativeDays (same home=$sameHome)', async ({ rawDays, nativeDays, sameHome, expected }) => {
    const root = await mkdtemp(join(tmpdir(), 'claude-raw-retention-'));
    const native = join(root, 'native'); const active = sameHome ? native : join(root, 'account');
    try {
      await mkdir(join(native, 'projects'), { recursive: true });
      await writeFile(join(native, 'settings.json'), JSON.stringify({ cleanupPeriodDays: nativeDays }));
      if (!sameHome) {
        await mkdir(active);
        await symlink(join(native, 'projects'), join(active, 'projects'), process.platform === 'win32' ? 'junction' : 'dir');
        await writeFile(join(active, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 365 }));
      }
      const args = resolveClaudeLaunchSettingsOverlayArgs({ args: ['--settings', JSON.stringify({ cleanupPeriodDays: rawDays })],
        interactionKind: 'noninteractive_sdk', permissionMode: 'default', launchSettings: {},
        launchEnv: { CLAUDE_CONFIG_DIR: active, HAPPIER_CLAUDE_NATIVE_CONFIG_DIR: native } });
      expect(JSON.parse(args[args.indexOf('--settings') + 1]).cleanupPeriodDays).toBe(expected);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    { nativeDays: 365, activeDays: undefined, shared: true, invalid: false, expected: 365 },
    { nativeDays: 365, activeDays: 7, shared: true, invalid: false, expected: 365 },
    { nativeDays: 7, activeDays: undefined, shared: true, invalid: false, expected: undefined },
    { nativeDays: 7, activeDays: 1, shared: true, invalid: false, expected: 7 },
    { nativeDays: 7, activeDays: 365, shared: true, invalid: false, expected: undefined },
    { nativeDays: undefined, activeDays: 7, shared: true, invalid: false, expected: undefined },
    { nativeDays: undefined, activeDays: undefined, shared: true, invalid: false, expected: undefined },
    { nativeDays: 365, activeDays: 7, shared: false, invalid: false, expected: undefined },
    { nativeDays: 365, activeDays: undefined, shared: true, invalid: true, expected: undefined },
  ])('protects only an explicitly longer native period ($nativeDays/$activeDays shared=$shared invalid=$invalid)', async ({ nativeDays, activeDays, shared, invalid, expected }) => {
    const root = await mkdtemp(join(tmpdir(), 'claude-shared-retention-'));
    const native = join(root, 'custom-native');
    const active = join(root, 'connected');
    try {
      await mkdir(join(native, 'projects'), { recursive: true });
      await mkdir(active);
      if (shared) await symlink(join(native, 'projects'), join(active, 'projects'), process.platform === 'win32' ? 'junction' : 'dir');
      else await mkdir(join(active, 'projects'));
      if (nativeDays !== undefined) await writeFile(join(native, 'settings.json'), JSON.stringify({ cleanupPeriodDays: nativeDays }));
      if (invalid || activeDays !== undefined) await writeFile(join(active, 'settings.json'), invalid ? '{broken' : JSON.stringify({ cleanupPeriodDays: activeDays }));
      for (const interactionKind of ['interactive_terminal', 'noninteractive_sdk'] as const) {
        const userSettings = { env: { KEEP: 'yes' } };
        const args = resolveClaudeLaunchSettingsOverlayArgs({
          args: ['--settings', JSON.stringify(userSettings)], interactionKind,
          permissionMode: 'default', launchSettings: {},
          launchEnv: { CLAUDE_CONFIG_DIR: active, HAPPIER_CLAUDE_NATIVE_CONFIG_DIR: native },
        });
        expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
        const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
        expect(settings.cleanupPeriodDays).toBe(expected);
        expect(settings.env).toEqual(userSettings.env);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('shares the physical memory folder across worktrees while preserving an explicit choice', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-shared-memory-')));
    try {
      const native = join(root, 'native');
      const active = join(root, 'connected');
      const main = join(root, 'main');
      const checkout = join(root, 'checkout');
      const cwd = join(checkout, 'src');
      const gitdir = join(main, '.git', 'worktrees', 'checkout');
      await mkdir(join(native, 'projects'), { recursive: true });
      await mkdir(active);
      await symlink(join(native, 'projects'), join(active, 'projects'), process.platform === 'win32' ? 'junction' : 'dir');
      await mkdir(cwd, { recursive: true });
      await mkdir(gitdir, { recursive: true });
      await writeFile(join(checkout, '.git'), `gitdir: ${gitdir}\n`);
      await writeFile(join(gitdir, 'commondir'), '../..\n');
      await writeFile(join(gitdir, 'gitdir'), `${join(checkout, '.git')}\n`);

      const input = {
        args: [], cwd, interactionKind: 'noninteractive_sdk', permissionMode: null, launchSettings: {},
        launchEnv: { CLAUDE_CONFIG_DIR: active, HAPPIER_CLAUDE_NATIVE_CONFIG_DIR: native },
      } as const;
      const settings = (args: readonly string[]) => args.includes('--settings')
        ? JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') : {};
      expect(settings(await resolveClaudeSessionLaunchSettingsOverlayArgs(input))).toEqual({
        autoMemoryDirectory: join(native, 'projects', main.replace(/[^a-zA-Z0-9]/g, '-'), 'memory'),
      });
      expect(resolveClaudeLaunchSettingsOverlayArgs(input)).toEqual([]);
      expect(await resolveClaudeSessionLaunchSettingsOverlayArgs({
        ...input, launchEnv: { ...input.launchEnv, CLAUDE_CODE_PROJECT_DIR_NAME: 'my-project' },
      })).toEqual([]);
      const explicit = ['--settings', JSON.stringify({ autoMemoryDirectory: join(root, 'custom-memory') })];
      expect(await resolveClaudeSessionLaunchSettingsOverlayArgs({ ...input, args: explicit })).toEqual(explicit);
      const privateSettings = join(root, 'private-settings.json');
      await writeFile(privateSettings, JSON.stringify({ env: { PRIVATE_FILE_VALUE: 'file-only' } }));
      expect(await resolveClaudeSessionLaunchSettingsOverlayArgs({ ...input, args: ['--settings', privateSettings] }))
        .toEqual(['--settings', privateSettings]);

      await mkdir(join(main, '.claude'));
      await writeFile(join(main, '.claude', 'settings.local.json'), '{"autoMemory\\u0044irectory":"~/my-memory"}');
      expect(await resolveClaudeSessionLaunchSettingsOverlayArgs(input)).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'merges the pool waiting preference into one launch overlay for %s without changing native launches',
    (interactionKind) => {
      for (const serviceId of ['happier.agent.claude/claude-subscription', 'happier.agent.claude/anthropic']) {
        for (const preference of [undefined, false, true]) {
          const args = resolveClaudeLaunchSettingsOverlayArgs({
            args: ['--settings', JSON.stringify({ env: { KEEP: 'yes' } })], interactionKind,
            permissionMode: 'default', launchSettings: { ultracode: true },
            launchEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
              kind: 'group', serviceId, groupId: 'pool', activeProfileId: 'first', fallbackProfileId: 'first',
              generation: 1, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              policy: preference === undefined ? { v: 2 } : { v: 2, nativeUsageLimitContinuation: preference },
            }]) },
          });
          expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
          expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
            autoContinueAtUsageLimit: preference === true, ultracode: true, env: { KEEP: 'yes' },
          });
        }
      }
      const nativeArgs = resolveClaudeLaunchSettingsOverlayArgs({ args: [], interactionKind,
        permissionMode: 'default', launchSettings: {}, launchEnv: {} });
      const nativeSettings = nativeArgs.includes('--settings') ? JSON.parse(nativeArgs[nativeArgs.indexOf('--settings') + 1]) : {};
      expect(nativeSettings).not.toHaveProperty('autoContinueAtUsageLimit');
    },
  );
  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'turns off native quota continuation on %s for a job admitted with Ask',
    (interactionKind) => {
      for (const pool of [false, true]) {
        const args = resolveClaudeLaunchSettingsOverlayArgs({
          args: ['--settings', JSON.stringify({ autoContinueAtUsageLimit: true })],
          interactionKind,
          permissionMode: null,
          launchSettings: {},
          nativeUsageLimitWaiting: false,
          launchEnv: pool ? { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group', serviceId: 'happier.agent.claude/claude-subscription', groupId: 'pool',
            activeProfileId: 'first', fallbackProfileId: 'first', generation: 1,
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            policy: { v: 2, nativeUsageLimitContinuation: true },
          }]) } : {},
        });
        expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({ autoContinueAtUsageLimit: false });
      }
    },
  );

  it.each(['inline', 'equals', 'file'] as const)('maps the resolved idle preference through one %s settings overlay', async (form) => {
    const directory = await mkdtemp(join(tmpdir(), 'claude-idle-settings-'));
    const settingsPath = join(directory, 'settings.json');
    const base = { idleCompaction: 'previous', env: { KEEP: 'yes' }, permissions: { deny: ['WebFetch'] } };
    await writeFile(settingsPath, JSON.stringify(base));
    try {
      for (const enabled of [true, false]) {
        const inputArgs = form === 'file' ? ['--settings', settingsPath]
          : form === 'equals' ? [`--settings=${JSON.stringify(base)}`] : ['--settings', JSON.stringify(base)];
        const args = resolveClaudeLaunchSettingsOverlayArgs({ args: inputArgs,
          interactionKind: 'interactive_terminal', permissionMode: 'default', launchSettings: {},
          idleCompaction: { enabled, minContextTokens: 75_000 },
        });
        expect(args.filter(arg => arg === '--settings' || arg.startsWith('--settings='))).toHaveLength(1);
        expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
          idleCompaction: enabled, env: { KEEP: 'yes' }, permissions: { deny: ['WebFetch'] },
        });
      }
      expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual(base);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it.each([undefined, 75_000, 200_000, 350_000])('delivers the resolved minimum %s without applying a native clamp', async (minContextTokens) => {
    const result = await resolveClaudeNativeLaunchSettings({
      settings: { get: () => null, snapshot: async () => ({ values: {} }) },
      launchEnv: { KEEP: 'yes', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: 'existing' },
      includeAdvancedOptions: false, idleCompaction: { enabled: true, ...(minContextTokens === undefined ? {} : { minContextTokens }) },
    });
    expect(result.launchEnv).toEqual({
      KEEP: 'yes',
      CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: minContextTokens === undefined ? 'existing' : String(minContextTokens),
    });
  });

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'projects MCP Off and Ask into the existing overlay without irrevocable Allow for %s',
    (interactionKind) => {
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', JSON.stringify({ permissions: { allow: ['Read', 'mcp__linear__write'], deny: ['WebFetch'] } })],
        interactionKind, permissionMode: 'bypassPermissions', launchSettings: {},
        mcpToolPolicy: {
          linear: { unlisted: 'ask', tools: { write: 'off', read: 'allow', inspect: 'ask' } },
          locked: { unlisted: 'deny', tools: {} },
          happier: { unlisted: 'deny', tools: { change_title: 'off' } },
        },
      });
      const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
      expect(settings.permissions.deny).toEqual(expect.arrayContaining(['WebFetch', 'mcp__linear__write', 'mcp__locked__*']));
      expect(settings.permissions.ask).toEqual(expect.arrayContaining(['mcp__linear__*', 'mcp__linear__read', 'mcp__linear__inspect']));
      expect(settings.permissions.allow).not.toContain('mcp__linear__write');
      expect(settings.permissions.allow).not.toContain('mcp__linear__read');
      expect(settings.permissions.deny).not.toContain('mcp__happier__*');
      expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
    },
  );
  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'merges native skill disables key-wise into the one settings overlay for %s',
    (interactionKind) => {
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', JSON.stringify({ skillOverrides: { retained: 'on', blocked: 'on' }, env: { KEEP: 'yes' } })],
        interactionKind,
        permissionMode: 'default',
        launchSettings: { skillOverrides: { fromLaunch: 'on' } },
        skillOverrides: { blocked: 'off' },
      });
      expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
      expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
        skillOverrides: { retained: 'on', fromLaunch: 'on', blocked: 'off' }, env: { KEEP: 'yes' },
      });
    },
  );
  it.each([false, true])('gives terminal and SDK launches Happier attribution only when it is turned on (%s)', async (includeAdvancedOptions) => {
    for (const value of [undefined, false, 'false', true]) {
      const launchEnv = { EXISTING_ENV: 'kept' };
      const result = await resolveClaudeNativeLaunchSettings({
        settings: {
          get: vi.fn(),
          snapshot: async () => ({ values: { claudeCodeIncludeInNativeHistory: value } }),
        },
        launchEnv,
        includeAdvancedOptions,
      });
      expect(result.launchEnv).toEqual(value === true
        ? { ...launchEnv, CLAUDE_CODE_ENTRYPOINT: 'happier' } : launchEnv);
      expect(launchEnv).toEqual({ EXISTING_ENV: 'kept' });
    }
  });

  it.each([null, 'https://external.example.test'])(
    'protects admitted routing for %s and pins managed helper models',
    async (normalizedUrl) => {
      const result = await resolveClaudeNativeLaunchSettings({
        settings: { get: () => null, snapshot: async () => ({ values: {} }) },
        launchEnv: {
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'managed-helper',
          ANTHROPIC_AUTH_TOKEN: 'selected-provider-token',
          CLAUDE_CODE_USE_EXPORTED_CLOUD: '1',
        },
        includeAdvancedOptions: false,
        request: { providerBinding: {
          upstream: { protocol: 'anthropic', normalizedUrl, credential: 'apiKey' },
        } },
      });
      expect(result.providerSettingsEnv).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: 'selected-provider-token',
        ANTHROPIC_API_KEY: '',
      });
      expect(result.providerSettingsEnv?.ANTHROPIC_DEFAULT_HAIKU_MODEL)
        .toBe(normalizedUrl === null ? 'managed-helper' : undefined);
      // The settings hold only a stand-in for a gateway's key, so there Claude must read its environment.
      expect(result.launchEnv).toMatchObject(normalizedUrl === null
        ? { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1', CLAUDE_CODE_USE_EXPORTED_CLOUD: '', ANTHROPIC_AUTH_TOKEN: 'selected-provider-token' }
        : { CLAUDE_CODE_USE_EXPORTED_CLOUD: '1' });
      expect('CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST' in result.launchEnv).toBe(normalizedUrl === null);
    },
  );

  it.each([
    { sources: ['user', 'project', 'local'], normalizedUrl: null, forwardsUserNetwork: true },
    { sources: ['project', 'local'], normalizedUrl: null, forwardsUserNetwork: false },
    { sources: ['user', 'project', 'local'], normalizedUrl: 'https://direct.example.test', forwardsUserNetwork: false },
  ])('preserves personal networking only for a gateway with the user settings source enabled ($sources, $normalizedUrl)', async ({
    sources, normalizedUrl, forwardsUserNetwork,
  }) => {
    const root = await mkdtemp(join(tmpdir(), 'claude-gateway-network-'));
    const configDir = join(root, 'config');
    const cwd = join(root, 'project');
    const network = {
      HTTPS_PROXY: 'http://personal.example.test',
      NO_PROXY: 'internal.example.test',
      CLAUDE_CODE_PROXY_RESOLVES_HOSTS: '1',
      NODE_EXTRA_CA_CERTS: join(root, 'personal-ca.pem'),
    };
    const launchEnv = {
      CLAUDE_CONFIG_DIR: configDir,
      HTTPS_PROXY: 'http://ambient.example.test',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8123',
      ANTHROPIC_AUTH_TOKEN: 'selected-token',
      ANTHROPIC_MODEL: 'selected-model',
    };
    try {
      await mkdir(configDir);
      await mkdir(join(cwd, '.claude'), { recursive: true });
      await writeFile(join(configDir, 'settings.json'), JSON.stringify({ env: {
        ...network, ANTHROPIC_BASE_URL: 'https://personal.example.test', ANTHROPIC_AUTH_TOKEN: 'personal-token',
        ANTHROPIC_MODEL: 'personal-model', API_TIMEOUT_MS: '1234',
      } }));
      await writeFile(join(cwd, '.claude', 'settings.json'), JSON.stringify({ env: {
        HTTPS_PROXY: 'http://project.example.test', http_proxy: 'http://project.example.test',
      } }));
      const result = await resolveClaudeNativeLaunchSettings({
        settings: { snapshot: async () => ({ values: { claudeRemoteSettingSourcesV2: sources } }) },
        launchEnv,
        includeAdvancedOptions: false,
        request: { cwd, providerBinding: { upstream: { protocol: 'anthropic', normalizedUrl, credential: 'apiKey' } } },
      });
      const noProxy = forwardsUserNetwork ? 'internal.example.test,127.0.0.1' : '127.0.0.1';
      expect(result.launchEnv).toMatchObject({ ...launchEnv, ...(forwardsUserNetwork ? network : {}),
        ...(normalizedUrl === null ? { NO_PROXY: noProxy, no_proxy: noProxy } : {}) });
      expect(result.launchEnv).not.toHaveProperty('http_proxy');
      expect(result.launchEnv).not.toHaveProperty('API_TIMEOUT_MS');
      if (normalizedUrl !== null) expect(result.launchEnv).not.toHaveProperty('NO_PROXY');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    ['a Provider', { providerBinding: { upstream: { protocol: 'anthropic' as const, normalizedUrl: 'https://vendor.example.test', credential: 'apiKey' as const } } }],
    ['a Kimi account', { connectedAccounts: [{ purpose: 'kimi-code-api-key' }] }],
    ["the person's own Claude", {}],
  ])('starts on %s with only the cloud switches that belong to it, also those of a later Claude', async (_name, request) => {
    const root = await mkdtemp(join(tmpdir(), 'claude-cloud-switches-'));
    const cwd = join(root, 'project', 'app');
    const write = async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
    try {
      await write(join(root, 'config', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_USER_CLOUD: '1', CLAUDE_CODE_USE_COWORK_PLUGINS: '1' } }));
      await write(join(cwd, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_PROJECT_CLOUD: '1' } }));
      await write(join(root, 'project', '.git', 'HEAD'), '');
      await write(join(root, 'project', '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_REPOSITORY_CLOUD: '1' } }));
      // Claude skips a file it can't read, so it doesn't stop the start either.
      await write(join(cwd, '.claude', 'settings.local.json'), '{ not json');
      const launchEnv = { CLAUDE_CONFIG_DIR: join(root, 'config'), CLAUDE_CODE_USE_EXPORTED_CLOUD: '1', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' };
      const { providerSettingsEnv } = await resolveClaudeNativeLaunchSettings({
        settings: { get: () => null, snapshot: async () => ({ values: {} }) }, launchEnv, includeAdvancedOptions: false, request: { ...request, cwd },
      });
      if (Object.keys(request).length === 0) return expect(providerSettingsEnv).toBeUndefined();
      const args = resolveClaudeLaunchSettingsOverlayArgs({ interactionKind: 'noninteractive_sdk', permissionMode: null, launchSettings: {},
        args: ['--settings', JSON.stringify({ env: { CLAUDE_CODE_USE_GIVEN_CLOUD: '1', CLAUDE_CODE_USE_CCR_V2: '1' } })], providerSettingsEnv });
      const env = JSON.parse(args[args.indexOf('--settings') + 1]!).env;
      expect(Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('CLAUDE_CODE_USE_')))).toEqual({
        ...Object.fromEntries(['BEDROCK', 'VERTEX', 'FOUNDRY', 'MANTLE', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'GATEWAY', 'GATEWAY_AUTH',
          'USER_CLOUD', 'PROJECT_CLOUD', 'REPOSITORY_CLOUD', 'EXPORTED_CLOUD'].map(name => [`CLAUDE_CODE_USE_${name}`, ''])),
        CLAUDE_CODE_USE_CCR_V2: '1',
      });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    ['a Session on a Kimi account', { connectedAccounts: [{ purpose: 'kimi-code-api-key' }] }, true],
    ['a Run on a Kimi account', { runnerConnectedAccountPurposes: ['kimi-code-api-key'] }, true],
    ['a Session on a Claude account', { connectedAccounts: [{ purpose: 'model_upstream' }] }, false],
    ['a Run on an Anthropic key', { runnerConnectedAccountPurposes: ['model_upstream_api_key'] }, false],
    ["the person's own gateway", {}, false],
  ] as const)('starts %s on the selected address and key where the account has its own', async (_label, request, ownAddress) => {
    const result = await resolveClaudeNativeLaunchSettings({
      settings: { get: () => null, snapshot: async () => ({ values: {} }) },
      launchEnv: { ANTHROPIC_BASE_URL: 'https://vendor.example.test/', ANTHROPIC_API_KEY: 'selected-key', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'vendor-model' },
      includeAdvancedOptions: false, request,
    });
    if (!ownAddress) return expect(result.providerSettingsEnv).toBeUndefined();
    expect(result.providerSettingsEnv).toMatchObject({ ANTHROPIC_BASE_URL: 'https://vendor.example.test/', ANTHROPIC_API_KEY: 'selected-key',
      ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'vendor-model' });
  });

  it('starts the terminal with a selected key as the token, so Claude never asks whether to use it', () => {
    const read = (interactionKind: 'interactive_terminal' | 'noninteractive_sdk', token = '') => {
      const args = resolveClaudeLaunchSettingsOverlayArgs({ args: [], interactionKind, permissionMode: 'default', launchSettings: {},
        providerSettingsEnv: { ANTHROPIC_API_KEY: 'selected-key', ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_CUSTOM_HEADERS: 'x-vendor: one' } });
      return JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}').env;
    };
    expect(read('interactive_terminal')).toEqual({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: 'selected-key',
      ANTHROPIC_CUSTOM_HEADERS: 'x-vendor: one\nx-api-key: selected-key' });
    expect(read('interactive_terminal', 'second-credential')).toMatchObject({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: 'second-credential',
      ANTHROPIC_CUSTOM_HEADERS: 'x-vendor: one\nx-api-key: selected-key' });
    expect(read('noninteractive_sdk')).toEqual({ ANTHROPIC_API_KEY: 'selected-key', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: 'x-vendor: one' });
  });

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    "turns off the person's own key command for a %s start on a Provider connection only",
    (interactionKind) => {
      const read = (providerSettingsEnv?: { ANTHROPIC_AUTH_TOKEN: string }) => {
        const args = resolveClaudeLaunchSettingsOverlayArgs({
          args: ['--settings', JSON.stringify({ apiKeyHelper: 'print-own-key', env: { KEEP: 'yes' } })],
          interactionKind, permissionMode: 'default', launchSettings: {}, ...(providerSettingsEnv ? { providerSettingsEnv } : {}),
        });
        return JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
      };
      expect(read({ ANTHROPIC_AUTH_TOKEN: 'connection-key' })).toMatchObject({
        apiKeyHelper: '', env: { KEEP: 'yes', ANTHROPIC_AUTH_TOKEN: 'connection-key' },
      });
      expect(read()).toMatchObject({ apiKeyHelper: 'print-own-key' });
    },
  );

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'keeps managed helper pins in one scoped settings overlay without changing definitions for %s',
    (interactionKind) => {
      const definitions = { reviewer: { description: 'Review changes', model: 'explicit-full-model-id', prompt: 'Review carefully' } };
      const providerSettingsEnv = {
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'selected-model',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'explicit-default',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'selected-model',
      };
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--agents', JSON.stringify(definitions), '--settings', JSON.stringify({
          env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'native-file-pin', UNRELATED: 'preserved' },
        })],
        interactionKind,
        permissionMode: 'default',
        launchSettings: {},
        providerSettingsEnv,
      });
      expect(args.filter((arg) => arg === '--settings')).toHaveLength(1);
      const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
      expect(settings.env).toEqual({ ...providerSettingsEnv, UNRELATED: 'preserved' });
      expect(JSON.parse(args[args.indexOf('--agents') + 1] ?? '{}')).toEqual(definitions);
    },
  );

  it.each(['interactive_terminal', 'noninteractive_sdk'] as const)(
    'denies native workspace writes under bypass for %s while keeping Happier tools available',
    (interactionKind) => {
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', JSON.stringify({ permissions: { deny: ['WebFetch'], allow: ['Read'] } })],
        interactionKind,
        permissionMode: 'bypassPermissions',
        launchSettings: {},
        workspaceWrites: 'deny',
      });
      const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
      expect(settings.permissions.deny).toEqual(expect.arrayContaining(['WebFetch', 'Edit', 'Write', 'NotebookEdit', 'Bash']));
      expect(settings.permissions.deny).not.toContain('mcp__happier__*');
      expect(settings.permissions.allow).toContain('Read');
    },
  );

  it('includes the Happier title tools in the interactive launch allow rules', () => {
    const args = resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--model', 'sonnet'],
      interactionKind: 'interactive_terminal',
      permissionMode: 'default',
      launchSettings: {},
    });
    const settingsIndex = args.indexOf('--settings');
    expect(settingsIndex).toBeGreaterThanOrEqual(0);
    const settings = JSON.parse(args[settingsIndex + 1] ?? '{}');
    expect(settings.permissions?.allow).toEqual(expect.arrayContaining([
      'mcp__happier__change_title',
      'mcp__happier__session_title_set',
    ]));
  });

  it('acknowledges bypass mode only for interactive terminal launches', () => {
    const acknowledged = resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--model', 'sonnet'],
      interactionKind: 'interactive_terminal',
      permissionMode: 'bypassPermissions',
      launchSettings: {},
    });
    expect(acknowledged.slice(0, 3)).toEqual(['--model', 'sonnet', '--settings']);
    expect(JSON.parse(acknowledged[3])).toMatchObject({ skipDangerousModePermissionPrompt: true });

    const ordinary = resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--model', 'sonnet'],
      interactionKind: 'interactive_terminal',
      permissionMode: 'default',
      launchSettings: {},
    });
    expect(ordinary.slice(0, 3)).toEqual(['--model', 'sonnet', '--settings']);
    expect(JSON.parse(ordinary[3])).not.toHaveProperty('skipDangerousModePermissionPrompt');

    expect(resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--model', 'sonnet'],
      interactionKind: 'noninteractive_sdk',
      permissionMode: 'bypassPermissions',
      launchSettings: {},
    }).slice(3)).toEqual([JSON.stringify({ useAutoModeDuringPlan: false })]);
  });

  it('merges the interactive acknowledgement into the single existing launch overlay', () => {
    const args = resolveClaudeLaunchSettingsOverlayArgs({
      args: ['--settings', JSON.stringify({ ultracode: true })],
      interactionKind: 'interactive_terminal',
      permissionMode: 'bypassPermissions',
      launchSettings: {
        statusLine: { type: 'command', command: 'status-forwarder' },
      },
    });
    expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
        ultracode: true,
        statusLine: { type: 'command', command: 'status-forwarder' },
        skipDangerousModePermissionPrompt: true,
    });
  });

  it('reads file-backed settings into the inline launch overlay without creating a sibling file', async () => {
    const settingsDir = await mkdtemp(join(tmpdir(), 'happier-claude-launch-settings-'));
    const settingsPath = join(settingsDir, 'settings.json');
    const sourceSettings = { permissions: {
      allow: ['mcp__happier__change_title'],
      deny: ['Bash'],
    } };
    await writeFile(settingsPath, JSON.stringify(sourceSettings));

    try {
      const args = resolveClaudeLaunchSettingsOverlayArgs({
        args: ['--settings', settingsPath],
        interactionKind: 'interactive_terminal',
        permissionMode: 'bypassPermissions',
        launchSettings: {},
      });
      expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
      expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
          permissions: { allow: expect.arrayContaining(['mcp__happier__change_title']), deny: ['Bash'] },
          skipDangerousModePermissionPrompt: true,
      });
      expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual(sourceSettings);
      expect(await readdir(settingsDir)).toEqual(['settings.json']);
    } finally {
      await rm(settingsDir, { recursive: true, force: true });
    }
  });


  it('inherits the host user identity required by local Claude auth unless explicitly unset', () => {
    expect(resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: {
        values: { CLAUDE_CONFIG_DIR: '/tmp/claude-config' },
        unset: [],
      },
      processEnv: {
        USER: 'local-claude-user',
      },
    })).toEqual({
      CLAUDE_CONFIG_DIR: '/tmp/claude-config',
      USER: 'local-claude-user',
    });

    expect(resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: {
        values: { CLAUDE_CONFIG_DIR: '/tmp/claude-config' },
        unset: ['USER'],
      },
      processEnv: {
        USER: 'local-claude-user',
      },
    })).toEqual({
      CLAUDE_CONFIG_DIR: '/tmp/claude-config',
    });
  });

  it('keeps an explicit launch user identity authoritative over the host default', () => {
    expect(resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: {
        values: { USER: 'explicit-claude-user' },
        unset: [],
      },
      processEnv: {
        USER: 'local-claude-user',
      },
    })).toEqual({
      USER: 'explicit-claude-user',
    });
  });

  it('restores released same-key account values into the native Claude launch with one snapshot read', async () => {
    const get = vi.fn();
    const snapshot = vi.fn(async () => ({
      values: {
        claudeCodeExperimentalAgentTeamsEnabled: true,
        claudeRemoteSettingSourcesV2: ['project'],
        claudeRemoteAdvancedOptionsJson: JSON.stringify({
          plugins: [{ type: 'local', path: '/tmp/plugin' }],
          maxTurns: 999,
        }),
      },
    }));

    await expect(resolveClaudeNativeLaunchSettings({
      settings: { get, snapshot },
      launchEnv: { EXISTING_ENV: 'kept' },
      includeAdvancedOptions: true,
    })).resolves.toEqual({
      launchEnv: {
        EXISTING_ENV: 'kept',
        CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
      },
      advancedOptions: {
        plugins: [{ type: 'local', path: '/tmp/plugin' }],
      },
      settingSources: ['project'],
    });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
  });

  it('preserves an explicitly empty settings-source selection', async () => {
    await expect(resolveClaudeNativeLaunchSettings({
      settings: {
        get: async (key) => key === 'claudeRemoteSettingSourcesV2' ? [] : null,
        snapshot: async () => ({ values: { claudeRemoteSettingSourcesV2: [] } }),
      },
      launchEnv: {},
      includeAdvancedOptions: false,
    })).resolves.toMatchObject({ settingSources: [] });
  });

  it('resolves stored legacy source selection before declaration defaults', async () => {
    await expect(resolveClaudeNativeLaunchSettings({
      settings: {
        get: async (key) => key === 'claudeRemoteSettingSourcesV2' ? ['user', 'project', 'local'] : null,
        snapshot: async () => ({ values: { claudeRemoteSettingSources: 'none' } }),
      },
      launchEnv: {},
      includeAdvancedOptions: false,
    })).resolves.toMatchObject({ settingSources: [] });
  });

  it('preserves caller launch state alongside defaults for absent or malformed settings', async () => {
    const launchEnv = {
      EXISTING_ENV: 'kept',
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: 'caller-owned',
    };
    await expect(resolveClaudeNativeLaunchSettings({
      settings: { get: vi.fn(async () => 'not-enabled'), snapshot: async () => ({ values: {} }) },
      launchEnv,
      includeAdvancedOptions: false,
    })).resolves.toEqual({
      launchEnv,
      advancedOptions: {},
      settingSources: ['user', 'project', 'local'],
    });
  });
});
