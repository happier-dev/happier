import { projectE2bNativeFailure } from './machine/nativeFailure.js';
import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {   MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerPowerResultV1Schema, MachineProvisionerNativeExecResultV1Schema, MachineProvisionerPutFileResultV1Schema, MachineProvisionerRenewResultV1Schema,
  HOSTED_COMPUTE_SIZES, observeMachineProvisionerNativeRead, type MachineProvisionerAuthorDefinitionV1, type MachineProvisionerOptionsResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import { ACCOUNT_ID, ACCOUNT_PURPOSE, connectedAccountRuntime, connectedAccountPortableRuntime } from './account.js';
import { E2B_API_ORIGIN } from './api.js';
import { nativeFetch } from './machine/credentials.js';
import { createE2bNativeClient } from './machine/nativeClient.js';
import { createE2bPreparationClient, E2B_PREPARATION_HOME, E2bPreparationInputSchema, E2bPreparedArtifactSchema, E2bPreparationOperationSchema, PREPARATION_SCHEMAS } from './machine/preparation.js';
import { BILLING, E2B_BASE_TEMPLATE, reference, RETENTION, sized, type E2bTemplateSize, CONTRIBUTION, ROLE_SCHEMAS, RECONCILIATION, E2bLaunchSchema, E2bOptionsSchema, E2bResourceSchema, E2bOperationSchema } from './machine/schemas.js';

export { ROLE_SCHEMAS, prepareStoredSchemas } from './machine/schemas.js';
// People reach these through the machine form and page, not Search.
const defaults = { scopes: ['global'], placementBindings: [], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], hostAccess: ['native-api', ACCOUNT_PURPOSE],
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
} as const;
const confirmation = { title: { key: 'plugins.machineE2b.text.manageThisE2bSandboxQuestion', fallback: 'Manage this E2B sandbox?' }, body: { key: 'plugins.machineE2b.text.e2bBillsRunningComputePausePreservesMemory', fallback: 'E2B bills running compute. Pause preserves memory and disk; delete permanently removes both.' } };
const runtime = (context: PluginAccountActionContext | PluginInvocationContext) => createE2bNativeClient(nativeFetch(context), context.signal, context.invokedAtMs);
export const openHostedComputeInventory = (context: PluginInvocationContext) => runtime(context).inventory;
const preparationRuntime = (context: PluginAccountActionContext | PluginInvocationContext) => createE2bPreparationClient(nativeFetch(context), context.services.http, context.signal);
const sizeTitle = (size: E2bTemplateSize) => `${HOSTED_COMPUTE_SIZES[size].cpuCores} vCPU · ${HOSTED_COMPUTE_SIZES[size].memoryGb} GB`;
const sizeDimensions = (size: E2bTemplateSize) => ({ cpuCores: HOSTED_COMPUTE_SIZES[size].cpuCores, memoryBytes: HOSTED_COMPUTE_SIZES[size].memoryGb * 1024 ** 3 });
const errorCode = (error: unknown) => error instanceof Error && error.message === 'credential_unavailable' ? 'credential_unavailable' : 'e2b_unavailable';

export const MACHINE_PROVISIONER = {
  title: 'E2B', icon: 'cloud', resourceKind: 'e2b-sandbox', schemaVersion: 1, enrollmentRole: 'sandbox',
  kindTitle: { key: 'bundledPlugins.shared.sandbox', fallback: 'Sandbox' }, description: { key: 'plugin.machineE2b.description', fallback: 'Linux sandboxes' },
  launchSchema: E2bLaunchSchema.jsonSchema, resourceSchema: E2bResourceSchema.jsonSchema,
  resourceIdPath: 'sandboxId', resourceIdentityPath: 'sandboxId', platforms: ['darwin', 'linux', 'win32'], prerequisites: [], browserReachable: true,
  billing: BILLING, retention: RETENTION,
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', renew: 'renew', destroy: 'destroy' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  homeComputeOwnership: true,
  reconciliation: { nativeOperationSchema: E2bOperationSchema.jsonSchema, action: 'reconcile', continueAcquire: true },
  preparation: { inputSchema: E2bPreparationInputSchema.jsonSchema, artifactSchema: E2bPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: E2bPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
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
  id: CONTRIBUTION.pluginId, version: '0.0.0', displayName: { key: 'plugin.machineE2b.name', fallback: 'E2B Machines' } satisfies PluginLocalizedStringV2, description: MACHINE_PROVISIONER.description,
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
    { id: 'native-api', capability: 'network', reason: 'Manage E2B sandboxes and install the portable guest runtime.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: E2B_API_ORIGIN }, { kind: 'httpsHostSuffix', hostSuffix: 'e2b.app' }], methods: ['GET', 'POST', 'DELETE'] } },
    { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected E2B API key.',
      scope: { serviceRefs: [ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  connectedAccountDescriptors: { [ACCOUNT_ID]: {
    declaration: { title: 'E2B', ui: { category: 'cloud-machines' }, authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{
        id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, kind: 'manual', apiKey: true, outcomeReconciliation: 'none', credentialOrigin: 'authentication',
        setup: { url: 'https://console.e2b.dev/?tab=keys', createKeyTitle: { key: 'plugins.machineE2b.text.openE2bApiKeys', fallback: 'Open E2B API keys' },
          checklist: [{ key: 'plugins.machineE2b.text.openTheApiKeysTabInThe', fallback: 'Open the [API keys tab in the E2B dashboard] for the team that will own your sandboxes.' }, { key: 'plugins.machineE2b.text.copyAnApiKeyAndPasteIt', fallback: 'Copy an API key and paste it here.' }],
          shapeHint: { key: 'plugins.machineE2b.text.e2bApiKeysStartWithE2b', fallback: 'E2B API keys start with e2b_.' } },
        credentialFieldKeys: { token: 'token' }, directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      }],
    } }, runtime: connectedAccountRuntime, accountRuntime: connectedAccountPortableRuntime,
  } },
  machineProvisioners: { [CONTRIBUTION.localId]: MACHINE_PROVISIONER },
  actions: {
    check: { ...defaults, title: { key: 'plugins.machine.e2b.actions.check', fallback: 'Check E2B access' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) { try { return await runtime(context).check(); }
        catch (error) { return projectE2bNativeFailure(error, () => ({ available: false, code: errorCode(error), status: 'E2B unavailable' })); } } },
    options: { ...defaults, title: { key: 'plugins.machine.e2b.actions.options', fallback: 'E2B sandbox options' }, dangerLevel: 'safe', inputSchema: E2bOptionsSchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [
        { path: 'templateId', title: { key: 'plugins.machineE2b.text.templateIdOrAlias', fallback: 'Template ID or alias' }, widget: 'text', required: true, defaultValue: E2B_BASE_TEMPLATE },
        // Another template already has the size it was built with.
        { path: 'size', title: { key: 'plugins.machine.e2b.fields.size', fallback: 'Size' }, widget: 'select', required: true, defaultValue: 'small',
          visibleWhen: { op: 'eq', path: 'templateId', value: E2B_BASE_TEMPLATE },
          options: (Object.keys(HOSTED_COMPUTE_SIZES) as E2bTemplateSize[]).map(size => ({ value: size, label: sizeTitle(size), size: sizeDimensions(size) })) },
      ] },
      async run(input): Promise<MachineProvisionerOptionsResultV1> {
        const templateId = input.templateId ?? E2B_BASE_TEMPLATE;
        const launch = templateId === E2B_BASE_TEMPLATE ? sized({ templateId, ...(input.size ? { size: input.size } : {}) }) : { templateId };
        const size = 'size' in launch ? { id: launch.size, title: sizeTitle(launch.size), ...sizeDimensions(launch.size) } : undefined;
        return { base: { launch, guestPlatform: 'linux' as const, retention: RETENTION, ...(size ? { nativeFacts: { size } } : {}) }, dimensions: {
          // Echoes the form's own choice. A saved launch without a size has nothing a row could match, so the base alone carries it.
          size: size && input.size ? [{ id: size.id, title: size.title, assignments: [{ path: 'size', value: size.id }], nativeFacts: { size } }] : [], location: [], network: [], duration: [],
          image: [{ id: launch.templateId, title: launch.templateId, assignments: [{ path: 'templateId', value: launch.templateId }], guestPlatform: 'linux' as const, nativeFacts: {
            preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: E2B_PREPARATION_HOME },
            image: { id: launch.templateId, title: launch.templateId },
          } }],
        } };
      } },
    acquire: { ...defaults, title: { key: 'plugins.machine.e2b.actions.acquire', fallback: 'Create E2B sandbox' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: ROLE_SCHEMAS.acquireInput, resultSchema: RECONCILIATION.result,
      async run(input, context) { if (!input.managedId) return { kind: 'rejected', code: 'invalid_request' };
        // Create leaves nothing to finish on a sandbox that exists.
        if (input.resource) return { kind: 'bound', resource: { ...reference(input.resource), origin: 'created' } };
        const template = await preparationRuntime(context).resolveLaunchTemplate(input.launch, () => context.services.machineProvisioners.waitForNativeObservation());
        return template.kind === 'ready' ? runtime(context).acquire(input.launch, input.managedId, template.templateId, input.deadlineAt, input.homeCompute) : template; } },
    reconcile: { ...defaults, title: { key: 'plugins.machine.e2b.actions.reconcile', fallback: 'Recover E2B sandbox' }, dangerLevel: 'safe', inputSchema: RECONCILIATION.input, resultSchema: RECONCILIATION.result,
      async run(input, context) { const client = runtime(context);
        if ('nativeOperation' in input) return client.recover(input.nativeOperation);
        const { managedId, launch, deadlineAt } = input.correlation;
        return client.recover({ kind: 'acquire', managedId, launch }, deadlineAt); } },
    bootstrap: { ...defaults, title: { key: 'plugins.machine.e2b.actions.bootstrap', fallback: 'Prepare E2B guest' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return runtime(context).bootstrap(input.resource); } },
    inspect: { ...defaults, title: { key: 'plugins.machine.e2b.actions.inspect', fallback: 'Inspect E2B sandbox' }, dangerLevel: 'safe', inputSchema: ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { try { return await runtime(context).inspect(input.resource); }
        catch (error) { return projectE2bNativeFailure(error, () => observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'unknown', reason: errorCode(error) })); } } },
    power: { ...defaults, title: { key: 'plugins.machine.e2b.actions.power', fallback: 'Pause or resume E2B sandbox' }, dangerLevel: 'writesRemote', changesAccount: true, confirmation, inputSchema: ROLE_SCHEMAS.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { try { return await runtime(context).power(input.resource, input.intent, input.deadlineAt); }
        catch (error) { return projectE2bNativeFailure(error, () => ({ kind: 'unknown', code: errorCode(error) })); } } },
    renew: { ...defaults, title: { key: 'plugins.machine.e2b.actions.renew', fallback: 'Keep an active E2B sandbox available' }, confirmation: {
      title: { key: 'plugins.machineE2b.text.keepThisE2bSandboxAvailableQuestion', fallback: 'Keep this E2B sandbox available?' }, body: { key: 'plugins.machineE2b.text.movesTheEndThatE2bSetsFor', fallback: 'Moves the end that E2B sets for a running sandbox. E2B runtime charges continue.' },
    }, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: ROLE_SCHEMAS.renewInput, resultSchema: MachineProvisionerRenewResultV1Schema,
      async run(input, context) { return runtime(context).renew(input.resource, input.deadlineAt, input.fromGuest, input.allowWake); } },
    destroy: { ...defaults, title: { key: 'plugins.machine.e2b.actions.destroy', fallback: 'Delete E2B sandbox' }, dangerLevel: 'destructive', changesAccount: true, confirmation, inputSchema: RECONCILIATION.destroyInput, resultSchema: RECONCILIATION.destroyResult,
      async run(input, context) { try { return await runtime(context).destroy(input); }
        catch (error) { return projectE2bNativeFailure(error, () => ({ kind: 'unknown', code: errorCode(error) })); } } },
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.e2b.actions.prepare-build', fallback: 'Build E2B prepared template' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineE2b.text.buildThisE2bTemplateQuestion', fallback: 'Build this E2B template?' }, body: { key: 'plugins.machineE2b.text.providerChargesApplyForBuildStorageAnd', fallback: 'Provider charges apply for build, storage, and runtime. See https://e2b.dev/pricing for current pricing.' } },
      inputSchema: PREPARATION_SCHEMAS.buildInput, resultSchema: PREPARATION_SCHEMAS.buildResult,
      async run(input, context) { return preparationRuntime(context).build(input); } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.e2b.actions.prepare-inspect', fallback: 'Inspect E2B prepared template' }, dangerLevel: 'safe',
      inputSchema: PREPARATION_SCHEMAS.inspectInput, resultSchema: PREPARATION_SCHEMAS.inspectResult,
      async run(input, context) { return preparationRuntime(context).inspect('nativeOperation' in input
        ? { nativeOperation: input.nativeOperation.value } : input); } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.e2b.actions.prepare-destroy', fallback: 'Delete E2B prepared template' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineE2b.text.deleteThisE2bTemplateQuestion', fallback: 'Delete this E2B template?' }, body: { key: 'plugins.machineE2b.text.deletingTheTemplatePermanentlyRemovesThisPrepared', fallback: 'Deleting the template permanently removes this prepared image. E2B requires its running and paused sandboxes to be deleted first.' } },
      inputSchema: PREPARATION_SCHEMAS.destroyInput, resultSchema: PREPARATION_SCHEMAS.destroyResult,
      async run(input, context) { return preparationRuntime(context).destroy({
        ...(input.artifact === undefined ? {} : { artifact: input.artifact.value }),
        ...(input.nativeOperation === undefined ? {} : { nativeOperation: input.nativeOperation.value }),
      }); } },
    exec: { ...defaults, title: { key: 'plugins.machine.e2b.actions.exec', fallback: 'Execute E2B guest command' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) { return runtime(context).exec(input); } },
    'put-file': { ...defaults, title: { key: 'plugins.machine.e2b.actions.put-file', fallback: 'Write E2B guest file' }, dangerLevel: 'writesRemote', confirmation, inputSchema: ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) { return runtime(context).putFile(input); } },
  },
});
export const PLUGIN_MANIFEST = PLUGIN.manifest;
export const activateAccount = (api: Parameters<typeof PLUGIN.activateAccount>[0]) => PLUGIN.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
