import { crabboxAccountAuthentication } from './machine/connection.js';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { machinePresentationLabel } from './ui/translations.js';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolLiteral, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import {
  MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema, defineMachineProvisionerPreparationSchemas,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import type { MachineProvisionerAuthorDefinitionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { CRABBOX_PLUGIN_ID, CRABBOX_PROVISIONER_ID, CRABBOX_COORDINATOR_PROVISIONER_ID, CRABBOX_CONNECTION_PURPOSE, CRABBOX_CONNECTION_SERVICE, CRABBOX_DEPENDENCY_ID } from './machine/constants.js';
import { CrabboxLaunchV1Schema, CrabboxResourceV1Schema, CrabboxOptionsInputV1Schema,
  CRABBOX_RECONCILIATION as reconciliation, CRABBOX_ROLE_SCHEMAS, type CrabboxResourceV1, type CrabboxLaunchV1 } from './machine/schemas.js';
import { CRABBOX_OPTIONS_INPUT_HINTS } from './machine/configuration.js';
import { CRABBOX_COORDINATOR_ACTIONS } from './machine/account.js';
import { CrabboxPreparationInputSchema, CrabboxPreparedArtifactSchema,
  CrabboxPreparationOperationSchema, createCrabboxPreparation, crabboxPreparationGuest } from './machine/preparation.js';
import { CRABBOX_CLOUD_PREPARATION, CrabboxCloudPreparationInputSchema, CrabboxCloudPreparedArtifactSchema,
  CrabboxCloudPreparationOperationSchema, createCrabboxCloudPreparation } from './machine/cloudPreparation.js';
import { prepareCrabboxConnection } from './machine/connection.js';

const localReference = { pluginId: CRABBOX_PLUGIN_ID, localId: CRABBOX_PROVISIONER_ID };
const preparedArtifact = defineProtocolUnion([CrabboxPreparedArtifactSchema, CrabboxCloudPreparedArtifactSchema]);
const preparationOperation = defineProtocolUnion([CrabboxPreparationOperationSchema, CrabboxCloudPreparationOperationSchema]);
const CRABBOX_PREPARATION = defineMachineProvisionerPreparationSchemas({ input: CrabboxPreparationInputSchema,
  launch: CrabboxLaunchV1Schema, artifact: preparedArtifact, nativeOperation: preparationOperation });
async function cloudPreparation(context: PluginInvocationContext, local = false) {
  const prepared = await prepareCrabboxConnection(context.services.connectedAccounts, context.services.http, context.signal);
  return createCrabboxCloudPreparation(context, prepared, local ? localReference : undefined);
}

export { CRABBOX_ROLE_SCHEMAS } from './machine/schemas.js';
const networkAccess = 'crabbox-native-http';
const processAccess = 'crabbox-native-process';
const defaults = { scopes: ['machine'], surfaces: ['plugin'], execution: { target: 'daemon' },
  hostAccess: [CRABBOX_CONNECTION_PURPOSE, networkAccess, processAccess] } as const;
const effectConfirmation = { confirmation: { title: { key: 'plugins.machineCrabbox.text.approveThisCrabboxOperationQuestion', fallback: 'Approve this Crabbox operation?' },
  body: { key: 'plugins.machineCrabbox.text.operateTheReviewedNativeLeaseUsingIts', fallback: 'Operate the reviewed native lease using its selected connection and host-owned SSH credential.' }, confirmLabel: { key: 'bundledPlugins.shared.continue', fallback: 'Continue' } } } as const;
const destroyConfirmation = { confirmation: { title: { key: 'plugins.machineCrabbox.text.deleteThisCrabboxLeaseQuestion', fallback: 'Delete this Crabbox lease?' },
  body: { key: 'plugins.machineCrabbox.text.requestNativeCleanupOfThisExactLease', fallback: 'Request native cleanup of this exact lease. Its compute and non-retained filesystem will be lost when deletion completes.' }, confirmLabel: { key: 'plugins.machineCrabbox.text.deleteLease', fallback: 'Delete lease' } } } as const;
async function inspectedProvider(context: PluginInvocationContext) {
  return (await import('./machine/roles.js')).inspectedCrabboxProvider(context);
}

async function directProvider(context: PluginInvocationContext) {
  return (await import('./machine/direct.js')).createCrabboxDirectProvider(context);
}

async function nativeProvider(selection: CrabboxLaunchV1 | CrabboxResourceV1, context: PluginInvocationContext) {
  return selection.transport === 'direct' ? directProvider(context) : inspectedProvider(context);
}

const CRABBOX_BASE_PROVISIONER = {
  title: 'Crabbox', icon: 'hard-drives', resourceKind: 'crabbox-lease', schemaVersion: 1,
  enrollmentRole: 'sandbox',
  kindTitle: machinePresentationLabel('kind'), description: machinePresentationLabel('description'),
  launchSchema: CrabboxLaunchV1Schema.jsonSchema, resourceSchema: CrabboxResourceV1Schema.jsonSchema, resourceIdPath: 'leaseId',
  platforms: ['darwin', 'linux', 'win32'], browserReachable: false, prerequisites: [],
  billing: { location: 'local', stoppedBilling: 'unknown' }, retention: { supportedIntents: ['delete'] },
  credentialPurposeRequirements: [{ purpose: CRABBOX_CONNECTION_PURPOSE, optionalWhen: { op: 'and', all: [
    { op: 'eq', path: 'transport', value: 'direct' }, { op: 'eq', path: 'backendId', value: 'local-container' },
  ] } }],
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
  reconciliation: { action: 'reconcile', nativeOperationSchema: CrabboxResourceV1Schema.jsonSchema },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const CRABBOX_MACHINE_PROVISIONER = {
  ...CRABBOX_BASE_PROVISIONER,
  preparation: { inputSchema: CrabboxPreparationInputSchema.jsonSchema, artifactSchema: preparedArtifact.jsonSchema,
    nativeOperationSchema: preparationOperation.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' } },
  // The same launch schema also admits explicit remote routes. Only direct
  // local containers qualify for this controller's Isolation configuration.
  sessionPlacement: { kind: 'controller-local', supportsAgentNativeSandbox: false,
    when: { op: 'and', all: [
      { op: 'eq', path: 'transport', value: 'direct' },
      { op: 'eq', path: 'backendId', value: 'local-container' },
    ] },
  },
} satisfies MachineProvisionerAuthorDefinitionV1;

/** Existing native refs stay native; new Account leases retain their own role binding. */
export const CRABBOX_COORDINATOR_PROVISIONER = {
  ...CRABBOX_BASE_PROVISIONER,
  title: { key: 'plugins.machineCrabbox.text.crabboxCoordinator', fallback: 'Crabbox coordinator' }, bootstrapCredential: { kind: 'ssh' }, description: machinePresentationLabel('coordinatorDescription'),
  enrollmentRole: 'server', billing: { location: 'cloud', stoppedBilling: 'unknown' },
  credentialPurposeRequirements: [],
  actions: { check: 'coordinator-check', options: 'coordinator-options', acquire: 'coordinator-acquire',
    bootstrap: 'coordinator-bootstrap', inspect: 'coordinator-inspect', destroy: 'coordinator-destroy' },
  reconciliation: { action: 'coordinator-reconcile', nativeOperationSchema: CrabboxResourceV1Schema.jsonSchema },
  preparation: { inputSchema: CrabboxCloudPreparationInputSchema.jsonSchema, artifactSchema: CrabboxCloudPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: CrabboxCloudPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'coordinator-prepare-build', inspect: 'coordinator-prepare-inspect', destroy: 'coordinator-prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const CRABBOX_PLUGIN = definePlugin({
  id: CRABBOX_PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugin.machineCrabbox.name', fallback: 'Crabbox Machines' },
  description: { key: 'plugin.machineCrabbox.description', fallback: 'Native Crabbox leases with exact resource custody and host-owned SSH enrollment.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  }, entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [
    { id: processAccess, capability: 'process', reason: 'Operate the exact native retained lease from private non-repository staging.',
      scope: { executables: [{ kind: 'managedDependency', id: CRABBOX_DEPENDENCY_ID },
        { kind: 'managedDependency', id: 'docker' }, { kind: 'managedDependency', id: 'podman' }, { kind: 'systemTool', id: 'ssh-keyscan' }],
        envKeys: ['PATH', 'Path', 'SystemRoot', 'XDG_STATE_HOME', 'CRABBOX_CONFIG', 'GIT_CEILING_DIRECTORIES',
          'CRABBOX_COORDINATOR', 'CRABBOX_COORDINATOR_TOKEN', 'CRABBOX_COORDINATOR_MODE', 'CRABBOX_ORG',
          'CRABBOX_AWS_AMI', 'CRABBOX_GCP_IMAGE', 'CRABBOX_GCP_PROJECT', 'CRABBOX_GCP_ZONE'] } },
    { id: CRABBOX_CONNECTION_PURPOSE, capability: 'connectedAccounts', reason: 'Use the reviewed Crabbox coordinator connection.',
      scope: { serviceRefs: [CRABBOX_CONNECTION_SERVICE.localId], operations: ['select', 'use'], materializationKinds: ['environment'] } },
    { id: networkAccess, capability: 'network', reason: 'Inspect the exact native lease on the selected coordinator.',
      scope: { targets: [{ kind: 'connectedAccountOrigin', service: CRABBOX_CONNECTION_SERVICE.localId }], methods: ['GET', 'PUT', 'POST', 'DELETE'] } },
  ], optional: [] },
  managedDependencies: {
    docker: { id: 'docker', title: 'Docker', executable: 'docker', sources: [{ kind: 'system', executableNames: ['docker'], versionArguments: ['--version'] }] },
    podman: { id: 'podman', title: 'Podman', executable: 'podman', sources: [{ kind: 'system', executableNames: ['podman'], versionArguments: ['--version'] }] },
    [CRABBOX_DEPENDENCY_ID]: { id: CRABBOX_DEPENDENCY_ID, title: 'Crabbox', executable: 'crabbox',
    platforms: ['macos', 'linux', 'windows'], architectures: ['x64', 'arm64'],
    sources: [{ kind: 'system', executableNames: ['crabbox'], versionArguments: ['--version'] }, {
      // Retain the complete
      // archive, including crabbox-runtime beside its real executable.
      kind: 'githubReleaseArchive', installId: 'dep.crabbox', repo: 'openclaw/crabbox', checksumAssetName: 'checksums.txt', assetsByPlatform: {
        'darwin-x64': { assetName: 'crabbox_{version}_darwin_amd64.tar.gz', executableSubpath: 'crabbox' },
        'darwin-arm64': { assetName: 'crabbox_{version}_darwin_arm64.tar.gz', executableSubpath: 'crabbox' },
        'linux-x64': { assetName: 'crabbox_{version}_linux_amd64.tar.gz', executableSubpath: 'crabbox' },
        'linux-arm64': { assetName: 'crabbox_{version}_linux_arm64.tar.gz', executableSubpath: 'crabbox' },
        'win32-x64': { assetName: 'crabbox_{version}_windows_amd64.zip', executableSubpath: 'crabbox.exe' },
        'win32-arm64': { assetName: 'crabbox_{version}_windows_arm64.zip', executableSubpath: 'crabbox.exe' },
      },
    }] } },
  systemTools: { 'ssh-keyscan': { title: { key: 'bundledPlugins.shared.opensshHostKeyScanner', fallback: 'OpenSSH host key scanner' }, executableNames: ['ssh-keyscan'] } },
  connectedAccountDescriptors: { [CRABBOX_CONNECTION_SERVICE.localId]: {
    declaration: {
      title: { key: 'plugins.machineCrabbox.text.crabboxCoordinator', fallback: 'Crabbox coordinator' },
      ui: { category: 'cloud-machines' },
      authentication: {
        account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
        defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual', browserReachability: 'unreachable',
          setup: { url: 'https://crabbox.sh/commands/login.html', createKeyTitle: { key: 'plugins.machineCrabbox.text.readCoordinatorSignInInstructions', fallback: 'Read coordinator sign-in instructions' },
            checklist: [{ key: 'plugins.machineCrabbox.text.askYourCrabboxCoordinatorOperatorForIts', fallback: 'Ask your Crabbox coordinator operator for its URL, organization namespace and a coordinator bearer token.' }, { key: 'plugins.machineCrabbox.text.enterThatCoordinatorUrlAndNamespaceThen', fallback: 'Enter that coordinator URL and namespace, then paste the token here.' }],
            shapeHint: { key: 'plugins.machineCrabbox.text.useACoordinatorUserOrSharedOperator', fallback: 'Use a coordinator user or shared operator token, not a cloud-provider API key.' } },
          credentialFieldKeys: { token: 'token' },
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 }, outcomeReconciliation: 'none',
          configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [
            { id: 'endpoint', title: { key: 'plugins.machineCrabbox.text.coordinatorUrl', fallback: 'Coordinator URL' }, semantic: 'connectedAccountBase', required: true, secret: false, schema: { type: 'string', minLength: 1 } },
            { id: 'namespace', title: { key: 'plugins.machineCrabbox.text.namespace', fallback: 'Namespace' }, required: true, secret: false, schema: { type: 'string', minLength: 1 } },
          ] },
          fields: [{ id: 'token', title: { key: 'plugins.machineCrabbox.text.coordinatorToken', fallback: 'Coordinator token' }, schema: { type: 'string', minLength: 1 }, secret: true }],
        }],
      },
    },
    runtime: {
      async refresh(context, options) { return (await import('./machine/connection.js')).CRABBOX_CONNECTED_ACCOUNT_RUNTIME.refresh(context, options); },
      async revoke(context, options) { return (await import('./machine/connection.js')).CRABBOX_CONNECTED_ACCOUNT_RUNTIME.revoke(context, options); },
      async status(context, options) { return (await import('./machine/connection.js')).CRABBOX_CONNECTED_ACCOUNT_RUNTIME.status(context, options); },
      async materialize(request, context, options) { return (await import('./machine/connection.js')).CRABBOX_CONNECTED_ACCOUNT_RUNTIME.materialize(request, context, options); },
      authentication: crabboxAccountAuthentication.authentication,
    },
    accountRuntime: crabboxAccountAuthentication,
  } },
  machineProvisioners: { [CRABBOX_PROVISIONER_ID]: CRABBOX_MACHINE_PROVISIONER,
    [CRABBOX_COORDINATOR_PROVISIONER_ID]: CRABBOX_COORDINATOR_PROVISIONER },
  actions: {
    ...CRABBOX_COORDINATOR_ACTIONS,
    'prepare-build': { ...defaults, title: 'Prepare Crabbox image', dangerLevel: 'writesRemote',
      confirmation: { title: { key: 'plugins.machineCrabbox.text.buildThisPreparedCrabboxImageQuestion', fallback: 'Build this prepared Crabbox image?' }, body: { key: 'plugins.machineCrabbox.text.runTheReviewedCliInstallationAndSetup', fallback: 'Run the reviewed CLI installation and Setup on a clean native builder. Cloud routes incur provider charges.' } },
      inputSchema: CRABBOX_PREPARATION.buildInput, resultSchema: CRABBOX_PREPARATION.buildResult,
      async run(input, context) { return input.input.launch.choices.transport === 'coordinator'
        ? (await cloudPreparation(context, true)).build(input.operationId, input.input)
        : createCrabboxPreparation(context).build(input.operationId, input.input); } },
    'prepare-inspect': { ...defaults, title: 'Inspect prepared Crabbox image', dangerLevel: 'safe',
      inputSchema: CRABBOX_PREPARATION.inspectInput, resultSchema: CRABBOX_PREPARATION.inspectResult,
      async run(input, context) {
        const operation = 'nativeOperation' in input ? input.nativeOperation.value : { operationId: input.operationId, launch: input.launch };
        return operation.launch.transport === 'coordinator'
          ? (await cloudPreparation(context, true)).inspect(operation) : createCrabboxPreparation(context).inspect(operation);
      } },
    'prepare-destroy': { ...defaults, title: 'Delete owned prepared Crabbox image', dangerLevel: 'destructive',
      confirmation: { title: { key: 'plugins.machineCrabbox.text.deleteThisPreparedCrabboxImageQuestion', fallback: 'Delete this prepared Crabbox image?' } },
      inputSchema: CRABBOX_PREPARATION.destroyInput, resultSchema: CRABBOX_PREPARATION.destroyResult,
      async run(input, context) {
        const operation = (input.artifact ?? input.nativeOperation!).value;
        return operation.launch.transport === 'coordinator'
          ? (await cloudPreparation(context, true)).destroy(operation) : createCrabboxPreparation(context).destroy(operation);
      } },
    'coordinator-prepare-build': { ...defaults, title: 'Prepare Crabbox cloud image', dangerLevel: 'writesRemote',
      confirmation: { title: { key: 'plugins.machineCrabbox.text.buildThisPreparedCrabboxCloudImageQuestion', fallback: 'Build this prepared Crabbox cloud image?' }, body: { key: 'plugins.machineCrabbox.text.createACleanNativeBuilderAndReusable', fallback: 'Create a clean native builder and reusable image. Provider charges apply.' } },
      inputSchema: CRABBOX_CLOUD_PREPARATION.buildInput, resultSchema: CRABBOX_CLOUD_PREPARATION.buildResult,
      async run(input, context) { return (await cloudPreparation(context)).build(input.operationId, input.input); } },
    'coordinator-prepare-inspect': { ...defaults, title: 'Inspect prepared Crabbox cloud image', dangerLevel: 'safe',
      inputSchema: CRABBOX_CLOUD_PREPARATION.inspectInput, resultSchema: CRABBOX_CLOUD_PREPARATION.inspectResult,
      async run(input, context) { return (await cloudPreparation(context)).inspect('nativeOperation' in input
        ? input.nativeOperation.value : { operationId: input.operationId, launch: input.launch }); } },
    'coordinator-prepare-destroy': { ...defaults, title: 'Delete owned prepared Crabbox cloud image', dangerLevel: 'destructive',
      confirmation: { title: { key: 'plugins.machineCrabbox.text.deleteThisPreparedCrabboxCloudImageQuestion', fallback: 'Delete this prepared Crabbox cloud image?' } },
      inputSchema: CRABBOX_CLOUD_PREPARATION.destroyInput, resultSchema: CRABBOX_CLOUD_PREPARATION.destroyResult,
      async run(input, context) { return (await cloudPreparation(context)).destroy((input.artifact ?? input.nativeOperation!).value); } },
    install: { changesAccount: true, scopes: ['machine'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], execution: { target: 'daemon' }, title: { key: 'plugins.machine.crabbox.actions.install', fallback: 'Install Crabbox' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.machineCrabbox.text.installCrabboxOnThisComputerQuestion', fallback: 'Install Crabbox on this computer?' }, body: { key: 'plugins.machineCrabbox.text.downloadTheCompleteVerifiedCrabboxDistributionFor', fallback: 'Download the complete verified Crabbox distribution for this computer.' }, confirmLabel: { key: 'bundledPlugins.shared.install', fallback: 'Install' } },
      inputSchema: CRABBOX_ROLE_SCHEMAS.checkInput, resultSchema: defineProtocolLiteral(null),
      async run(_input, context) {
        await context.services.managedServices.dependencies.ensure(CRABBOX_DEPENDENCY_ID, { signal: context.signal });
        return null;
      } },
    reconcile: { ...defaults, title: 'Recover exact Crabbox lease', dangerLevel: 'safe',
      inputSchema: reconciliation.input, resultSchema: reconciliation.result,
      async run(input, context) {
        return (await import('./machine/roles.js')).reconcileCrabbox(input, context, nativeProvider);
      } },
    check: { ...defaults, hostAccess: [processAccess], title: 'Check Crabbox availability', dangerLevel: 'safe',
      inputSchema: CRABBOX_ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) {
        return (await import('./machine/roles.js')).checkCrabboxDirect(() => directProvider(context));
      } },
    options: { ...defaults, title: 'List Crabbox native routes', dangerLevel: 'safe',
      inputSchema: CrabboxOptionsInputV1Schema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: CRABBOX_OPTIONS_INPUT_HINTS,
      async run(input, context) {
        const result = await (await import('./machine/roles.js')).crabboxOptions(input, context, () => directProvider(context));
        const guest = crabboxPreparationGuest();
        if (result.base && input.backendId === 'local-container' && input.transport === 'direct' && guest) {
          return { ...result, base: { ...result.base, nativeFacts: { ...result.base.nativeFacts,
            preparationGuest: guest } } };
        }
        return result;
      } },
    acquire: { ...defaults, ...effectConfirmation, title: 'Acquire Crabbox lease', dangerLevel: 'writesRemote',
      inputSchema: CRABBOX_ROLE_SCHEMAS.acquireInput, resultSchema: CRABBOX_ROLE_SCHEMAS.acquireResult,
      // The host's retained connection basis fences this materialization before PUT.
      // The public native resource cannot carry that private endpoint, and a
      // changed connection must not mint another resource after a dropped reply.
      async run(input, context) {
        return (await import('./machine/roles.js')).acquireCrabbox(input, context, nativeProvider);
      } },
    bootstrap: { ...defaults, ...effectConfirmation, title: 'Resolve private Crabbox SSH carrier', dangerLevel: 'writesRemote',
      inputSchema: CRABBOX_ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) {
        return (await import('./machine/roles.js')).bootstrapCrabbox(input, context, nativeProvider);
      } },
    inspect: { ...defaults, title: 'Inspect exact Crabbox lease', dangerLevel: 'safe',
      inputSchema: CRABBOX_ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) {
        return (await import('./machine/roles.js')).inspectCrabbox(input, context, nativeProvider);
      } },
    destroy: { ...defaults, ...destroyConfirmation, title: 'Release exact Crabbox lease', dangerLevel: 'destructive',
      inputSchema: reconciliation.destroyInput, resultSchema: reconciliation.destroyResult,
      async run(input, context) {
        return (await import('./machine/roles.js')).destroyCrabbox(input, context, nativeProvider);
      } },
  },
  ui: { translations: [
    { locale: "en", resourceId: "i18n-en" },
    { locale: "de", resourceId: "i18n-de" },
    { locale: "ru", resourceId: "i18n-ru" },
    { locale: "pl", resourceId: "i18n-pl" },
    { locale: "es", resourceId: "i18n-es" },
    { locale: "fr", resourceId: "i18n-fr" },
    { locale: "it", resourceId: "i18n-it" },
    { locale: "pt", resourceId: "i18n-pt" },
    { locale: "ca", resourceId: "i18n-ca" },
    { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
    { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
    { locale: "ja", resourceId: "i18n-ja" },
  ] },
});
export const PLUGIN_MANIFEST = CRABBOX_PLUGIN.manifest;
