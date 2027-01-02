import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { accountSettingsParse, buildBackendTargetKeyV2, ProviderConnectionIdSchema, ProviderProbeObservationIdentityV1Schema } from '@happier-dev/protocol';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { projectProviderDescribeV1 } from '@happier-dev/protocol/providers/connections/describeProjectionV1';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { createRuntimeProviderConnectionServices } from '../connections/runtimeServices';
import { createProviderLaunchResourceScope } from '../lifecycle/resourceScope';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { isRetainedManagedProviderSettingsGrantCurrent } from '../sessions/retainedManagedProviderPolicy';
import { projectSelectedProviderSnapshot, readProviderSettingsForCli } from '../settings/read';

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
const save = (actionId: 'providers.connections.create_contribution' | 'providers.connections.create_custom' | 'providers.connections.update' | 'providers.connections.enabled.set',
  input: Record<string, unknown>, context: Parameters<ReturnType<typeof createProviderActionExecuteV1>>[1] = presentPerson) => {
  const account = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10 + revision,
    readCatalog: async () => ({ status: 'ready', revision, catalog }),
    readDefinitions: async () => [{ contributionKey, definition: provider().definition, provenance: 'first_party' }],
    writeCatalog: async next => { catalog = next.catalog; revision += 1; return { status: 'updated' }; } });
  return createProviderActionExecuteV1({
    assertCurrent() {},
    rpc: async ({ machineId, method, request, context }) => {
      if (request.actionId === 'providers.connections.enabled.set' && request.input.scope === 'machine') {
        // The authenticated Home boundary identifies this as the Account's own Restricted Machine.
        const result = await account(request, context, { machineId, ownRestricted: true });
        if (!result.ok) throw new Error(result.errorCode);
        return result.result;
      }
      machineCalls.push(`${machineId} ${method}`);
      throw new Error('This computer is off');
    },
    setDefault: async () => ({ status: 'applied' }),
    account,
  })(parseProviderActionRequestV1(actionId, input), context);
};

type OnTheirComputer = NonNullable<ActiveAccountSettingsSnapshot['requiresMachineGrant']>;
const snapshot = (requiresMachineGrant?: OnTheirComputer) => ({ source: 'network' as const, scopeKey: 'own-computers',
  settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
  providerConnectionsCatalog: { status: 'ready' as const, revision,
    // Another person's computer never sees the Account-wide yes (savedSecretOperationContext).
    catalog: requiresMachineGrant ? { ...catalog, accountGrants: [] } : catalog },
  ...(requiresMachineGrant ? { requiresMachineGrant } : {}) });

type PreparedProviderLaunch = Extract<Awaited<ReturnType<typeof prepareDaemonProviderLaunch>>, { ok: true }>;
async function start(machineId: string, accountSettingsSnapshot: ActiveAccountSettingsSnapshot = snapshot(),
  inspectLaunch?: (prepared: PreparedProviderLaunch) => Promise<void>) {
  const scope = createProviderLaunchResourceScope();
  try {
    const prepared = await prepareDaemonProviderLaunch({
      options: { directory: runtime.happyHomeDir, backendTarget, machineId },
      effectiveBackendTarget: backendTarget, catalogAgentId: 'claude', modelSelection: selection,
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
      normalizedExistingSessionId: '', providerRuntimeHomeDir: runtime.happyHomeDir,
      processEnv: { [resolveAgentCliOverrideEnvKey('claude')]: executable },
      accountSettingsSnapshot, resolveProvidersFeatureEnabled: () => true,
      // An encrypted person's sign-ins stay off somebody else's computer.
      ...(accountSettingsSnapshot.requiresMachineGrant === 'without_account_sign_in' ? {}
        : { resolveManagedPurposeBindingIntent: async ({ purpose, target }) => ({ purpose, target }) }),
      pluginRuntimeLease: { currentRegistry: runtime.registry, projectRefusals: undefined,
        acquire: async () => runtime.lease, release: async () => {} },
      launchResourceScope: scope,
    });
    if (prepared.ok) await inspectLaunch?.(prepared);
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

it('uses the ordinary machine switch for an address-only connection', async () => {
  const baseUrl = 'https://gateway.example.test/anthropic';
  const template = normalizeCustomProviderTemplateV1({
    name: 'Custom Anthropic gateway', protocol: 'anthropic', baseUrl, catalog: 'manual',
  });
  expect(await save('providers.connections.create_custom', {
    action: 'createCustom', connectionId, template, savedSecretId: null, enable: false,
    manualModels: [{ id: selection.ref.modelId }],
  })).toMatchObject({ ok: true, result: { status: 'success' } });

  const freshMachineId = 'made-for-the-session';
  const setMachineEnabled = (machineId: string, enabled: boolean) => save('providers.connections.enabled.set',
    { action: 'setEnabled', scope: 'machine', connectionId, machineId, enabled });

  expect(await setMachineEnabled('already-enabled', true)).toMatchObject({ ok: true, result: { status: 'success' } });
  expect(await start(freshMachineId)).toMatchObject(refused('provider_connection_disabled'));
  expect(await setMachineEnabled(freshMachineId, true)).toMatchObject({ ok: true, result: { status: 'success' } });
  expect(catalog).toMatchObject({ accountGrants: [], machineGrants: [
    { connectionId, machineId: 'already-enabled' }, { connectionId, machineId: freshMachineId },
  ] });
  expect(await start(freshMachineId, snapshot(), async ({ attempt }) => {
    if (!attempt || !('materializeAfterHooks' in attempt)) throw new Error('Expected Claude launch materialization');
    expect(await attempt.materializeAfterHooks()).toMatchObject({
      ok: true,
      materialization: {
        launchMaterialization: { kind: 'spawnEnv', nativeSignInStandInEnvKeys: ['ANTHROPIC_AUTH_TOKEN'] },
        providerEnvironmentOverlay: expect.arrayContaining([
          { name: 'ANTHROPIC_BASE_URL', value: baseUrl, source: 'provider' },
          { name: 'ANTHROPIC_API_KEY', value: null, source: 'provider' },
          { name: 'ANTHROPIC_AUTH_TOKEN', value: 'no-key-required', source: 'provider' },
        ]),
      },
    });
  })).toMatchObject(started);
  expect(await start(freshMachineId)).toMatchObject(started);
  expect(await start('never-enabled')).toMatchObject(refused('provider_connection_disabled'));
  expect(await start('their-computer', snapshot(true))).toMatchObject(refused('provider_not_enabled_on_machine'));
  expect(await setMachineEnabled(freshMachineId, false)).toMatchObject({ ok: true, result: { status: 'success' } });
  expect(await start(freshMachineId)).toMatchObject(refused('provider_connection_disabled'));
  expect(await start('already-enabled')).toMatchObject(started);

  expect(await save('providers.connections.enabled.set', { action: 'setEnabled', scope: 'account', connectionId, enabled: true }))
    .toMatchObject({ ok: true, result: { status: 'success' } });
  expect(await start('another-new-own-computer')).toMatchObject(started);
  expect(await start('their-computer', snapshot(true))).toMatchObject(refused('provider_not_enabled_on_machine'));
});

/** The two requests a person's App sends to somebody else's computer about their own connection. */
function onTheirComputer(accountMaterialWithheld: boolean) {
  const machineId = 'their-computer';
  const credentials = { token: 'guest-gateway', encryption: null };
  const selected = selectProviderConnectionForActionV1({ connectionId, machineId, snapshot: { status: 'ready', revision, catalog } });
  if (!selected.ok) throw new Error(selected.error.code);
  const services = createRuntimeProviderConnectionServices({ machineId, credentials, happyHomeDir: runtime.happyHomeDir,
    featureGate: { isEnabled: () => true }, resolveRegistry: async () => runtime.registry.contributes,
    runtimeSummary: async () => ({ status: 'success', probeObservationIdentity: ProviderProbeObservationIdentityV1Schema.parse('probe-observation:v1:fixture-current-facts'),
      summary: { health: 'not_checked', modelCount: null, checkedAt: null, endpoints: [] } }),
    operationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' }, snapshot: null, settingsWithheld: true,
      selectedProviderConnection: selected.selectedProviderConnection, ...(accountMaterialWithheld ? { accountMaterialWithheld } : {}) }) });
  return { selected: selected.selectedProviderConnection,
    describe: () => services.describeForRequester(machineId, projectProviderDescribeV1(catalog, { machineId })),
    enable: () => services.mutateConnection({ action: 'setEnabled', scope: 'machine', enabled: true, machineId, connectionId }) };
}

it('keeps the question on another person\'s computer', async () => {
  expect(await create({ kind: 'sessionMachine' })).toMatchObject({ ok: true });
  expect(await start('their-computer', snapshot(true))).toMatchObject(refused('provider_not_enabled_on_machine'));
  const enabled = await onTheirComputer(false).enable();
  if (enabled.status !== 'success' || !('machineGrant' in enabled) || !enabled.machineGrant) throw new Error(JSON.stringify(enabled));
  catalog = { ...catalog, machineGrants: [enabled.machineGrant] };
  expect(await start('their-computer', snapshot(true))).toMatchObject(started);
  // The same yes, saved before the Account was encrypted, has no effect.
  expect(await start('their-computer', snapshot('without_account_sign_in'))).toMatchObject(refused('provider_own_machine_required'));
});

it.each([
  { kind: 'sessionMachine' },
  { kind: 'machine', machineId: 'computer-a' },
])('refuses managed Gateway placement $kind where the encrypted Account sign-in is missing', async (placement) => {
  expect(await create(placement)).toMatchObject({ ok: true });
  const { selected, describe, enable } = onTheirComputer(true);
  const guestSnapshot = projectSelectedProviderSnapshot(selected, {
    scopeKey: 'own-computers', ownerAccountId: 'guest', withoutAccountSignIn: true,
  });
  expect(await start('their-computer', guestSnapshot)).toMatchObject(refused('provider_own_machine_required'));
  expect(await describe()).toMatchObject({ status: 'success', connections: [{ authorized: false,
    authorizationError: { code: 'provider_own_machine_required' } }] });
  expect(await enable()).toMatchObject({ status: 'error', error: { code: 'provider_own_machine_required' } });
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
