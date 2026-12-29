import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { OPENAI_CODEX_OAUTH_PROFILE } from '@happier-dev/protocol/agents/codex/oauth-profile';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { ConnectedServiceAuthGroupPolicyV2Schema } from '@happier-dev/protocol/connect/connectedServiceSchemas';
import { qualifiedConnectedAccountPreferenceServiceKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { normalizeSessionTeamCredentialLaunch } from '@/session/services/sessionTeamCredentialLaunch';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import { createBuiltInQualifiedNativeRefreshHarness } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { createCredentialHealthPoolRotation } from '../connectedServices/runtimeAuth/createCredentialHealthPoolRotation';
import { InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from '../connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';

// This is the existing CLI/Home source-composition corridor: resolve each app's
// aliases at its owner using vitest.source.integration.config.ts.
const server = '../../../../server/sources/';
const { projectTeamCredentialProviderModels }: typeof import('../../../../server/sources/app/teams/credentials/providerModelProjection') =
  await import(server + 'app/teams/credentials/providerModelProjection');
const poolLabel = projectPrivateLabelForRecipientV1({
  stored: sealPrivateLabelV1({ mode: 'plain',
    binding: { entity: 'team_credential_resource', field: 'displayName', id: 'resource' }, value: 'Pool' }),
  recipientAccountId: 'recipient',
});

function stubRejectedCodexRefresh() {
  const providerFetch = vi.fn(async (url: string, init?: { method?: string }) => {
    if (url !== OPENAI_CODEX_OAUTH_PROFILE.tokenUrl || init?.method !== 'POST') {
      throw new Error('Unexpected provider request in Pool fixture');
    }
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  });
  // Node's bundled transport and Bun's native Fetch share this response boundary.
  stubUndiciFetch(providerFetch);
  vi.stubGlobal('fetch', providerFetch);
  return providerFetch;
}
afterEach(() => vi.unstubAllGlobals());

it('settles committed health while an existing selection owns the Pool lease, then rotates through that lease', async () => {
  const providerFetch = stubRejectedCodexRefresh();
  let rotate!: ReturnType<typeof createCredentialHealthPoolRotation>;
  let rotation: Promise<void> | undefined;
  let entered!: () => void;
  const healthEntered = new Promise<void>(resolve => { entered = resolve; });
  const h = await createBuiltInQualifiedNativeRefreshHarness({ groupBinding: true,
    groupPolicy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: true }),
    onReauthRequired: event => { rotation = rotate(event); entered(); return rotation; },
  });
  const leases = new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<typeof h.service>();
  const accountScope = { serverId: 'home', accountId: 'account' };
  const owner = leases.acquire({ serviceId: h.service, groupId: 'pool', accountScope });
  if (owner.kind !== 'owner') throw new Error('Missing existing selection lease');
  let released = false;
  const release = () => { if (!released) { released = true; owner.completeResult({ status: 'stale_context', generation: 7 }); owner.finish(); } };
  let refresh: Promise<unknown> | undefined;
  try {
    rotate = createCredentialHealthPoolRotation({ token: h.credentials.token, leases, accountScope,
      nowMs: () => h.now, runtimeRegistry: new ConnectedServiceRuntimeRegistry(),
      api: h.qualifiedApi, listGroups: h.qualifiedApi.listGroups });
    let refreshSettled = false;
    refresh = h.coordinator.refreshConnectedServiceCredentialForQuota({ serviceId: 'openai-codex', profileId: h.account.accountId, force: true })
      .finally(() => { refreshSettled = true; });
    await expect(Promise.race([
      healthEntered.then(() => 'health_notification'),
      refresh.then(() => 'refresh_settled'),
    ])).resolves.toBe('health_notification');
    // Observe ordering after the actual health event, without a guessed wall-time budget.
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(refreshSettled).toBe(true);
    expect(providerFetch).toHaveBeenCalledOnce();
    expect((await h.readCredential()).health).toMatchObject({ status: 'needs_reauth', reconnectRequired: true });
    expect(h.qualifiedApi.setActiveAccount).not.toHaveBeenCalled();
    release();
    await rotation;
    expect(await h.qualifiedApi.readGroup()).toMatchObject({ activeConnectedAccountId: 'backup', generation: 8 });
  } finally { release(); await refresh; await rotation; await h.dispose(); }
});

it('moves a later Pool when the first Pool cannot be read after reauthentication', async () => {
  stubRejectedCodexRefresh();
  let rotate!: ReturnType<typeof createCredentialHealthPoolRotation>;
  let rotation: Promise<void> | undefined;
  const h = await createBuiltInQualifiedNativeRefreshHarness({ groupBinding: true,
    groupPolicy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: true }),
    onReauthRequired: event => { rotation = rotate(event); return rotation; },
  });
  // Refresh settles independently of the rotation. Observe the rotation outcome below.
  const rotationResult = () => rotation?.catch(() => undefined);
  try {
    const group = await h.qualifiedApi.readGroup();
    const first = { ...group, ref: { ...group.ref, groupId: 'first-pool' } };
    rotate = createCredentialHealthPoolRotation({ token: h.credentials.token,
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      accountScope: { serverId: 'home', accountId: 'account' },
      nowMs: () => h.now, runtimeRegistry: new ConnectedServiceRuntimeRegistry(),
      listGroups: async () => ({ groups: [first, group] }),
      api: { ...h.qualifiedApi, readGroup: async request => {
        if (request.group.groupId === first.ref.groupId) throw new Error('Pool read unavailable');
        return h.qualifiedApi.readGroup();
      } },
    });
    await h.coordinator.refreshConnectedServiceCredentialForQuota({ serviceId: 'openai-codex', profileId: h.account.accountId, force: true });
    await rotationResult();
    expect(await h.qualifiedApi.readGroup()).toMatchObject({ activeConnectedAccountId: 'backup', generation: 8 });
  } finally { await rotationResult(); await h.dispose(); }
});

it.each([false, true])('commits real refresh reauth, rotates only through the owner, and carries Pool truth into Team catalog/launch (none healthy=%s)', async noneHealthy => {
  const providerFetch = stubRejectedCodexRefresh();
  let rotate!: ReturnType<typeof createCredentialHealthPoolRotation>;
  let rotation: Promise<void> | undefined;
  let events = 0;
  const h = await createBuiltInQualifiedNativeRefreshHarness({ groupBinding: true, backupNeedsReauth: noneHealthy,
    additionalPluginIds: ['happier.provider.cliproxyapi'],
    groupPolicy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: true }),
    onReauthRequired: event => { events++; rotation = rotate(event); return rotation; },
  });
  try {
    const listGroups = vi.fn(h.qualifiedApi.listGroups);
    rotate = createCredentialHealthPoolRotation({ token: h.credentials.token,
      accountScope: { serverId: 'test-home', accountId: 'test-account' },
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => h.now, runtimeRegistry: new ConnectedServiceRuntimeRegistry(),
      api: h.qualifiedApi, listGroups,
    });
    const target = { kind: 'group' as const, service: h.service, groupId: 'pool' };
    const originalGroup = await h.qualifiedApi.readGroup();
    const registry = h.registry;
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' });
    const application = { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
      endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' as const };
    // The shipped Pool requires a native model observation. Supply the capability
    // transport at the external boundary while keeping selection and projection real.
    const invokeNativeModels = vi.fn(async () => ({ ok: true, result: {
      agentId: 'codex', source: 'dynamic', supportsFreeform: false,
      availableModels: [{ id: 'pool-model', name: 'Pool model' }],
    } }));
    const services = createRuntimeProviderModelManagementServices({ machineId: 'worker', featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => { throw new Error('Pool source must not read a personal Provider catalog'); },
      acquireRuntimeLease: async () => ({ ...h.admittedRuntime.lease, registry }),
      resolveManagedPurposeBindingIntentSelection: h.purposeRuntime.owner.resolveBindingIntentSelection,
      invokeConnectedAccountNativeModels: invokeNativeModels,
      modelSettingsMutation: async () => { throw new Error('Source observation must not mutate settings'); },
    });
    const source = { v: 1 as const, kind: 'connected_pool' as const, target, poolIncarnation: originalGroup.incarnation };
    const readCatalog = async () => {
      const response = await services.projectModels({ machineId: 'worker', agentTargetKey, application,
        sourceCatalog: true, refreshPolicy: 'current_only', connectedAccountTarget: target });
      // Use Home's real producer for model/selection/currentness rows, including typed refusal.
      const projection = projectTeamCredentialProviderModels({ response, resourceId: 'resource', teamId: 'team',
        resourceRevision: 5, agentTargetKey, application, allowedModelIds: null, source, deliveryMode: 'brokered' });
      if (projection.status !== 'success' && projection.reason !== 'connected_service_credential_reconnect_required') {
        const reason = response.status === 'error' ? response.error.code : projection.reason;
        throw new Error(`Fixture catalog did not reach Pool health (${reason})`);
      }
      return [TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: poolLabel, resourceRevision: 5,
        readiness: projection.status === 'success' ? { kind: 'available' }
          : { kind: 'source_unavailable', reason: projection.reason },
        recoveryAction: projection.status === 'success' ? null : 'source_owner_action',
        mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
        sourcePresentation: { kind: 'connected_service', service: h.service },
        connectedServiceSelections: [{ source: 'team_resource', resourceId: 'resource', deliveryMode: 'brokered' }],
        providerModels: projection.models,
      })];
    };
    const before = (await readCatalog())[0]!;
    const model = before.providerModels[0];
    if (!model) throw new Error('Real source catalog must expose a model before health failure');
    const options = { directory: h.happyHomeDir,
      modelSelection: { v: 1 as const, ref: { agentTargetKey, providerConnectionId: null, modelId: model.selection.modelId }, updatedAt: 1 },
      teamCredentialBindings: [{ v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource', teamId: 'team',
        expectedResourceRevision: 5, deliveryMode: 'brokered' as const }],
    };
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey,
      contributions: registry.contributes, applications: [application], readCatalog })).resolves.toMatchObject({ teamModelRow: model });
    await expect(h.coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex', profileId: h.account.accountId, force: true,
    })).resolves.toBeNull();
    expect(providerFetch).toHaveBeenCalledOnce();
    if (!rotation) throw new Error('The real health producer did not dispatch rotation');
    await rotation;
    expect((await h.readCredential()).health).toMatchObject({ status: 'needs_reauth', reconnectRequired: true });
    expect(events).toBe(1);
    expect(listGroups).toHaveBeenCalledOnce();
    const after = (await readCatalog())[0]!;
    if (noneHealthy) {
      expect(h.qualifiedApi.setActiveAccount).not.toHaveBeenCalled();
      expect(after.readiness).toEqual({ kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' });
      await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey,
        contributions: registry.contributes, applications: [application], readCatalog }))
        .rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
    } else {
      expect(h.qualifiedApi.setActiveAccount).toHaveBeenCalledOnce();
      expect(await h.qualifiedApi.readGroup()).toMatchObject({ activeConnectedAccountId: 'backup', generation: 8 });
      expect(after.readiness).toEqual({ kind: 'available' });
      expect(invokeNativeModels).toHaveBeenLastCalledWith(expect.objectContaining({
        params: expect.objectContaining({ connectedServices: { v: 2, bindingsByServiceId: {
          [qualifiedConnectedAccountPreferenceServiceKey(h.service)]: { source: 'connected', profileId: 'backup' },
        } } }),
      }), expect.any(AbortSignal));
      const selection = await h.purposeRuntime.owner.resolveBindingIntentSelection({ purpose: {
        consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
        target, serviceRefs: [h.service], signal: new AbortController().signal });
      expect(selection.resolved).toMatchObject({ account: { accountId: 'backup' }, group: { generation: 8 } });
      // Keep the exact pre-rotation model/resource selection; generation is not its identity.
      await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey,
        contributions: registry.contributes, applications: [application], readCatalog }))
        .resolves.toMatchObject({ teamModelRow: { selection: model.selection } });
    }
    await h.coordinator.refreshConnectedServiceCredentialForQuota({ serviceId: 'openai-codex', profileId: h.account.accountId, force: true });
    expect(providerFetch).toHaveBeenCalledOnce();
    expect(events).toBe(1);
    expect(listGroups).toHaveBeenCalledOnce();
  } finally { await h.dispose(); }
});

describe('a Session needs a Pool whose active account is already signed out', () => {
  const setup = async (input: Readonly<{ autoSwitch?: boolean; backupNeedsReauth?: boolean } & Pick<Parameters<typeof createCredentialHealthPoolRotation>[0],
    'consumeCommittedGeneration'> & Partial<Pick<Parameters<typeof createCredentialHealthPoolRotation>[0], 'listGroups'>>> = {}) => {
    stubRejectedCodexRefresh();
    const h = await createBuiltInQualifiedNativeRefreshHarness({ groupBinding: true, backupNeedsReauth: input.backupNeedsReauth,
      groupPolicy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: input.autoSwitch ?? true }) });
    const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
    runtimeRegistry.registerTarget({ pid: 1, agentId: 'codex', sessionId: 'mid-turn', materializationKey: 'mid-turn',
      connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'work' } } },
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'group', serviceId: 'openai-codex',
        groupId: 'pool', activeProfileId: 'work', fallbackProfileId: 'backup', generation: 7, policy: null, credentialRevision: h.firstRevision }]) } });
    h.purposeRuntime.bindSignedOutPoolMove(createCredentialHealthPoolRotation({ token: h.credentials.token,
      accountScope: { serverId: 'test-home', accountId: 'test-account' },
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => h.now,
      consumeCommittedGeneration: input.consumeCommittedGeneration,
      runtimeRegistry, api: h.qualifiedApi, listGroups: input.listGroups ?? h.qualifiedApi.listGroups }));
    const need = () => h.purposeRuntime.owner.resolveBindingIntentSelection({
      purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
      target: { kind: 'group', service: h.service, groupId: 'pool' }, serviceRefs: [h.service], signal: new AbortController().signal });
    return { h, need };
  };

  it('goes on with the healthy account when a person made the signed-out one active', async () => {
    const { h, need } = await setup();
    try {
      h.storeHealth('work', 'needs_reauth');
      expect((await need()).resolved).toMatchObject({ account: { accountId: 'backup' }, group: { generation: 8 } });
      expect((await need()).resolved).toMatchObject({ account: { accountId: 'backup' }, group: { generation: 8 } });
      expect(h.qualifiedApi.setActiveAccount).toHaveBeenCalledOnce();
    } finally { await h.dispose(); }
  });

  it('keeps saying "sign in again" while no account is left, and goes on once the second one is signed in', async () => {
    const { h, need } = await setup({ backupNeedsReauth: true });
    try {
      h.storeHealth('work', 'needs_reauth');
      await expect(need()).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
      expect(h.qualifiedApi.setActiveAccount).not.toHaveBeenCalled();
      h.storeHealth('backup', 'connected');
      h.purposeRuntime.invalidate();
      expect((await need()).resolved).toMatchObject({ account: { accountId: 'backup' }, group: { generation: 8 } });
    } finally { await h.dispose(); }
  });

  it('stays on the signed-out account when the person turned automatic moves off', async () => {
    const { h, need } = await setup({ autoSwitch: false });
    try {
      h.storeHealth('work', 'needs_reauth');
      await expect(need()).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
      expect(h.qualifiedApi.setActiveAccount).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it('does not wait until a Session in the middle of its turn has taken the new account', async () => {
    const consume = vi.fn(() => new Promise<never>(() => {}));
    const { h, need } = await setup({ consumeCommittedGeneration: consume });
    try {
      h.storeHealth('work', 'needs_reauth');
      expect((await need()).resolved).toMatchObject({ account: { accountId: 'backup' }, group: { generation: 8 } });
      expect(consume).toHaveBeenCalledOnce();
    } finally { await h.dispose(); }
  });

  it('keeps saying "sign in again" when the move itself fails', async () => {
    const { h, need } = await setup({ listGroups: async () => { throw new Error('Home is away'); } });
    try {
      h.storeHealth('work', 'needs_reauth');
      await expect(need()).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
    } finally { await h.dispose(); }
  });

  it('moves nothing when a page only looks at the Pool', async () => {
    const { h } = await setup();
    try {
      h.storeHealth('work', 'needs_reauth');
      await h.purposeRuntime.observeTargetAvailability({ kind: 'group', service: h.service, groupId: 'pool' },
        new AbortController().signal).catch(() => undefined);
      expect(h.qualifiedApi.setActiveAccount).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });
});
