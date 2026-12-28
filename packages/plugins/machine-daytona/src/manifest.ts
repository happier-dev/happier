import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  MACHINE_PROVISIONER_WITHDRAWN_SNAPSHOT_V1,
  MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerPowerResultV1Schema, MachineProvisionerRenewResultV1Schema, MachineProvisionerNativeExecResultV1Schema,
  MachineProvisionerPutFileResultV1Schema, type MachineProvisionerAuthorDefinitionV1, type MachineProvisionerOptionsResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import { ACCOUNT_ID, ACCOUNT_PURPOSE, ORIGINS, connectedAccountRuntime, connectedAccountPortableRuntime, nativeFetch } from './account.js';
import { createDaytonaNativeClient } from './machine/nativeClient.js';
import { createDaytonaPreparationClient, DAYTONA_PREPARATION_HOME, DaytonaPreparationInputSchema, DaytonaPreparedArtifactSchema, DaytonaPreparationOperationSchema, PREPARATION_SCHEMAS } from './machine/preparation.js';
import { BILLING, CONTRIBUTION, DaytonaLaunchSchema, DaytonaOptionsSchema, DaytonaResourceSchema, DaytonaOperationSchema, ROLE_SCHEMAS, RECONCILIATION } from './machine/schemas.js';

export { ROLE_SCHEMAS, prepareStoredSchemas } from './machine/schemas.js';
// People reach these through the machine form and page, not Search.
const defaults = { scopes: ['global'], placementBindings: [], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], hostAccess: ['native-api', ACCOUNT_PURPOSE],
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
} as const;
const DEFAULT_SNAPSHOT = 'daytona-small';
const confirmation = { title: { key: 'plugins.machineDaytona.text.manageThisDaytonaSandboxQuestion', fallback: 'Manage this Daytona sandbox?' }, body: { key: 'plugins.machineDaytona.text.daytonaChargesForSandboxResourcesStoppingRetains', fallback: 'Daytona charges for sandbox resources. Stopping retains its filesystem; deleting permanently removes it.' } };
const retention = { supportedIntents: ['start', 'stop', 'resume', 'delete'] } as const;
const runtime = (context: PluginAccountActionContext | PluginInvocationContext) => createDaytonaNativeClient(nativeFetch(context), context.signal, context.invokedAtMs);
const preparationRuntime = (context: PluginAccountActionContext | PluginInvocationContext) => createDaytonaPreparationClient(nativeFetch(context), context.signal);

export const MACHINE_PROVISIONER = {
  title: 'Daytona', icon: 'cloud', resourceKind: 'daytona-sandbox', schemaVersion: 1,
  enrollmentRole: 'sandbox', kindTitle: { key: 'bundledPlugins.shared.sandbox', fallback: 'Sandbox' }, description: { key: 'plugins.machineDaytona.text.sandboxesThatPersistBetweenSessions', fallback: 'Sandboxes that persist between sessions' },
  launchSchema: DaytonaLaunchSchema.jsonSchema, resourceSchema: DaytonaResourceSchema.jsonSchema,
  resourceIdPath: 'sandboxId', resourceIdentityPath: 'sandboxId', platforms: ['darwin', 'linux', 'win32'], prerequisites: [], browserReachable: true,
  billing: BILLING, retention,
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', renew: 'renew', destroy: 'destroy' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  reconciliation: { nativeOperationSchema: DaytonaOperationSchema.jsonSchema, action: 'reconcile', cleanup: 'observe-cleanup' },
  preparation: { inputSchema: DaytonaPreparationInputSchema.jsonSchema, artifactSchema: DaytonaPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: DaytonaPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const PLUGIN = definePlugin({
  ui: { translations: [
    { locale: 'en', resourceId: 'i18n-en' },
    { locale: 'de', resourceId: 'i18n-de' },
    { locale: 'es', resourceId: 'i18n-es' },
    { locale: 'fr', resourceId: 'i18n-fr' },
    { locale: 'it', resourceId: 'i18n-it' },
    { locale: 'pt', resourceId: 'i18n-pt' },
    { locale: 'ca', resourceId: 'i18n-ca' },
    { locale: 'ru', resourceId: 'i18n-ru' },
    { locale: 'pl', resourceId: 'i18n-pl' },
    { locale: 'ja', resourceId: 'i18n-ja' },
    { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
    { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
  ] },
  id: CONTRIBUTION.pluginId, version: '0.0.0', displayName: { key: 'plugin.machineDaytona.name', fallback: 'Daytona Machines' } satisfies PluginLocalizedStringV2,
  description: { key: 'plugin.machineDaytona.description', fallback: 'Create and manage Daytona sandboxes as ordinary Happier Machines.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'i18n-en': { kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
    'i18n-de': { kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' },
    'i18n-es': { kind: 'asset', path: 'assets/i18n/es.json', contentType: 'application/json' },
    'i18n-fr': { kind: 'asset', path: 'assets/i18n/fr.json', contentType: 'application/json' },
    'i18n-it': { kind: 'asset', path: 'assets/i18n/it.json', contentType: 'application/json' },
    'i18n-pt': { kind: 'asset', path: 'assets/i18n/pt.json', contentType: 'application/json' },
    'i18n-ca': { kind: 'asset', path: 'assets/i18n/ca.json', contentType: 'application/json' },
    'i18n-ru': { kind: 'asset', path: 'assets/i18n/ru.json', contentType: 'application/json' },
    'i18n-pl': { kind: 'asset', path: 'assets/i18n/pl.json', contentType: 'application/json' },
    'i18n-ja': { kind: 'asset', path: 'assets/i18n/ja.json', contentType: 'application/json' },
    'i18n-zh-hans': { kind: 'asset', path: 'assets/i18n/zh-Hans.json', contentType: 'application/json' },
    'i18n-zh-hant': { kind: 'asset', path: 'assets/i18n/zh-Hant.json', contentType: 'application/json' },
   'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' } },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [
    { id: 'native-api', capability: 'network', reason: 'Manage the selected Daytona sandbox.',
      scope: { targets: ORIGINS.map(origin => ({ kind: 'fixedOrigin' as const, origin })), methods: ['GET', 'POST', 'DELETE'] } },
    { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Daytona API key.',
      scope: { serviceRefs: [ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  connectedAccountDescriptors: { [ACCOUNT_ID]: {
    declaration: { title: { key: 'plugins.machineDaytona.text.daytonaAccount', fallback: 'Daytona account' }, ui: { category: 'cloud-machines', shortName: 'Daytona' }, authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{
        id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, kind: 'manual', apiKey: true, outcomeReconciliation: 'none', credentialOrigin: 'authentication',
        setup: { url: 'https://app.daytona.io/dashboard/keys', createKeyTitle: { key: 'plugins.machineDaytona.text.openDaytonaApiKeys', fallback: 'Open Daytona API keys' },
          checklist: [{ key: 'plugins.machineDaytona.text.selectYourOrganizationInTheDaytonaDashboard', fallback: 'Select your organization in the [Daytona dashboard] and choose Create Key.' }, { key: 'plugins.machineDaytona.text.nameTheKeyAndEnableSandboxWrite', fallback: 'Name the key and enable sandbox write and delete permissions, then create it.' }, { key: 'plugins.machineDaytona.text.copyTheNewApiKeyAndPaste', fallback: 'Copy the new API key and paste it here.' }] },
        credentialFieldKeys: { token: 'token' }, directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, description: { key: 'plugins.machineDaytona.text.aDaytonaOrganizationKeyWithSandboxWrite', fallback: 'A Daytona organization key with sandbox write and delete permissions.' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      }] } }, runtime: connectedAccountRuntime, accountRuntime: connectedAccountPortableRuntime,
  } },
  machineProvisioners: { [CONTRIBUTION.localId]: MACHINE_PROVISIONER },
  actions: {
    check: { ...defaults, title: { key: 'plugins.machine.daytona.actions.check', fallback: 'Check Daytona access' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) { return runtime(context).check(); } },
    options: { ...defaults, title: { key: 'plugins.machine.daytona.actions.options', fallback: 'Choose Daytona snapshot' }, dangerLevel: 'safe', inputSchema: DaytonaOptionsSchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [{ path: 'snapshot', title: { key: 'bundledPlugins.shared.snapshot', fallback: 'Snapshot' }, widget: 'text', required: true, defaultValue: DEFAULT_SNAPSHOT }] },
      async run(input, context): Promise<MachineProvisionerOptionsResultV1> {
        const snapshot = input.snapshot ?? DEFAULT_SNAPSHOT;
        // Daytona's own default needs no lookup; a snapshot the person chose is asked of Daytona once and refused on its field.
        const missing = snapshot !== DEFAULT_SNAPSHOT && await runtime(context).snapshotMissing(snapshot);
        // The clean-build branch requests Linux/AMD64; this is no assertion that
        // the selected base is ready/supported. Build alone classifies that base.
        return { base: { launch: { snapshot }, guestPlatform: 'linux' as const, retention,
          ...(missing ? { available: false, unavailableReason: { code: MACHINE_PROVISIONER_WITHDRAWN_SNAPSHOT_V1, fieldPath: 'snapshot',
            status: `Daytona has no snapshot named “${snapshot}”.` } } : {}) },
          dimensions: { size: [], image: [{ id: snapshot, title: snapshot, guestPlatform: 'linux' as const, assignments: [{ path: 'snapshot', value: snapshot }], nativeFacts: {
            preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: DAYTONA_PREPARATION_HOME },
            image: { id: snapshot, title: snapshot },
          } }], location: [], network: [], duration: [] } };
      } },
    acquire: { ...defaults, title: { key: 'plugins.machine.daytona.actions.acquire', fallback: 'Create Daytona sandbox' }, confirmation, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.acquireInput, resultSchema: RECONCILIATION.result,
      async run(input, context) { return input.managedId ? runtime(context).acquire(input.launch, input.managedId, input.finiteRun === true) : { kind: 'rejected' as const, code: 'invalid_request' as const }; } },
    reconcile: { ...defaults, title: { key: 'plugins.machine.daytona.actions.reconcile', fallback: 'Recover Daytona sandbox' }, dangerLevel: 'safe', inputSchema: RECONCILIATION.input, resultSchema: RECONCILIATION.result,
      async run(input, context) { return runtime(context).recover('nativeOperation' in input ? input.nativeOperation : { kind: 'acquire', name: 'happier-' + input.correlation.managedId, managedId: input.correlation.managedId }); } },
    bootstrap: { ...defaults, title: { key: 'plugins.machine.daytona.actions.bootstrap', fallback: 'Prepare Daytona guest' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return runtime(context).bootstrap(input.resource); } },
    inspect: { ...defaults, title: { key: 'plugins.machine.daytona.actions.inspect', fallback: 'Inspect Daytona sandbox' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { return runtime(context).inspect(input.resource); } },
    power: { ...defaults, title: { key: 'plugins.machine.daytona.actions.power', fallback: 'Change Daytona power' }, confirmation, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { return runtime(context).power(input.resource, input.intent); } },
    renew: { ...defaults, title: { key: 'plugins.machine.daytona.actions.renew', fallback: 'Keep an active Daytona sandbox available' }, confirmation: {
      title: { key: 'plugins.machineDaytona.text.keepThisDaytonaSandboxAvailableQuestion', fallback: 'Keep this Daytona sandbox available?' }, body: { key: 'plugins.machineDaytona.text.renewsTheProviderAutoStopTimerWhile', fallback: 'Renews the provider auto-stop timer while this Happier Run is active. Daytona runtime charges continue.' }
    }, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.renewInput, resultSchema: MachineProvisionerRenewResultV1Schema,
      async run(input, context) { return runtime(context).renew(input.resource); } },
    destroy: { ...defaults, title: { key: 'plugins.machine.daytona.actions.destroy', fallback: 'Delete Daytona sandbox' }, confirmation, dangerLevel: 'destructive', changesAccount: true, inputSchema: RECONCILIATION.destroyInput, resultSchema: RECONCILIATION.destroyResult,
      async run(input, context) { return runtime(context).destroy(input); } },
    'observe-cleanup': { ...defaults, title: { key: 'plugins.machine.daytona.actions.observe-cleanup', fallback: 'Observe Daytona deletion' }, dangerLevel: 'safe', inputSchema: RECONCILIATION.cleanupInput, resultSchema: RECONCILIATION.cleanupResult,
      async run(input, context) { return runtime(context).cleanup(input.nativeOperation); } },
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.daytona.actions.prepare-build', fallback: 'Build Daytona prepared snapshot' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineDaytona.text.buildThisDaytonaSnapshotQuestion', fallback: 'Build this Daytona snapshot?' }, body: { key: 'plugins.machineDaytona.text.providerChargesApplyForBuildStorageAnd', fallback: 'Provider charges apply for build, storage, and runtime. See https://www.daytona.io/pricing for current pricing.' } },
      inputSchema: PREPARATION_SCHEMAS.buildInput, resultSchema: PREPARATION_SCHEMAS.buildResult,
      async run(input, context) { return preparationRuntime(context).build(input); } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.daytona.actions.prepare-inspect', fallback: 'Inspect Daytona prepared snapshot' }, dangerLevel: 'safe',
      inputSchema: PREPARATION_SCHEMAS.inspectInput, resultSchema: PREPARATION_SCHEMAS.inspectResult,
      async run(input, context) { return preparationRuntime(context).inspect('nativeOperation' in input
        ? { nativeOperation: input.nativeOperation.value } : input); } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.daytona.actions.prepare-destroy', fallback: 'Delete Daytona prepared snapshot' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineDaytona.text.deleteThisDaytonaSnapshotQuestion', fallback: 'Delete this Daytona snapshot?' }, body: { key: 'plugins.machineDaytona.text.deletingTheSnapshotPermanentlyRemovesThisPrepared', fallback: 'Deleting the snapshot permanently removes this prepared image.' } },
      inputSchema: PREPARATION_SCHEMAS.destroyInput, resultSchema: PREPARATION_SCHEMAS.destroyResult,
      async run(input, context) { return preparationRuntime(context).destroy({
        ...(input.artifact === undefined ? {} : { artifact: input.artifact.value }),
        ...(input.nativeOperation === undefined ? {} : { nativeOperation: input.nativeOperation.value }),
      }); } },
    exec: { ...defaults, title: { key: 'plugins.machine.daytona.actions.exec', fallback: 'Run in Daytona guest' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) { return runtime(context).exec(input); } },
    'put-file': { ...defaults, title: { key: 'plugins.machine.daytona.actions.put-file', fallback: 'Write Daytona guest file' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) { return runtime(context).putFile(input); } },
  },
});
export const PLUGIN_MANIFEST = PLUGIN.manifest;
export const activateAccount = (api: Parameters<typeof PLUGIN.activateAccount>[0]) =>
  PLUGIN.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
