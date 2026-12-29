import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_STATE_SHARING_DESCRIPTOR, CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '@happier-dev/plugins-claude/agent';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { beforeEach, expect, it, vi } from 'vitest';

// The daemon's control route is another process; it prepares and releases the home.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
  release: vi.fn<typeof import('@/daemon/controlClient')['releaseExecutionRunConnectedServices']>(),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  releaseExecutionRunConnectedServices: daemon.release,
}));

import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';

beforeEach(() => {
  daemon.prepare.mockReset().mockResolvedValue({ ok: true, result: { activationId: 'home-activation', env: {} } } as never);
  daemon.release.mockReset();
});

it.each([
  { scenario: 'releases', release: async () => ({ ok: true, released: true }) },
  { scenario: 'cannot release', release: async () => { throw new Error('Release failed'); } },
])('keeps the preparation failure when it $scenario the prepared Agent home', async ({ release }) => {
  daemon.release.mockImplementation(release as never);
  const refused = new Error('The Agent account launch was refused');
  const createExecutionRunBackend = vi.fn();
  const resolution = { backendId: 'codex', agentId: 'codex', provenance: 'first_party', backend: { id: 'codex', agentId: 'codex' },
    agent: { id: 'codex', provenance: 'first_party',
      catalogEntry: { prepareConnectedAccountLaunchEnvironment: () => { throw refused; } } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend } }, executionSurfaces: {}, diagnostics: [] };
  const runtime = createExecutionRunRuntime({ cwd: '/repo', scope: 'session_owned', runId: 'run-with-home', backendId: 'codex',
    launchAuthority: 'requester', runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    permissionMode: 'default', connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
    engineRegistry: { resolveForBackendId: async () => resolution, resolveForAgentTarget: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });

  await expect(runtime.provisionRuntime()).rejects.toBe(refused);

  expect(createExecutionRunBackend).not.toHaveBeenCalled();
  expect(daemon.release).toHaveBeenCalledTimes(1);
  expect(daemon.release).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-with-home', activationId: 'home-activation' }));
});

it.each([
  { scope: 'detached', home: '/guest/native-home' },
  { scope: 'session_owned', home: '/guest/native-home' },
  { scope: 'detached', home: undefined },
] as const)('uses only the guest’s admitted Gemini home ($scope, $home)', async ({ scope, home }) => {
  const env = home === undefined ? {} : { GEMINI_CLI_HOME: home };
  daemon.prepare.mockResolvedValue({ ok: true, result: { activationId: 'guest-home', env } } as never);
  const stopped = new Error('Stopped at the Agent process boundary');
  let launchEnvironment: ReturnType<typeof buildLaunchEnvironment> | undefined;
  const resolution = { backendId: 'gemini', agentId: 'gemini', provenance: 'first_party', backend: { id: 'gemini', agentId: 'gemini' },
    agent: { id: 'gemini', provenance: 'first_party', catalogEntry: {
      getConnectedServiceStateSharingDescriptor: async () => ({ nativeHome: { environmentKey: 'GEMINI_CLI_HOME' } }),
      // An Agent preference may fall back to the computer owner's home.
      resolveSessionRuntimePreferences: async () => ({ environmentVariables: { GEMINI_CLI_HOME: '/machine-owner-home' } }),
    } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      launchEnvironment = buildLaunchEnvironment(options);
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const launch = { launchAuthority: 'requester' } as const;
  const runtime = createExecutionRunRuntime({ ...launch, cwd: '/repo', scope, runId: 'guest-run', backendId: 'gemini',
    permissionMode: 'default', connectedServices: null,
    start: { intent: 'agent', retentionPolicy: 'resumable' }, engineRegistry: { resolveForBackendId: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });

  await runInHostedSessionScope({ environment: {
    ...process.env, HOME: '/machine-owner-home', GEMINI_CLI_HOME: '/machine-owner-home', GEMINI_API_KEY: 'machine-owner-key',
  } }, async () => {
    await expect(runtime.provisionRuntime()).rejects.toBe(stopped);
  });
  expect(launchEnvironment?.values.GEMINI_CLI_HOME).toBe(home);
  expect(launchEnvironment?.values).not.toHaveProperty('GEMINI_API_KEY');
});

it.each([
  { name: 'ordinary', home: 'owner', token: null },
  { name: 'inherited connected', home: 'connected', token: 'no-key-required' },
  { name: 'inherited Preset', home: 'preset', token: 'no-key-required' },
  { name: 'guest requester', home: 'guest', token: 'no-key-required' },
  { name: 'old daemon response', home: 'owner', token: 'no-key-required' },
  { name: 'old adapter result', home: 'owner', token: 'no-key-required' },
])('launches an attached child with the $name home', async ({ name, home, token }) => {
  const cwd = await mkdtemp(join(tmpdir(), 'happier-run-claude-home-'));
  const ordinaryNativeHome = join(cwd, 'owner');
  const effectiveHome = join(cwd, home);
  const guest = name === 'guest requester';
  const model = { id: 'gateway-model', name: 'Gateway model', source: 'manual' as const };
  const selection = { agentTargetKey: 'backend:claude', providerConnectionId: ProviderConnectionIdSchema.parse('pc_run_gateway'), modelId: model.id };
  const endpoint = { endpointTemplateId: 'anthropic-messages', normalizedUrl: 'https://gateway.example', protocol: 'anthropic', publicHeaders: {} } as const;
  const raw = await CLAUDE_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1, prepared: CLAUDE_PROVIDER_BINDING_ADAPTER_V1.prepare(),
    binding: { v: 1, agentTargetKey: selection.agentTargetKey, selection: { connectionId: selection.providerConnectionId, model },
      contributionKey: null, endpoint, runtimeCredentialTransport: null, compatibilityFingerprint: 'fixture-compatibility' },
    credential: { kind: 'none' } });
  if (raw.kind !== 'spawnEnv') throw new Error('Expected Claude environment material');
  const environment = Object.fromEntries(raw.env.flatMap(({ name, value }) => value === null ? [] : [[name, value]]));
  const unsetEnvKeys = raw.env.flatMap(({ name, value }) => value === null ? [name] : []);
  const stopped = new Error('Finished observing the Agent child');
  let child: unknown;
  const resolution = { backendId: 'claude', agentId: 'claude', provenance: 'first_party', backend: { id: 'claude', agentId: 'claude' },
    agent: { id: 'claude', provenance: 'first_party', catalogEntry: {
      getConnectedServiceStateSharingDescriptor: async () => AGENT_STATE_SHARING_DESCRIPTOR,
    } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      const env = buildLaunchEnvironment(options).values;
      child = JSON.parse(execFileSync(process.execPath, ['-e', `
        const { readFileSync } = require('node:fs');
        const { join } = require('node:path');
        const home = process.env.CLAUDE_CONFIG_DIR;
        const token = process.env.ANTHROPIC_AUTH_TOKEN;
        console.log(JSON.stringify({ home, token: token ?? null,
          address: process.env.ANTHROPIC_BASE_URL,
          file: token || !home ? null : JSON.parse(readFileSync(join(home, '.credentials.json'))).fixture }));
      `], { env, encoding: 'utf8' }));
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const runtime = createExecutionRunRuntime({ cwd, scope: 'session_owned', runId: 'claude-address-only', backendId: 'claude',
    backendTarget: { kind: 'backend', backendId: 'claude' }, launchAuthority: guest ? 'requester' : 'installed_account',
    permissionMode: 'default', connectedServices: null, modelSelection: selection,
    start: { intent: 'agent', retentionPolicy: 'resumable' },
    resolveAccountSettingsSnapshot: Object.assign(async () => null, { admittedAccountScopeKey: 'claude-fixture' }),
    providerLaunch: { prepareLaunch: async () => ({ environment, unsetEnvKeys,
      ...(name === 'old daemon response' ? {} : { ordinaryNativeHome }),
      providerBinding: { model, connectionId: selection.providerConnectionId,
        upstream: { protocol: endpoint.protocol, normalizedUrl: endpoint.normalizedUrl, credential: 'none' },
        materialization: { v: 1, kind: 'spawnEnv', ...(name === 'old adapter result' ? {}
          : { nativeSignInStandInEnvKeys: raw.nativeSignInStandInEnvKeys }) } },
      additionalRedactionValues: [], revalidateBeforeCommit: async () => ({ ok: true }),
      sanitizeDiagnosticText: value => value, cleanupOnExit: async () => undefined }) },
    engineRegistry: { resolveForBackendId: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  try {
    await mkdir(effectiveHome);
    await writeFile(join(effectiveHome, '.credentials.json'), JSON.stringify({ fixture: home }));
    if (guest) daemon.prepare.mockResolvedValue({ ok: true, result: { activationId: 'guest-home',
      env: { CLAUDE_CONFIG_DIR: effectiveHome } } } as never);
    // The away cases use the inherited path as their effective home too. Using
    // this environment for the ordinary-home comparison would incorrectly remove the token.
    await runInHostedSessionScope({ environment: { PATH: process.env.PATH,
      HOME: cwd, CLAUDE_CONFIG_DIR: guest ? ordinaryNativeHome : effectiveHome } }, async () => {
      await expect(runtime.provisionRuntime()).rejects.toThrow(stopped.message);
    });
    expect(child).toEqual({ home: effectiveHome, token, address: 'https://gateway.example/', file: token ? null : home });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
