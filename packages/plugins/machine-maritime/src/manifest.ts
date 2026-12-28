import { projectMaritimeNativeFailure } from './machine/nativeFailure.js';
import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {   MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerPowerResultV1Schema, MachineProvisionerNativeExecResultV1Schema, MachineProvisionerPutFileResultV1Schema,
  observeMachineProvisionerNativeRead, type MachineProvisionerAuthorDefinitionV1, type MachineProvisionerOptionsResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import { ACCOUNT_ID, ACCOUNT_PURPOSE, connectedAccountRuntime, connectedAccountPortableRuntime } from './account.js';
import { MARITIME_API_ORIGIN, MARITIME_SANDBOX_HOST_SUFFIX, nativeFetch } from './machine/credentials.js';
import { createMaritimeNativeClient } from './machine/nativeClient.js';
import { BILLING, BILLING_BY_KIND, RETENTION, BOX_RETENTION, CONTRIBUTION, ROLE_SCHEMAS, RECONCILIATION, MaritimeLaunchSchema, MaritimeOptionsSchema, MaritimeResourceSchema, MaritimeOperationSchema } from './machine/schemas.js';
import { SANDBOX_CONTRIBUTION, SANDBOX_HOME, SANDBOX_BILLING, SANDBOX_RETENTION, SandboxLaunchSchema, SandboxOptionsSchema, SandboxResourceSchema, SandboxOperationSchema, SANDBOX_ROLES, SANDBOX_RECONCILIATION } from './sandbox/schemas.js';
import { createMaritimeSandboxClient } from './sandbox/native.js';
import { createMaritimePreparationClient, SandboxPreparationInputSchema, SandboxPreparedArtifactSchema, SandboxPreparationOperationSchema, SANDBOX_PREPARATION } from './sandbox/preparation.js';

export { ROLE_SCHEMAS, prepareStoredSchemas } from './machine/schemas.js';
// People reach these through the machine form and page, not Search.
const defaults = { scopes: ['global'], placementBindings: [], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], hostAccess: ['native-api', ACCOUNT_PURPOSE],
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
} as const;
const confirmation = { title: { key: 'plugins.machineMaritime.text.manageThisMaritimeMachineQuestion', fallback: 'Manage this Maritime machine?' }, body: { key: 'plugins.machineMaritime.text.maritimeMaySleepIdleMachinesAndBills', fallback: 'Maritime may sleep idle machines and bills retained storage. Delete permanently removes the machine and its disk.' } };
const runtime = (context: PluginAccountActionContext | PluginInvocationContext) => createMaritimeNativeClient(nativeFetch(context), context.signal, context.invokedAtMs);
const sandboxRuntime = (context: PluginAccountActionContext | PluginInvocationContext) => createMaritimeSandboxClient(nativeFetch(context), context.signal, context.invokedAtMs);
const preparationRuntime = (context: PluginAccountActionContext | PluginInvocationContext) => createMaritimePreparationClient(nativeFetch(context), context.signal);
const errorCode = (error: unknown) => error instanceof Error && error.message === 'credential_unavailable' ? 'credential_unavailable' : 'maritime_unavailable';

export const MACHINE_PROVISIONER = {
  title: 'Maritime', icon: 'cloud', resourceKind: 'maritime-machine', schemaVersion: 1, enrollmentRole: 'server',
  kindTitle: { key: 'bundledPlugins.shared.machine', fallback: 'Machine' }, description: { key: 'plugin.machineMaritime.description', fallback: 'Persistent Linux machines' },
  launchSchema: MaritimeLaunchSchema.jsonSchema, resourceSchema: MaritimeResourceSchema.jsonSchema,
  resourceIdPath: 'machineId', platforms: ['darwin', 'linux', 'win32'], prerequisites: [], browserReachable: false,
  billing: BILLING, retention: BOX_RETENTION,
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  reconciliation: { nativeOperationSchema: MaritimeOperationSchema.jsonSchema, action: 'reconcile' },
} satisfies MachineProvisionerAuthorDefinitionV1;

// The native Sandboxes API consumes saved snapshots. Agent boxes/computers use
// different vendor APIs and remain server-enrolled through their existing owner.
export const SANDBOX_PROVISIONER = {
  title: { key: 'plugins.machineMaritime.text.maritimeSandbox', fallback: 'Maritime Sandbox' }, icon: 'cloud', resourceKind: 'maritime-sandbox', schemaVersion: 1, enrollmentRole: 'sandbox',
  kindTitle: { key: 'bundledPlugins.shared.sandbox', fallback: 'Sandbox' }, description: { key: 'plugins.machineMaritime.text.sandboxesWithOptionalSnapshots', fallback: 'Sandboxes with optional snapshots' },
  launchSchema: SandboxLaunchSchema.jsonSchema, resourceSchema: SandboxResourceSchema.jsonSchema,
  resourceIdPath: 'sandboxId', platforms: ['darwin', 'linux', 'win32'], prerequisites: [], browserReachable: false,
  billing: SANDBOX_BILLING, retention: SANDBOX_RETENTION,
  actions: { check: 'check', options: 'sandbox-options', acquire: 'sandbox-acquire', bootstrap: 'sandbox-bootstrap', inspect: 'sandbox-inspect', power: 'sandbox-power', destroy: 'sandbox-destroy' },
  bootstrapTransport: { kind: 'native', exec: 'sandbox-exec', putFile: 'sandbox-put-file' },
  reconciliation: { nativeOperationSchema: SandboxOperationSchema.jsonSchema, action: 'sandbox-reconcile' },
  preparation: { inputSchema: SandboxPreparationInputSchema.jsonSchema, artifactSchema: SandboxPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: SandboxPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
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
  id: CONTRIBUTION.pluginId, version: '0.0.0', displayName: { key: 'plugin.machineMaritime.name', fallback: 'Maritime Machines' } satisfies PluginLocalizedStringV2, description: MACHINE_PROVISIONER.description,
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
    { id: 'native-api', capability: 'network', reason: 'Manage Maritime machines and install the portable guest runtime.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: MARITIME_API_ORIGIN }, { kind: 'httpsHostSuffix', hostSuffix: MARITIME_SANDBOX_HOST_SUFFIX }], methods: ['GET', 'POST', 'PUT', 'DELETE'] } },
    { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Maritime API key.',
      scope: { serviceRefs: [ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  connectedAccountDescriptors: { [ACCOUNT_ID]: {
    declaration: { title: 'Maritime', ui: { category: 'cloud-machines' }, authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{
        id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, kind: 'manual', apiKey: true, outcomeReconciliation: 'none', credentialOrigin: 'authentication',
        browserReachability: 'unreachable',
        setup: { url: 'https://maritime.sh/docs/sdk/authentication', createKeyTitle: { key: 'plugins.machineMaritime.text.maritimeApiKeySetup', fallback: 'Maritime API key setup' },
          checklist: [{ key: 'plugins.machineMaritime.text.useOneApiKeyWithManageScope', fallback: 'Use one API key with manage scope: deleting agent boxes requires manage, beyond deploy and computers.' }, { key: 'plugins.machineMaritime.text.selectAnExistingSavedSecretForThe', fallback: 'Select an existing Saved Secret for the API key, or enter a new key.' }],
          shapeHint: { key: 'plugins.machineMaritime.text.maritimeApiKeysStartWithMk', fallback: 'Maritime API keys start with mk_.' } },
        credentialFieldKeys: { token: 'token' }, directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      }],
    } }, runtime: connectedAccountRuntime, accountRuntime: connectedAccountPortableRuntime,
  } },
  machineProvisioners: { [CONTRIBUTION.localId]: MACHINE_PROVISIONER, [SANDBOX_CONTRIBUTION.localId]: SANDBOX_PROVISIONER },
  actions: {
    'sandbox-options': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-options', fallback: 'Maritime sandbox options' }, dangerLevel: 'safe', inputSchema: SandboxOptionsSchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [{ path: 'from', title: { key: 'plugins.machineMaritime.text.baseImageOrSavedSnapshot', fallback: 'Base image or saved snapshot' }, widget: 'text', defaultValue: 'base' }] },
      async run(input): Promise<MachineProvisionerOptionsResultV1> {
        const launch = { from: input.from ?? 'base', vcpu: 1, memoryMib: 1024, diskGib: 5 };
        return { base: { launch, guestPlatform: 'linux', retention: SANDBOX_RETENTION, nativeFacts: {
          preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: SANDBOX_HOME },
        } }, dimensions: { size: [], image: [], location: [], network: [], duration: [] } };
      } },
    'sandbox-acquire': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-acquire', fallback: 'Create Maritime sandbox' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: SANDBOX_ROLES.acquireInput, resultSchema: SANDBOX_RECONCILIATION.result,
      async run(input, context) { return input.managedId ? sandboxRuntime(context).acquire(input.launch, input.managedId) : { kind: 'rejected' as const, code: 'invalid_request' as const }; } },
    'sandbox-reconcile': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-reconcile', fallback: 'Recover Maritime sandbox' }, dangerLevel: 'safe', inputSchema: SANDBOX_RECONCILIATION.input, resultSchema: SANDBOX_RECONCILIATION.result,
      async run(input, context) { return sandboxRuntime(context).recover('nativeOperation' in input ? input.nativeOperation : { kind: 'acquire', name: 'happier-' + input.correlation.managedId }); } },
    'sandbox-bootstrap': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-bootstrap', fallback: 'Prepare Maritime sandbox transport' }, dangerLevel: 'writesRemote', confirmation, inputSchema: SANDBOX_ROLES.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return sandboxRuntime(context).bootstrap(input.resource); } },
    'sandbox-inspect': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-inspect', fallback: 'Inspect Maritime sandbox' }, dangerLevel: 'safe', inputSchema: SANDBOX_ROLES.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { return sandboxRuntime(context).inspect(input.resource); } },
    'sandbox-power': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-power', fallback: 'Pause or resume Maritime sandbox' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: SANDBOX_ROLES.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { return sandboxRuntime(context).power(input.resource, input.intent); } },
    'sandbox-destroy': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-destroy', fallback: 'Delete Maritime sandbox' }, dangerLevel: 'destructive', changesAccount: true, confirmation, inputSchema: SANDBOX_RECONCILIATION.destroyInput, resultSchema: SANDBOX_RECONCILIATION.destroyResult,
      async run(input, context) { return sandboxRuntime(context).destroy(input); } },
    'sandbox-exec': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-exec', fallback: 'Execute Maritime sandbox command' }, dangerLevel: 'writesRemote', confirmation, inputSchema: SANDBOX_ROLES.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) { return sandboxRuntime(context).exec(input); } },
    'sandbox-put-file': { ...defaults, title: { key: 'plugins.machine.maritime.actions.sandbox-put-file', fallback: 'Write Maritime sandbox file' }, dangerLevel: 'writesRemote', confirmation, inputSchema: SANDBOX_ROLES.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) { return sandboxRuntime(context).putFile(input); } },
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.maritime.actions.prepare-build', fallback: 'Build Maritime prepared snapshot' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineMaritime.text.prepareThisMaritimeSandboxQuestion', fallback: 'Prepare this Maritime sandbox?' }, body: { key: 'plugins.machineMaritime.text.maritimeBillsBuildComputeAndRetainedSnapshot', fallback: 'Maritime bills build compute and retained snapshot storage. See https://maritime.sh/docs/billing.' } },
      inputSchema: SANDBOX_PREPARATION.buildInput, resultSchema: SANDBOX_PREPARATION.buildResult,
      async run(input, context) { return preparationRuntime(context).build(input); } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.maritime.actions.prepare-inspect', fallback: 'Inspect Maritime prepared snapshot' }, dangerLevel: 'safe', inputSchema: SANDBOX_PREPARATION.inspectInput, resultSchema: SANDBOX_PREPARATION.inspectResult,
      async run(input, context) { return preparationRuntime(context).inspect('nativeOperation' in input ? { nativeOperation: input.nativeOperation.value } : input); } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.maritime.actions.prepare-destroy', fallback: 'Delete Maritime prepared snapshot' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineMaritime.text.deleteThisMaritimeSnapshotQuestion', fallback: 'Delete this Maritime snapshot?' }, body: { key: 'plugins.machineMaritime.text.thisPermanentlyDeletesThePreparedImageAnd', fallback: 'This permanently deletes the prepared image and any leftover build sandbox.' } },
      inputSchema: SANDBOX_PREPARATION.destroyInput, resultSchema: SANDBOX_PREPARATION.destroyResult,
      async run(input, context) { return preparationRuntime(context).destroy({ ...(input.artifact === undefined ? {} : { artifact: input.artifact.value }),
        ...(input.nativeOperation === undefined ? {} : { nativeOperation: input.nativeOperation.value }) }); } },
    check: { ...defaults, title: { key: 'plugins.machine.maritime.actions.check', fallback: 'Check Maritime access' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) { try { return await runtime(context).check(); }
        catch (error) { return projectMaritimeNativeFailure(error, () => ({ available: false, code: errorCode(error), status: 'Maritime unavailable' })); } } },
    options: { ...defaults, title: { key: 'plugins.machine.maritime.actions.options', fallback: 'Maritime machine options' }, dangerLevel: 'safe', inputSchema: MaritimeOptionsSchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [
        { path: 'templateId', title: { key: 'plugins.machineMaritime.text.agentBoxTemplate', fallback: 'Agent box template' }, widget: 'text', defaultValue: 'zeroclaw' },
        { path: 'diskGb', role: 'disk', title: { key: 'plugins.machineMaritime.text.agentBoxDiskGb', fallback: 'Agent box disk (GB)' }, widget: 'integer', defaultValue: 5 },
        { path: 'alwaysOn', title: { key: 'plugins.machineMaritime.text.keepAgentBoxesAwake', fallback: 'Keep agent boxes awake' }, widget: 'boolean', defaultValue: true,
          description: { key: 'plugins.machineMaritime.text.usesTheDocumentedAlwaysonPaidAddOn', fallback: 'Uses the documented alwaysOn paid add-on; verify its price and availability with Maritime. Maritime also says never-sleep machines are not sold; a refused setting stops bootstrap. Linux computers still sleep when idle.' } },
      ] },
      async run(input, context): Promise<MachineProvisionerOptionsResultV1> {
        const launch = MaritimeLaunchSchema.parse({ kind: 'agent-box', templateId: input.templateId ?? 'zeroclaw',
          memMb: input.memMb ?? 2048, diskGb: input.diskGb ?? 5, alwaysOn: input.alwaysOn ?? true });
        const price = (amount: string, unit: string, source: string) => ({ amount, currency: 'USD', unit, source, observedAt: context.invokedAtMs });
        return { base: { launch, guestPlatform: 'linux', retention: BOX_RETENTION }, dimensions: {
          image: [
            { id: 'agent-box', title: 'Agent box', assignments: [{ path: 'kind', value: 'agent-box' }, { path: 'alwaysOn', value: input.alwaysOn ?? true }, { path: 'diskGb', value: input.diskGb ?? 5 }], guestPlatform: 'linux', billing: BILLING_BY_KIND['agent-box'], retention: BOX_RETENTION },
            { id: 'linux-computer', title: 'Linux computer (XFCE)', assignments: [{ path: 'kind', value: 'linux-computer' }, { path: 'alwaysOn', value: false }, { path: 'diskGb', value: 5 }], guestPlatform: 'linux', billing: BILLING_BY_KIND['linux-computer'], retention: RETENTION },
          ],
          size: [
            ...[2048, 4096, 8192].map(memMb => ({ id: 'box-' + memMb, title: `${memMb / 1024} GB agent box`, assignments: [{ path: 'memMb', value: memMb }],
              prices: [price(String(memMb / 2048), 'month', 'https://maritime.sh/docs/persistent-sandboxes')] })),
            { id: 'computer-4096', title: '2 vCPU / 4 GB computer', assignments: [{ path: 'memMb', value: 4096 }], prices: [price('0.12', 'hour', 'https://maritime.sh/docs/computers')] },
          ],
          location: [
            { id: 'account', title: 'Account placement', available: true, assignments: [] },
            { id: 'us', title: 'United States', available: false, unavailableReason: { code: 'maritime_region_selection_unavailable', status: 'US hosting is documented; the public create API exposes no region selector.' }, assignments: [] },
            { id: 'de', title: 'Germany', available: false, unavailableReason: { code: 'maritime_region_selection_unavailable', status: 'German hosting is documented; the public create API exposes no region selector.' }, assignments: [] },
          ], network: [], duration: [],
        }, constraints: [
          { when: { dimension: 'image', optionIds: ['agent-box'] }, requires: { dimension: 'size', optionIds: ['box-2048', 'box-4096', 'box-8192'] } },
          { when: { dimension: 'image', optionIds: ['linux-computer'] }, requires: { dimension: 'size', optionIds: ['computer-4096'] } },
        ] };
      } },
    acquire: { ...defaults, title: { key: 'plugins.machine.maritime.actions.acquire', fallback: 'Create Maritime machine' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: ROLE_SCHEMAS.acquireInput, resultSchema: RECONCILIATION.result,
      async run(input, context) { if (!input.managedId) return { kind: 'rejected', code: 'invalid_request' };
        return runtime(context).acquire(input.launch, input.managedId); } },
    reconcile: { ...defaults, title: { key: 'plugins.machine.maritime.actions.reconcile', fallback: 'Recover Maritime machine' }, dangerLevel: 'safe', inputSchema: RECONCILIATION.input, resultSchema: RECONCILIATION.result,
      async run(input, context) { return runtime(context).recover('nativeOperation' in input ? input.nativeOperation
        : { kind: 'acquire', managedId: input.correlation.managedId, launch: input.correlation.launch }); } },
    bootstrap: { ...defaults, title: { key: 'plugins.machine.maritime.actions.bootstrap', fallback: 'Prepare Maritime guest' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return runtime(context).bootstrap(input.resource); } },
    inspect: { ...defaults, title: { key: 'plugins.machine.maritime.actions.inspect', fallback: 'Inspect Maritime machine' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { try { return await runtime(context).inspect(input.resource); }
        catch (error) { return projectMaritimeNativeFailure(error, () => observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'unknown', reason: errorCode(error) })); } } },
    power: { ...defaults, title: { key: 'plugins.machine.maritime.actions.power', fallback: 'Sleep or wake Maritime machine' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: ROLE_SCHEMAS.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { try { return await runtime(context).power(input.resource, input.intent); }
        catch (error) { return projectMaritimeNativeFailure(error, () => ({ kind: 'unknown', code: errorCode(error) })); } } },
    destroy: { ...defaults, title: { key: 'plugins.machine.maritime.actions.destroy', fallback: 'Delete Maritime machine' }, dangerLevel: 'destructive', changesAccount: true, confirmation, inputSchema: RECONCILIATION.destroyInput, resultSchema: RECONCILIATION.destroyResult,
      async run(input, context) { try { return await runtime(context).destroy(input); }
        catch (error) { return projectMaritimeNativeFailure(error, () => ({ kind: 'unknown', code: errorCode(error) })); } } },
    exec: { ...defaults, title: { key: 'plugins.machine.maritime.actions.exec', fallback: 'Execute Maritime guest command' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) { return runtime(context).exec(input); } },
    'put-file': { ...defaults, title: { key: 'plugins.machine.maritime.actions.put-file', fallback: 'Write Maritime guest file' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) { return runtime(context).putFile(input); } },
  },
});
export const PLUGIN_MANIFEST = PLUGIN.manifest;
export const activateAccount = (api: Parameters<typeof PLUGIN.activateAccount>[0]) => PLUGIN.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
