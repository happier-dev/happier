import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { accountSettingsParse, buildBackendTargetKeyV2, ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { createProviderLaunchResourceScope } from '../lifecycle/resourceScope';
import { isRetainedManagedProviderSettingsGrantCurrent } from '../sessions/retainedManagedProviderPolicy';
import { readProviderSettingsForCli } from '../settings/read';

const connectionId = ProviderConnectionIdSchema.parse('main-gateway');
const contributionKey = 'happier.provider.cliproxyapi/cliproxyapi';
const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } as const;
const selection = { v: 1 as const, updatedAt: 1, ref: {
  providerConnectionId: connectionId, agentTargetKey: buildBackendTargetKeyV2(backendTarget), modelId: 'muse-spark-1.3-contributor',
} };
const presentPerson = { surface: 'ui', authority: 'present_user' } as const;

let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let executable: string;
let catalog: ProviderConnectionsCatalogV1;
let revision: number;
let machineCalls: string[];
beforeEach(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    pluginIds: ['happier.agent.claude', 'happier.agent.muse', 'happier.provider.cliproxyapi'] } });
  executable = await writeExecutableShim({ dir: runtime.happyHomeDir,
    fileName: process.platform === 'win32' ? 'claude.cmd' : 'claude',
    contents: process.platform === 'win32' ? '@echo off\r\necho 2.1.200\r\n' : '#!/bin/sh\necho 2.1.200\n' });
  catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1; revision = 1; machineCalls = [];
});
afterEach(async () => { await runtime.dispose(); });

const provider = () => {
  const found = runtime.registry.contributes.providersByContributionKey?.get(contributionKey);
  if (!found) throw new Error('Expected bundled Gateway declaration');
  return found;
};

/** The App's own save. Only the Home row and the call to a computer are stand-ins; nobody writes a grant by hand. */
const save = (actionId: 'providers.connections.create_contribution' | 'providers.connections.update' | 'providers.connections.enabled.set',
  input: Record<string, unknown>, context: Parameters<ReturnType<typeof createProviderActionExecuteV1>>[1] = presentPerson) =>
  createProviderActionExecuteV1({
    assertCurrent() {},
    rpc: async ({ machineId, method }) => { machineCalls.push(`${machineId} ${method}`); throw new Error('This computer is off'); },
    setDefault: async () => ({ status: 'applied' }),
    account: createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10 + revision,
      readCatalog: async () => ({ status: 'ready', revision, catalog }),
      readDefinitions: async () => [{ contributionKey, definition: provider().definition, provenance: 'first_party' }],
      writeCatalog: async next => { catalog = next.catalog; revision += 1; return { status: 'updated' }; } }),
  })(parseProviderActionRequestV1(actionId, input), context);

const snapshot = (requiresMachineGrant?: true) => ({ source: 'network' as const, scopeKey: 'own-computers',
  settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
  providerConnectionsCatalog: { status: 'ready' as const, revision,
    // Another person's computer never sees the Account-wide yes (savedSecretOperationContext).
    catalog: requiresMachineGrant ? { ...catalog, accountGrants: [] } : catalog },
  ...(requiresMachineGrant ? { requiresMachineGrant } : {}) });

async function start(machineId: string, requiresMachineGrant?: true) {
  const scope = createProviderLaunchResourceScope();
  try {
    const prepared = await prepareDaemonProviderLaunch({
      options: { directory: runtime.happyHomeDir, backendTarget, machineId },
      effectiveBackendTarget: backendTarget, catalogAgentId: 'claude', modelSelection: selection,
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
      normalizedExistingSessionId: '', providerRuntimeHomeDir: runtime.happyHomeDir,
      processEnv: { [resolveAgentCliOverrideEnvKey('claude')]: executable },
      accountSettingsSnapshot: snapshot(requiresMachineGrant), resolveProvidersFeatureEnabled: () => true,
      resolveManagedPurposeBindingIntent: async ({ purpose, target }) => ({ purpose, target }),
      pluginRuntimeLease: { currentRegistry: runtime.registry, acquire: async () => runtime.lease, release: async () => {} },
      launchResourceScope: scope,
    });
    return prepared.ok ? prepared.attempt?.authorization.sessionBindingMetadata : prepared.result;
  } finally { await scope.release(); }
}

const create = (gatewayPlacement: Record<string, unknown>) => {
  const family = provider().definition.connectedAccounts?.find(candidate => candidate.purpose === 'meta-upstream');
  if (!family || typeof family.service === 'string') throw new Error('Expected qualified Muse family');
  return save('providers.connections.create_contribution', { action: 'createContribution', connectionId, contributionKey,
    displayName: null, savedSecretId: null, enable: true, gatewayPlacement,
    deployment: { kind: 'managedLocal', purposeBindingDefaults: { [family.purpose]: { kind: 'account',
      account: { service: family.service, accountId: 'muse-account' } } } } });
};
const place = (gatewayPlacement: Record<string, unknown>, context?: Parameters<typeof save>[2]) => save('providers.connections.update',
  { action: 'update', connectionId, expectedRevision: catalog.connections[0]!.revision, gatewayPlacement }, context);

const started = { connectionId, protocol: 'anthropic', model: { id: selection.ref.modelId } };
const refused = (code: string) => ({ errorDetail: { providerError: { code } } });

it('starts on both own computers after creating the gateway, and goes on after its place was changed', async () => {
  expect(await create({ kind: 'sessionMachine' })).toMatchObject({ ok: true });
  expect(await start('computer-a')).toMatchObject(started);
  const onB = await start('computer-b');
  expect(onB).toMatchObject(started);
  // A running Session's gateway stays authorized by the same yes, and stops with it.
  const basis = onB && 'runtimeBindingBasis' in onB ? onB.runtimeBindingBasis : undefined;
  if (!basis) throw new Error('Expected a managed runtime basis');
  const current = () => isRetainedManagedProviderSettingsGrantCurrent({ machineId: 'computer-b', runtimeBindingBasis: basis,
    providerSettings: readProviderSettingsForCli(snapshot()).settings });
  expect(current()).toBe(true);
  expect(await place({ kind: 'machine', machineId: 'computer-a' })).toMatchObject({ ok: true });
  // Its next message still goes through after the move.
  expect(current()).toBe(true);
  expect(await start('computer-a')).toMatchObject(started);
  expect(await place({ kind: 'sessionMachine' })).toMatchObject({ ok: true });
  expect(await start('computer-a')).toMatchObject(started);
  expect(await start('computer-b')).toMatchObject(started);
  expect(await save('providers.connections.enabled.set', { action: 'setEnabled', scope: 'connection', connectionId, enabled: false }))
    .toMatchObject({ ok: true });
  expect(await start('computer-b')).toMatchObject(refused('provider_not_enabled_on_machine'));
  expect(current()).toBe(false);
  expect(machineCalls).toEqual([]);
});

it('keeps the question on another person\'s computer', async () => {
  expect(await create({ kind: 'sessionMachine' })).toMatchObject({ ok: true });
  expect(await start('their-computer', true)).toMatchObject(refused('provider_not_enabled_on_machine'));
});

it.each([
  ['the owner\'s own yes to the question', { approvedActionReplay: { artifactId: 'placement', approvedGatewayMove: true } }, true],
  ['somebody else\'s yes to the question', { approvedActionReplay: { artifactId: 'placement' } }, false],
  ['an Agent nobody asked', { surface: 'agent', authority: 'account_automation' }, false],
] as const)('after a move by %s the gateway is on: %s', async (_who, context, on) => {
  expect(await create({ kind: 'machine', machineId: 'computer-a' })).toMatchObject({ ok: true });
  expect(await place({ kind: 'sessionMachine' }, context as unknown as Parameters<typeof save>[2])).toMatchObject({ ok: true });
  expect(await start('computer-b')).toMatchObject(on ? started : refused('provider_account_grant_stale'));
});
