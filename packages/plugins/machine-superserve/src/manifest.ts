import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerPowerResultV1Schema, MachineProvisionerNativeExecResultV1Schema,
  MachineProvisionerPutFileResultV1Schema, type MachineProvisionerAuthorDefinitionV1, type MachineProvisionerOptionsResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import { ACCOUNT_ID, ACCOUNT_PURPOSE, API_ORIGIN, GUEST_ORIGIN, connectedAccountRuntime, connectedAccountPortableRuntime } from './account.js';
import { nativeFetch } from './machine/credentials.js';
import { createSuperserveNativeClient } from './machine/nativeClient.js';
import { NativeError } from './machine/transport.js';
import { createSuperservePreparationClient, SUPERSERVE_PREPARATION_HOME, SuperservePreparationInputSchema, SuperservePreparedArtifactSchema, SuperservePreparationOperationSchema, PREPARATION_SCHEMAS } from './machine/preparation.js';
import { BILLING, CONTRIBUTION, SuperserveLaunchSchema, SuperserveOptionsSchema, SuperserveResourceSchema, SuperserveOperationSchema, ROLE_SCHEMAS, RECONCILIATION } from './machine/schemas.js';

export { ROLE_SCHEMAS, prepareStoredSchemas } from './machine/schemas.js';
// People reach these through the machine form and page, not Search.
const defaults = { scopes: ['global'], placementBindings: [], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], hostAccess: ['native-api', ACCOUNT_PURPOSE],
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
} as const;
const confirmation = { title: { key: 'plugins.machineSuperserve.text.manageThisSuperserveSandboxQuestion', fallback: 'Manage this Superserve sandbox?' }, body: { key: 'plugins.machineSuperserve.text.superserveChargesForSandboxResourcesPausingRetains', fallback: 'Superserve charges for sandbox resources. Pausing retains memory and disk; deleting permanently removes both.' } };
const retention = { supportedIntents: ['suspend', 'resume', 'delete'] } as const;
const runtime = (context: PluginAccountActionContext | PluginInvocationContext) => createSuperserveNativeClient(nativeFetch(context), context.signal, context.invokedAtMs);
const preparationRuntime = (context: PluginAccountActionContext | PluginInvocationContext) => createSuperservePreparationClient(nativeFetch(context), context.signal);

export const MACHINE_PROVISIONER = {
  title: 'Superserve', icon: 'cloud', resourceKind: 'superserve-sandbox', schemaVersion: 1,
  enrollmentRole: 'sandbox', kindTitle: { key: 'bundledPlugins.shared.sandbox', fallback: 'Sandbox' }, description: { key: 'bundledPlugins.shared.retainedCloudSandboxes', fallback: 'Retained cloud sandboxes' },
  launchSchema: SuperserveLaunchSchema.jsonSchema, resourceSchema: SuperserveResourceSchema.jsonSchema,
  resourceIdPath: 'sandboxId', platforms: ['darwin', 'linux', 'win32'], prerequisites: [], browserReachable: false,
  billing: BILLING, retention,
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  reconciliation: { nativeOperationSchema: SuperserveOperationSchema.jsonSchema, action: 'reconcile' },
  preparation: { inputSchema: SuperservePreparationInputSchema.jsonSchema, artifactSchema: SuperservePreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: SuperservePreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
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
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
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
  },
  id: CONTRIBUTION.pluginId, version: '0.0.0', displayName: { key: 'plugin.machineSuperserve.name', fallback: 'Superserve Machines' } satisfies PluginLocalizedStringV2,
  description: { key: 'plugin.machineSuperserve.description', fallback: 'Create and manage Superserve sandboxes as ordinary Happier Machines.' },
  brand: { iconResourceId: 'brand-icon' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [
    { id: 'native-api', capability: 'network', reason: 'Manage the selected Superserve sandbox.',
      scope: { targets: [API_ORIGIN, GUEST_ORIGIN].map(origin => ({ kind: 'fixedOrigin' as const, origin })), methods: ['GET', 'POST', 'DELETE'] } },
    { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Superserve API key.',
      scope: { serviceRefs: [ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  connectedAccountDescriptors: { [ACCOUNT_ID]: {
    declaration: { title: 'Superserve', ui: { category: 'cloud-machines' }, authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{
        id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, kind: 'manual', apiKey: true, outcomeReconciliation: 'none', credentialOrigin: 'authentication',
        browserReachability: 'unreachable',
        setup: { url: 'https://console.superserve.ai/', createKeyTitle: { key: 'plugins.machineSuperserve.text.openSuperserveConsole', fallback: 'Open Superserve console' },
          checklist: [{ key: 'plugins.machineSuperserve.text.selectYourTeamInTheSuperserveConsole', fallback: 'Select your team in the [Superserve console], then open Settings → API keys.' }, { key: 'plugins.machineSuperserve.text.chooseCreateKeyThenCopyTheNew', fallback: 'Choose Create key, then copy the new key and paste it here.' }],
          shapeHint: { key: 'plugins.machineSuperserve.text.superserveApiKeysStartWithSsLive', fallback: 'Superserve API keys start with ss_live_ and belong to one team.' } },
        credentialFieldKeys: { token: 'token' }, directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, description: { key: 'plugins.machineSuperserve.text.anApiKeyFromTheSuperserveDashboard', fallback: 'An API key from the Superserve dashboard.' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      }] } }, runtime: connectedAccountRuntime, accountRuntime: connectedAccountPortableRuntime,
  } },
  machineProvisioners: { [CONTRIBUTION.localId]: MACHINE_PROVISIONER },
  actions: {
    check: { ...defaults, title: { key: 'plugins.machine.superserve.actions.check', fallback: 'Check Superserve access' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) { return runtime(context).check(); } },
    options: { ...defaults, title: { key: 'plugins.machine.superserve.actions.options', fallback: 'Choose Superserve template' }, dangerLevel: 'safe', inputSchema: SuperserveOptionsSchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [{ path: 'template', title: { key: 'plugins.machineSuperserve.text.template', fallback: 'Template' }, widget: 'text', required: true, defaultValue: 'superserve/base' }] },
      async run(input): Promise<MachineProvisionerOptionsResultV1> {
        const template = input.template ?? 'superserve/base';
        return { base: { launch: { template }, guestPlatform: 'linux' as const, retention },
          dimensions: { size: [], image: [{ id: template, title: template, guestPlatform: 'linux' as const, assignments: [{ path: 'template', value: template }], nativeFacts: {
            preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: SUPERSERVE_PREPARATION_HOME },
            image: { id: template, title: template } } }], location: [], network: [], duration: [] } };
      } },
    acquire: { ...defaults, title: { key: 'plugins.machine.superserve.actions.acquire', fallback: 'Create Superserve sandbox' }, confirmation, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.acquireInput, resultSchema: RECONCILIATION.result,
      async run(input, context) { return input.managedId ? runtime(context).acquire(input.launch, input.managedId) : { kind: 'rejected' as const, code: 'invalid_request' as const }; } },
    reconcile: { ...defaults, title: { key: 'plugins.machine.superserve.actions.reconcile', fallback: 'Recover Superserve sandbox' }, dangerLevel: 'safe', inputSchema: RECONCILIATION.input, resultSchema: RECONCILIATION.result,
      async run(input, context) { return runtime(context).recover('nativeOperation' in input ? input.nativeOperation : { kind: 'acquire', name: 'happier-' + input.correlation.managedId, managedId: input.correlation.managedId }); } },
    bootstrap: { ...defaults, title: { key: 'plugins.machine.superserve.actions.bootstrap', fallback: 'Prepare Superserve guest' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return runtime(context).bootstrap(input.resource); } },
    inspect: { ...defaults, title: { key: 'plugins.machine.superserve.actions.inspect', fallback: 'Inspect Superserve sandbox' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { return runtime(context).inspect(input.resource); } },
    power: { ...defaults, title: { key: 'plugins.machine.superserve.actions.power', fallback: 'Change Superserve power' }, confirmation, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { return runtime(context).power(input.resource, input.intent); } },
    destroy: { ...defaults, title: { key: 'plugins.machine.superserve.actions.destroy', fallback: 'Delete Superserve sandbox' }, confirmation, dangerLevel: 'destructive', changesAccount: true, inputSchema: RECONCILIATION.destroyInput, resultSchema: RECONCILIATION.destroyResult,
      async run(input, context) { return runtime(context).destroy(input); } },
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.superserve.actions.prepare-build', fallback: 'Build Superserve prepared snapshot' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineSuperserve.text.prepareThisSuperserveSandboxQuestion', fallback: 'Prepare this Superserve sandbox?' }, body: { key: 'plugins.machineSuperserve.text.providerComputeAndRetainedSandboxSnapshotStorage', fallback: 'Provider compute and retained sandbox/snapshot storage charges apply. See https://www.superserve.ai/pricing/ for current pricing.' } },
      inputSchema: PREPARATION_SCHEMAS.buildInput, resultSchema: PREPARATION_SCHEMAS.buildResult,
      async run(input, context) { return preparationRuntime(context).build(input, () => context.services.machineProvisioners.waitForNativeObservation()); } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.superserve.actions.prepare-inspect', fallback: 'Inspect Superserve prepared snapshot' }, dangerLevel: 'safe',
      inputSchema: PREPARATION_SCHEMAS.inspectInput, resultSchema: PREPARATION_SCHEMAS.inspectResult,
      async run(input, context) { return preparationRuntime(context).inspect('nativeOperation' in input
        ? { nativeOperation: input.nativeOperation.value } : input); } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.superserve.actions.prepare-destroy', fallback: 'Delete Superserve prepared snapshot' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineSuperserve.text.deleteThisSuperserveSnapshotQuestion', fallback: 'Delete this Superserve snapshot?' }, body: { key: 'plugins.machineSuperserve.text.thisPermanentlyRemovesTheOwnedPreparedSnapshot', fallback: 'This permanently removes the owned prepared snapshot and its temporary build sandbox.' } },
      inputSchema: PREPARATION_SCHEMAS.destroyInput, resultSchema: PREPARATION_SCHEMAS.destroyResult,
      async run(input, context) { return preparationRuntime(context).destroy({
        ...(input.artifact === undefined ? {} : { artifact: input.artifact.value }),
        ...(input.nativeOperation === undefined ? {} : { nativeOperation: input.nativeOperation.value }),
      }); } },
    exec: { ...defaults, title: { key: 'plugins.machine.superserve.actions.exec', fallback: 'Run in Superserve guest' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) {
        try { return await runtime(context).exec(input); }
        catch (error) {
          if (error instanceof NativeError) throw new PluginError({ code: error.code,
            ...(error.nativeCause ? { details: { nativeCause: error.nativeCause } } : {}) });
          throw error;
        }
      } },
    'put-file': { ...defaults, title: { key: 'plugins.machine.superserve.actions.put-file', fallback: 'Write Superserve guest file' }, confirmation, dangerLevel: 'writesRemote', inputSchema: ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) { return runtime(context).putFile(input); } },
  },
});
export const PLUGIN_MANIFEST = PLUGIN.manifest;
export const activateAccount = (api: Parameters<typeof PLUGIN.activateAccount>[0]) =>
  PLUGIN.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
