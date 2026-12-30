import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createMuseCatalog } from '../../../../../packages/plugins/muse/src/agent/catalog';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { projectConnectedAccountCatalog, readConnectedAccountModelCatalog } from './connectedAccountCatalog';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createConnectedAccountModelObserver, type InvokeConnectedAccountNativeModels } from './connectedAccountModelObservation';
import { createRuntimeProviderModelManagementServices } from './runtimeServices';

it('observes native Muse models through its published managed account declaration', async () => {
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true,
    // The authored fixture needs an installed source generation to activate bundled contributions.
    plugins: [{ manifest: { schemaVersion: 2, id: 'acme.muse-catalog-test', version: '1.0.0', displayName: 'Catalog fixture',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
      contributes: {} }, files: { 'daemon.mjs': 'export function activate() {}' } }],
    resolveContributes: happyHomeDir => resolveMergedContributionRegistry({ happyHomeDir }),
  });
  try {
    const registry = fixture.registry.contributes;
    const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
    const account = { service, accountId: 'selected' };
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected credential effect during catalog reading'); };
    // Account metadata storage and native model invocation are IO boundaries.
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget: async target => target.kind === 'account' ? { account: target.account, displayName: 'Selected' } : null,
    });
    let availableModels = (await createMuseCatalog({ request: async () => {
      const recording = JSON.parse(await readFile(new URL('../../../../../packages/plugins/muse/src/agent/testkit/fixtures/login-smoke.json', import.meta.url), 'utf8'));
      return recording.rows.find((row: { message?: { result?: { models?: unknown } } }) => row.message?.result?.models)?.message.result;
    } }).refresh()).models;
    let source = 'static';
    let reads = 0;
    const invokeNativeModels: InvokeConnectedAccountNativeModels = async request => {
      reads++;
      expect(request.id).toBe('cli.muse');
      expect(request.params).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.muse/muse-account': { source: 'connected', profileId: account.accountId },
      } } });
      return { ok: true, result: { agentId: 'muse', source, supportsFreeform: false, availableModels } };
    };
    const observeModels = createConnectedAccountModelObserver({ registry, invoke: invokeNativeModels });
    const agentTargetKey = 'agent:happier.agent.pi/pi';
    const read = () => readConnectedAccountModelCatalog({ registry, observeModels,
      resolveSelection: purposes.resolveBindingIntentSelection,
      request: { machineId: 'machine', agentTargetKey, connectedAccountTarget: { kind: 'account', account } },
    });
    const absent = await read();
    expect.soft(absent.groups.length).toBe(0);
    expect.soft(absent.error?.code).toBe('provider_catalog_unavailable');
    expect(reads).toBe(1);
    source = 'dynamic';
    const result = await read();
    expect(result.groups).toHaveLength(3);
    expect(result.groups.every(group => group.rows.some(row => row.descriptor.id === 'muse-spark-1.2'))).toBe(true);
    expect(result.groups.every(group => group.rows.every(row => !row.descriptor.id.endsWith('-contributor')))).toBe(true);
    expect(reads).toBe(2);
    const selection = { agentTargetKey: 'agent:happier.agent.pi/pi', providerConnectionId: result.groups[0]!.connectionId,
      modelId: 'muse-spark-1.2-contributor' };
    const project = (modelId: string) => projectConnectedAccountCatalog({ registry, observeModels,
      resolveSelection: purposes.resolveBindingIntentSelection,
      request: { machineId: 'machine', agentTargetKey: selection.agentTargetKey, sourceCatalog: true,
        currentSelection: { ...selection, modelId }, connectedAccountTarget: { kind: 'account', account } } });
    const refused = await project(selection.modelId);
    expect.soft(refused.error?.code).toBe('provider_model_not_found');
    const plain = await project('muse-spark-1.2');
    expect(plain.error).toBeUndefined();
    expect(plain.groups.some(group => group.rows.some(row => row.ref.modelId === 'muse-spark-1.2'))).toBe(true);
    const launchCatalog = await readConnectedAccountModelCatalog({ registry,
      resolveSelection: purposes.resolveBindingIntentSelection,
      request: { machineId: 'machine', agentTargetKey, connectedAccountTarget: { kind: 'account', account } },
      readModelProjection: async request => {
        const { application, currentSelection, ...projectionRequest } = request;
        if ((application && !('implementationIdentity' in application)) || currentSelection) {
          throw new Error('Expected an unselected Connected Account projection');
        }
        const projection = await projectConnectedAccountCatalog({ registry, observeModels,
          resolveSelection: purposes.resolveBindingIntentSelection, request: { ...projectionRequest, application } });
        return DaemonProviderModelProjectionResponseV1Schema.parse(projection.error ? { status: 'error', error: projection.error }
          : { status: 'success', agentTargetKey: request.agentTargetKey, groups: projection.groups });
      },
    });
    expect.soft(launchCatalog.groups.map(group => group.rows.map(row => row.descriptor.id)))
      .toEqual(result.groups.map(group => group.rows.map(row => row.descriptor.id)));

    // An Account-scoped picker discovers its sole eligible native profile even
    // without an explicit binding. A different requester must see no such model.
    const runtime = createRuntimeProviderModelManagementServices({
      machineId: 'machine', happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => {
        const lease = fixture.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected the installed Pi adapter');
        return lease;
      },
      getAccountSettingsSnapshot: () => { throw new Error('Unexpected custodian settings read'); },
      listProviderConnectedAccountProfiles: unexpected,
      modelSettingsMutation: unexpected,
    });
    const snapshot = (requester: string) => ({
      source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(requester),
    });
    const pickerRequest = {
      machineId: 'machine', agentTargetKey, mode: 'picker' as const, connectedServices: { v: 2 as const, bindingsByServiceId: {} },
    };
    const requesterContext = {
      getAccountSettingsSnapshot: () => snapshot('requester-a'),
      resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
      resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
      invokeConnectedAccountNativeModels: invokeNativeModels,
      signal: new AbortController().signal,
      isCurrent: () => true,
      listProviderConnectedAccountProfiles: async (_signal?: AbortSignal, demandedService?: typeof service) =>
        demandedService?.pluginId === service.pluginId && demandedService.localId === service.localId
          ? [QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected', kind: 'oauth',
            authenticationModeId: 'native-import', configurationReady: false, configurationRevision: null,
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' })]
          : [],
    };
    const picker = await runtime.projectModelsForAccount(pickerRequest, requesterContext);
    expect(picker).toMatchObject({ status: 'success', groups: expect.arrayContaining([expect.objectContaining({
      rows: expect.arrayContaining([expect.objectContaining({ ref: expect.objectContaining({
        source: 'connected_account', modelId: 'muse-spark-1.2',
      }) })]),
    })]) });
    if (picker.status === 'success') {
      expect(picker.groups.flatMap(group => group.rows).some(row => row.ref.modelId.endsWith('-contributor'))).toBe(false);
    }
    await expect(runtime.projectModelsForAccount(pickerRequest, {
      ...requesterContext, getAccountSettingsSnapshot: () => snapshot('requester-b'),
      listProviderConnectedAccountProfiles: async () => [],
      invokeConnectedAccountNativeModels: unexpected,
    })).resolves.toMatchObject({ status: 'success', groups: [] });
    availableModels = (await createMuseCatalog({ request: async () => {
      const recording = JSON.parse(await readFile(new URL('../../../../../packages/plugins/muse/src/agent/testkit/fixtures/key-only.json', import.meta.url), 'utf8'));
      return recording.rows.find((row: { message?: { result?: { models?: unknown } } }) => row.message?.result?.models)?.message.result;
    } }).refresh()).models;
    const key = await read();
    expect(key.error).toBeUndefined();
    expect(key.groups).toHaveLength(3);
    expect(key.groups.every(group => group.rows.some(row => row.descriptor.id === 'muse-spark-1.2-contributor'))).toBe(true);
  } finally { await fixture.dispose(); }
});
