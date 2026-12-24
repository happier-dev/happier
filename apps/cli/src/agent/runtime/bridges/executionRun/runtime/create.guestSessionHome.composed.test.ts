import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The daemon's control route is another process; it answers with the real home preparation or a lent account's home.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import { findCatalogEntry } from '@/agent/catalog/registry';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { configuration } from '@/configuration';
import { createExecutionRunRequesterHomePreparer } from '@/daemon/connectedServices/runs/requesterHome';
import { REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV } from '@/daemon/sessionEncryption/requesterSessionCustody';
import { createRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';

const AGENTS = [['opencode', 'XDG_DATA_HOME'], ['codex', 'CODEX_HOME'], ['claude', 'CLAUDE_CONFIG_DIR']] as const;
const OPENAI_CODEX_ACCOUNT_SERVICE_ID = 'happier.agent.codex/openai-codex';

/**
 * The Session's process is signed in as its person, so its background Run is that person's own work. Only the
 * daemon's private file names whose computer it is. Real: that file, the plugins' home declarations, the home
 * preparation and the Run's launch environment. The Agent itself is the boundary.
 */
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [
    'happier.agent.codex', 'happier.agent.claude', 'happier.agent.opencode'] } });
}, 120_000);
afterAll(async () => { await runtime?.dispose(); });

const materialized = () => join(configuration.activeServerDir, 'run-homes');
const lentBindings = { v: 2, bindingsByServiceId: {
  [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'connected', selection: 'profile', profileId: 'lent' } } } as const;
beforeEach(() => {
  daemon.prepare.mockReset().mockImplementation(async input => {
    const env = input.requesterHome
      ? (await createExecutionRunRequesterHomePreparer({ activeServerDir: configuration.activeServerDir, readIsolation: () => undefined,
        resolveBaseDir: async () => materialized() })({ runKey: input.runId, agentId: input.agentId as CatalogAgentId,
        parentSessionId: 'session', sessionDirectory: input.cwd }))!.env
      : { CODEX_HOME: '/lent-account/codex-home' };
    return { ok: true, result: { activationId: 'activation', env, connectedServicesBindings: input.connectedServices } } as never;
  });
});
afterEach(() => { vi.unstubAllEnvs(); });

async function openRun(input: Readonly<{ agentId: string; computerOwner: string; encryptionMode?: 'plain' | 'e2ee'; lent?: true }>) {
  const { agentId } = input;
  const sessionId = `session-${agentId}-${input.computerOwner}-${input.encryptionMode}-${input.lent}`;
  const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir, sessionId,
    attribution: { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'machine', installationId: 'installation' },
    credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`, encryption: null },
    homeServerIdentityId: 'srv_home',
    machineAdmission: { custodianAccountId: input.computerOwner, role: 'use', encryptionMode: input.encryptionMode ?? 'plain' } });
  const stopped = new Error('Stopped at the Agent boundary');
  let launch: ReturnType<typeof buildLaunchEnvironment> | undefined;
  const resolution = { backendId: agentId, agentId, provenance: 'first_party', backend: { id: agentId, agentId },
    agent: { id: agentId, provenance: 'first_party', catalogEntry: findCatalogEntry(agentId as CatalogAgentId) },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      launch = buildLaunchEnvironment(options);
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const run = createExecutionRunRuntime({ launchAuthority: 'installed_account', cwd: configuration.happyHomeDir, scope: 'session_owned',
    runId: `run-${sessionId}`, backendId: agentId, permissionMode: 'default', connectedServices: input.lent ? lentBindings : null,
    start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
    engineRegistry: { resolveForBackendId: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  await runInHostedSessionScope({ environment: { ...process.env,
    ...Object.fromEntries(AGENTS.map(([, home]) => [home, undefined])), HOME: '/computer-owner', CHOSEN_BY_THE_PERSON: 'dummy-value',
    [REQUESTER_SESSION_ID_ENV]: sessionId, [REQUESTER_SESSION_CREDENTIAL_FILE_ENV]: custody.path } },
  async () => { await expect(run.provisionRuntime()).rejects.toBe(stopped); });
  if (!launch) throw new Error('The Agent boundary was not reached');
  return launch.values;
}

it.each(AGENTS.flatMap(([agentId, home]) => (['plain', 'e2ee'] as const).map(encryptionMode => ({ agentId, home, encryptionMode }))))(
  "starts $agentId in a guest's background Run in a home of its own ($encryptionMode Account)", async ({ agentId, home, encryptionMode }) => {
    const values = await openRun({ agentId, computerOwner: 'computer-owner', encryptionMode });
    expect(values[home]?.startsWith(materialized())).toBe(true);
    // What the guest set for the Session keeps working in its Runs.
    expect(values).toHaveProperty('CHOSEN_BY_THE_PERSON');
  });

it.each(AGENTS)("starts %s in the ordinary home when the computer is the person's own", async (agentId, home) => {
  const values = await openRun({ agentId, computerOwner: 'guest' });
  expect(values[home]).toBeUndefined();
  expect(values.HOME).toBe('/computer-owner');
  expect(daemon.prepare).not.toHaveBeenCalled();
});

it("keeps a guest's background Run on the account lent to it", async () => {
  expect(await openRun({ agentId: 'codex', computerOwner: 'computer-owner', lent: true })).toMatchObject({ CODEX_HOME: '/lent-account/codex-home' });
  expect(daemon.prepare).toHaveBeenCalledTimes(1);
});
