import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { RestrictedStartLaunchProfileV1Schema, type RestrictedStartLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';

import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { resolveCliEngineRegistry, type ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { redactTranscriptSecrets, runInExecutionRunTranscriptSecretScope } from '@/api/session/client/transport/transcriptSecretRedaction';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { CODEX_PROVIDER_OWNED_ENV_KEYS } from '../../../../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { projectExecutionRunError } from '../errors';
import { readPresetHomeAnswers, type PresetVariables } from '../testkit/presetHome';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';

const PRESET = 'shared-id';
const RUN_PRESET = 'run-selected-preset';
let ownerPresetId = PRESET;
const providerRequirements = { acceptsProtocols: ['openai-responses'], required: { streaming: true },
  credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
  authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [...CODEX_PROVIDER_OWNED_ENV_KEYS] },
  materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true };
const tokenFor = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
/** The computer's own Account and the person who started the Run keep different values under the same Preset id. */
const values: Record<string, PresetVariables | undefined> = {};
/** The person's Account is encrypted, and its key isn't on this computer. */
let encrypted = false;
let base = '';
let home: ReturnType<typeof createServer>;

// The Home is the boundary. It answers each Account with that Account's own Preset.
beforeAll(async () => {
  home = createServer((request, response) => {
    const path = request.url?.split('?')[0];
    const accountId = Object.keys(values).find(id => request.headers.authorization === `Bearer ${tokenFor(id)}`);
    const mode = encrypted && accountId === 'requester' ? 'e2ee' : 'plain';
    const answer = path === '/v1/account/encryption/currentness' ? { mode, version: 1, settingsVersion: 7,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
      : path === '/v1/account/encryption' ? { mode, updatedAt: 1 }
      : path === '/v2/account/settings' ? { version: 7, content: { t: 'plain', v: {} } }
      : path === '/v1/artifacts' ? artifactListResponse(request.url ?? '', [])
      : readPresetHomeAnswers(accountId === 'owner' ? ownerPresetId : PRESET, accountId ? values[accountId] : undefined)[path ?? ''];
    response.setHeader('Content-Type', 'application/json');
    response.statusCode = !accountId ? 401 : answer ? 200 : 404;
    response.end(JSON.stringify(answer ?? { error: 'unsupported' }));
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
});
afterAll(async () => { home.closeAllConnections(); await new Promise(resolve => home.close(resolve)); });
beforeEach(() => {
  vi.stubEnv('COMPUTER_ONLY', 'from-the-computer');
  ownerPresetId = PRESET;
  values.owner = [{ name: 'CHOICE', value: 'owner-value' }, { name: 'COPIED', value: '${COMPUTER_ONLY}' }];
  values.requester = [{ name: 'CHOICE', value: 'requester-value' }, { name: 'COPIED', value: '${COMPUTER_ONLY}' },
    { name: 'TYPED_SECRET', value: 'typed-secret-value', isSecret: true }];
  setActiveAccountSettingsSnapshot(snapshotOf('owner'));
});
afterEach(() => { encrypted = false; vi.unstubAllEnvs(); resetActiveAccountSettingsSnapshotForTests(); });

const snapshotOf = (accountId: string) => ({ source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
  settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: tokenFor(accountId), encryption: null }) });

function accountReader(accountId: string) {
  const operation = createInvocationSavedSecretOperationContextV1({ credentials: { token: tokenFor(accountId), encryption: null },
    snapshot: snapshotOf(accountId), serverHttpBaseUrl: base, isCurrent: async () => true });
  return Object.assign(async () => operation.readSnapshot(), { readOperationContext: () => operation });
}

/** Stops at the Agent boundary. Returns the environment the Agent would open with, and what its writing would show of a text. */
async function openRun(input: Readonly<{ accountId?: string; own?: boolean; presetId?: string; inherited?: boolean; review?: boolean; scope?: 'detached' | 'session_owned'; broughtPreset?: RestrictedStartLaunchProfileV1; secrets?: Readonly<Record<string, string>> }>) {
  let opened: Readonly<{ launch: ReturnType<typeof buildLaunchEnvironment>; shown: string }> | undefined;
  const stopped = new Error('Stopped at the Agent boundary');
  const resolution = { backendId: 'codex', agentId: 'codex', provenance: 'first_party', backend: { id: 'codex', agentId: 'codex' },
    agent: { id: 'codex', provenance: 'first_party', definition: { providerRequirements } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      opened = { launch: buildLaunchEnvironment(options), shown: redactTranscriptSecrets('requester-value typed-secret-value') };
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const run = createExecutionRunRuntime({ launchAuthority: input.own === false ? 'unattributed' : 'installed_account', cwd: '/repo',
    scope: input.scope ?? 'detached', runId: 'run-preset', backendId: 'codex', permissionMode: 'default', connectedServices: null,
    start: { intent: input.review ? 'review' : 'delegate', retentionPolicy: 'resumable' }, presetId: input.presetId ?? PRESET, presetInherited: input.inherited,
    ...(input.broughtPreset ? { broughtPreset: input.broughtPreset } : {}),
    ...(input.secrets ? { secretReferenceEnvironment: input.secrets } : {}),
    ...(input.accountId ? { resolveAccountSettingsSnapshot: accountReader(input.accountId) } : {}),
    engineRegistry: { resolveForBackendId: async () => resolution, contributions: { agentDefinitionsById: new Map(),
      providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  const failure = await runInExecutionRunTranscriptSecretScope(new Map(), () => run.provisionRuntime()).catch((error: unknown) => error);
  return { launch: opened?.launch, shown: opened?.shown, error: failure === stopped ? undefined : projectExecutionRunError(failure) };
}

it("starts a Run with its Preset's values, as a Session start does", async () => {
  const { launch } = await openRun({ accountId: 'owner' });
  expect(launch?.values).toMatchObject({ CHOICE: 'owner-value', COPIED: 'from-the-computer' });
});

it("reads another person's Run from that person's Preset, and gives it nothing of the computer's environment", async () => {
  const { launch } = await openRun({ accountId: 'requester', own: false });
  expect(launch?.values).toMatchObject({ CHOICE: 'requester-value', TYPED_SECRET: 'typed-secret-value' });
  expect(launch?.values.COPIED).not.toBe('from-the-computer');
});

it("opens a detached Run with the encrypted guest's carried Preset and hides its secret", async () => {
  encrypted = true;
  const broughtPreset = RestrictedStartLaunchProfileV1Schema.parse({
    id: PRESET, name: 'Guest', environmentVariables: [{ name: 'CHOICE', value: 'guest-carried' }],
    createdAt: 1, updatedAt: 2, version: '1.0.0', isBuiltIn: false,
  });
  const result = await openRun({ accountId: 'requester', own: false, broughtPreset, secrets: { TYPED_SECRET: 'typed-secret-value' } });
  expect(result.launch?.values).toMatchObject({ CHOICE: 'guest-carried', TYPED_SECRET: 'typed-secret-value' });
  expect(result.shown).toContain('requester-value');
  expect(result.shown?.includes('typed-secret-value')).toBe(false);
});

it('hides only the values marked secret from what the Agent writes', async () => {
  const { shown } = await openRun({ accountId: 'requester' });
  expect(shown).toContain('requester-value');
  expect(shown).not.toContain('typed-secret-value');
});

it('lets a Saved Secret win over a plain value of the same name', async () => {
  const { launch } = await openRun({ accountId: 'requester', secrets: { CHOICE: 'from-saved-secret' } });
  expect(launch?.values.CHOICE).toBe('from-saved-secret');
});

it("refuses a Preset with a written value under one of the Agent's own names, as a Session start does", async () => {
  values.requester = [{ name: 'CODEX_API_KEY', value: 'written-key' }];
  for (const inherited of [false, true]) {
    await expect(openRun({ accountId: 'requester', inherited })).resolves.toMatchObject({ launch: undefined,
      error: { code: 'reserved_environment', message: expect.stringContaining('CODEX_API_KEY') } });
  }
});

it('ends with the reason when the Preset is gone', async () => {
  values.requester = undefined;
  await expect(openRun({ accountId: 'requester', presetId: 'gone' })).resolves.toMatchObject({ launch: undefined,
    error: { code: 'profile_resume_unavailable' } });
});

it("starts without values when the Preset that is gone was only its Session's", async () => {
  values.requester = undefined;
  const { launch, error } = await openRun({ accountId: 'requester', presetId: 'gone', inherited: true });
  expect(error).toBeUndefined();
  expect(launch?.values).not.toHaveProperty('CHOICE');
});

it("names an explicitly selected Preset when the person's values didn't arrive", async () => {
  for (const accountId of [undefined, 'requester']) {
    encrypted = accountId !== undefined;
    const named = await openRun({ accountId, own: false });
    expect(named.error?.code).toBe('profile_resume_unavailable');
    expect(named.launch === undefined).toBe(true);
    const inherited = await openRun({ accountId, own: false, inherited: true });
    expect(inherited.error).toBeUndefined();
    expect(inherited.launch?.values).not.toHaveProperty('CHOICE');
  }
});

it("names an unreadable Preset in a shared Session through the same start failure as a detached Run", async () => {
  const request = { accountId: 'requester', own: false };
  const attached = { ...request, scope: 'session_owned' as const };
  const readable = await openRun({ ...attached, review: true });
  expect(readable.launch?.values).toMatchObject({ CHOICE: 'requester-value' });

  encrypted = true;
  const detached = await openRun(request);
  expect(detached.error).toMatchObject({ code: 'profile_resume_unavailable' });
  for (const review of [false, true]) {
    const result = await openRun({ ...attached, review });
    expect(result.launch).toBeUndefined();
    expect(result.error).toEqual(detached.error);
  }
});

it.skipIf(process.platform === 'win32').each([
  { name: 'a detached Run selecting its own Preset', scope: 'detached', inherited: false, executable: 'run-opencode' },
  { name: 'a Run inside a Session selecting its own Preset', scope: 'session_owned', inherited: false, executable: 'run-opencode' },
  { name: 'a Run inside a Session inheriting the Session Preset', scope: 'session_owned', inherited: true, executable: 'session-opencode' },
] as const)('starts the right OpenCode program for $name', async ({ scope, inherited, executable }) => {
  await withTempDir('opencode-run-preset-', async directory => {
    const config = join(directory, 'config');
    const data = join(directory, 'data');
    const cache = join(directory, 'cache');
    const state = join(directory, 'state');
    await Promise.all([config, data, cache, state].map(path => mkdir(path)));
    for (const fileName of ['daemon-opencode', 'session-opencode', 'run-opencode']) {
      writeExecutableShimSync({ dir: directory, fileName, contents: `#!/bin/sh
if [ "$1" = "--version" ]; then printf "1.19.0\n"; exit 0; fi
exit 1
` });
    }
    vi.stubEnv('HAPPIER_OPENCODE_PATH', join(directory, 'daemon-opencode'));
    ownerPresetId = inherited ? PRESET : RUN_PRESET;
    values.owner = [{ name: 'HAPPIER_OPENCODE_PATH', value: join(directory, executable) }];
    const session = scope === 'session_owned' ? createMutableApiSessionClientFixture({ sessionId: 'parent-opencode' }) : null;
    const fixture = await createAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, runtimeOptions: {
        pluginIds: ['happier.agent.opencode'],
        connectedAccounts: {
          getBinding: async () => null,
          watch: () => ({ dispose() {} }),
          async requestSelection() { throw new Error('No Connected Account is configured'); },
          async materialize() { throw new Error('No Connected Account is configured'); },
          async listAccounts() { throw new Error('No Connected Account is configured'); },
          async materializeListedAccount() { throw new Error('No Connected Account is configured'); },
        },
      },
    });
    try {
      await runAddedHostedSession({
        environment: { PATH: directory, HAPPIER_OPENCODE_PATH: join(directory, session ? 'session-opencode' : 'daemon-opencode'), HOME: directory, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data,
          XDG_CACHE_HOME: cache, XDG_STATE_HOME: state },
        workingDirectory: directory, end() {},
      }, async () => {
        const launches: (string | undefined)[] = [];
        const failures: unknown[] = [];
        const registry = {
          ...fixture.registry,
          async createAgentInvocationServices(input: Parameters<NonNullable<typeof fixture.registry.createAgentInvocationServices>>[0]) {
            const services = await fixture.registry.createAgentInvocationServices!(input);
            return {
              ...services,
              exec: { ...services.exec, systemTools: {
                async resolve(request: Parameters<typeof services.exec.systemTools.resolve>[0]) {
                  try {
                    const result = await services.exec.systemTools.resolve(request);
                    launches.push(result.executablePath);
                    return result;
                  } catch (error) {
                    failures.push(error);
                    throw error;
                  }
                },
              } },
            };
          },
        };
        const run = createExecutionRunRuntime({ launchAuthority: 'installed_account', cwd: directory,
          scope, runId: 'opencode-run-preset', backendId: 'opencode', permissionMode: 'default',
          ...(session ? { happierSessionId: session.sessionId, callId: 'call-opencode', sidechainId: 'side-opencode',
            controllerOccurrenceId: 'occurrence-opencode', sessionInteractionHost: { session, machineId: 'preset-machine',
              permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[OpenCode Preset fixture]' }) },
          } : {}),
          connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
          presetId: ownerPresetId, presetInherited: inherited,
          resolveAccountSettingsSnapshot: accountReader('owner'),
          engineRegistry: await resolveCliEngineRegistry({ runtimeRegistry: registry }),
        });
        try {
          // The shim exits at the process boundary. Read the actual tool grant used before serving.
          const failure: unknown = await (async () => {
            const { runtimeId } = await run.provisionRuntime();
            await run.deliverInput(runtimeId, { text: 'Start OpenCode.' });
          })().catch((error: unknown) => error);
          expect(launches[0], JSON.stringify([...failures, failure].map(error => String(error)))).toBe(join(directory, executable));
        } finally {
          await run.dispose();
        }
      });
    } finally {
      await session?.close();
      await fixture.dispose();
    }
  });
}, 30_000);
