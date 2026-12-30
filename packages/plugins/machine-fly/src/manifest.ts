import { decodeBase64, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { machinePresentationLabel, machineCheckPresentation } from './ui/translations.js';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ActionContribution, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { observeMachineProvisionerNativeRead, defineMachineProvisionerReconciliationSchemas, prepareMachineProvisionerStoredSchemas,
  MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerPowerResultV1Schema, MachineProvisionerNativeExecResultV1Schema, MachineProvisionerPutFileResultV1Schema,
  projectMachineProvisionerOptionsFailure, readMachineProvisionerCredentialRefusal, type MachineProvisionerAuthorDefinitionV1,
  type MachineProvisionerNativeCauseV1, type MachineProvisionerPowerResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import { createFlyNativeClient, flyGuestSizeName, isLaunchAvailable, offersFlyMemory, type FlyCleanup } from './machine/nativeClient.js';
import { createFlyPreparationClient, FlyPreparationInputSchema, FlyPreparationOperationSchema, FlyPreparedArtifactSchema,
  FLY_PREPARATION_HOME, PREPARATION_SCHEMAS } from './machine/preparation.js';
import { FLY_DEFAULT_IMAGE, FLY_GUEST_BOOT, FLY_ROLE_SCHEMAS, FlyLaunchQueryV1Schema, FlyLaunchV1Schema, FlyNativeOperationV1Schema, FlyResourceV1Schema, resolveFlyLaunchQueryCandidate, type FlyAcquireOperationV1, type FlyLaunchV1, type FlyResourceV1 } from './machine/schemas.js';
import { flyAccountRuntime, ACCOUNT_ID, ACCOUNT_PURPOSE, connectedAccountRuntime, nativeFetch } from './account.js';
import { FLY_CONFIGURATION_LABELS } from './ui/translations.js';

export const PLUGIN_ID = 'happier.machine.fly';
export const PROVISIONER_ID = 'fly';
export const ROLE_SCHEMAS = FLY_ROLE_SCHEMAS;
const reconciliation = defineMachineProvisionerReconciliationSchemas({ launch: FlyLaunchV1Schema, resource: FlyResourceV1Schema, nativeOperation: FlyNativeOperationV1Schema });
export const prepareStoredSchemas = () => prepareMachineProvisionerStoredSchemas({ launch: FlyLaunchV1Schema, resource: FlyResourceV1Schema, nativeOperation: FlyNativeOperationV1Schema });
function nativeFailure(code: string, nativeCause?: MachineProvisionerNativeCauseV1) {
  return new PluginError({ code, ...(nativeCause ? { details: { nativeCause } } : {}) });
}
function controlFailure(result: Readonly<{ kind?: string; reason?: string; nativeCause?: MachineProvisionerNativeCauseV1 }>, fallback: string): MachineProvisionerPowerResultV1 {
  return { kind: result.kind === 'refused' ? 'refused' : 'unknown', code: result.reason ?? fallback,
    ...(result.nativeCause ? { nativeCause: result.nativeCause } : {}) };
}
function configurationLabel(id: keyof typeof FLY_CONFIGURATION_LABELS.en) {
  return { key: `machineFly.configure.${id}`, fallback: FLY_CONFIGURATION_LABELS.en[id] };
}
const optionsInputHints: NonNullable<ActionContribution['inputHints']> = { fields: [
  { path: 'app.ownership', title: configurationLabel('appOwnership'), widget: 'select', required: true,
    options: [{ value: 'created', label: configurationLabel('createApp') }, { value: 'existing', label: configurationLabel('existingApp') }] },
  { path: 'app.name', title: configurationLabel('appName'), widget: 'text', required: true },
  { path: 'app.organizationSlug', title: configurationLabel('organization'), widget: 'text', required: true,
    description: configurationLabel('organizationDescription'), visibleWhen: { op: 'eq', path: 'app.ownership', value: 'created' } },
  { path: 'region', title: configurationLabel('region'), widget: 'text', required: true },
  { path: 'imageReference', title: configurationLabel('image'), widget: 'text', placeholder: FLY_DEFAULT_IMAGE,
    description: configurationLabel('imageDescription') },
  { path: 'guest.cpuKind', title: configurationLabel('cpuKind'), widget: 'select', required: true,
    options: [{ value: 'shared', label: configurationLabel('shared') }, { value: 'performance', label: configurationLabel('performance') }] },
  { path: 'guest.cpus', role: 'cpu', title: configurationLabel('cpus'), widget: 'integer', required: true },
  { path: 'guest.memoryMb', title: configurationLabel('memory'), widget: 'integer', required: true },
  { path: 'volume.kind', title: configurationLabel('volumeKind'), widget: 'select', required: true,
    options: [{ value: 'create', label: configurationLabel('createVolume') }, { value: 'attach', label: configurationLabel('attachVolume') }] },
  { path: 'volume.sizeGb', role: 'disk', title: configurationLabel('volumeSize'), widget: 'integer', required: true,
    visibleWhen: { op: 'eq', path: 'volume.kind', value: 'create' } },
  { path: 'volume.volumeId', title: configurationLabel('volumeId'), widget: 'text', required: true,
    visibleWhen: { op: 'eq', path: 'volume.kind', value: 'attach' } },
] };
// Published resource rates, before allowances; not a per-machine storage quote.
const billing = { location: 'cloud', stoppedBilling: 'not-billed', storageCharges: [
  { label: machinePresentationLabel('rootFilesystem'), amount: '0.15', currency: 'USD', unit: 'GB-month',
    source: 'https://docs.fly.io/about/pricing', observedAt: Date.UTC(2026, 9, 27) },
  { label: machinePresentationLabel('volumeStorage'), amount: '0.15', currency: 'USD', unit: 'GB-month',
    source: 'https://docs.fly.io/about/pricing', observedAt: Date.UTC(2026, 9, 27) },
  { label: machinePresentationLabel('snapshotStorage'), amount: '0.08', currency: 'USD', unit: 'GB-month',
    source: 'https://docs.fly.io/about/pricing', observedAt: Date.UTC(2026, 9, 27) },
] } as const;
const defaults = { scopes: ['machine'], surfaces: ['cli', 'plugin'], hostAccess: ['native-api', ACCOUNT_PURPOSE],
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } } as const;
const runtime = (context: Parameters<typeof nativeFetch>[0], organizationSlug?: string) => createFlyNativeClient('host-bound', nativeFetch(context),
  { signal: context.signal, ...(organizationSlug === undefined ? {} : { organizationSlug }) });
async function organization(context: PluginAccountActionContext) {
  const material = await context.services.connectedAccounts.materialize(ACCOUNT_PURPOSE,
    { kind: 'environment', keys: ['FLY_ORGANIZATION'] }, { signal: context.signal });
  if (material.kind !== 'environment' || !material.env.FLY_ORGANIZATION) throw new Error('credential_unavailable');
  return material.env.FLY_ORGANIZATION;
}
export const MACHINE_PROVISIONER = {
  title: 'Fly Machines', icon: 'hard-drives', resourceKind: 'fly-machine', schemaVersion: 1,
  enrollmentRole: 'sandbox',
  kindTitle: machinePresentationLabel('kind'), description: machinePresentationLabel('description'),
  launchSchema: FlyLaunchV1Schema.jsonSchema, resourceSchema: FlyResourceV1Schema.jsonSchema, resourceIdPath: 'machineId',
  platforms: ['darwin', 'linux', 'win32'], prerequisites: [],
  // Required GraphQL POST preflight does not permit browser Authorization/Content-Type.
  browserReachable: false,
  billing, retention: { supportedIntents: ['start', 'stop', 'resume', 'suspend', 'delete'] },
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  reconciliation: { nativeOperationSchema: FlyNativeOperationV1Schema.jsonSchema, action: 'reconcile', cleanup: 'observe-cleanup' },
  preparation: { inputSchema: FlyPreparationInputSchema.jsonSchema, artifactSchema: FlyPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: FlyPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const PLUGIN = definePlugin({
  id: PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugin.machineFly.name', fallback: 'Fly Machines' },
  // The provider's own mark beside its name in Machines: Fly.io's mark from Simple Icons 13.21.0 (CC0-1.0), monochrome so the host draws it in ink.
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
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
  },
  description: { key: 'plugin.machineFly.description', fallback: 'Native Fly Machine control and private buffered bootstrap IO.' }, entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [
    { id: 'native-api', capability: 'network', reason: 'Operate exact reviewed Fly resources.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.machines.dev' }, { kind: 'fixedOrigin', origin: 'https://api.fly.io' },
        { kind: 'fixedOrigin', origin: 'https://registry.fly.io' }], methods: ['GET', 'POST', 'DELETE'] } },
    { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use only the captured Fly account and native organization.',
      scope: { serviceRefs: [ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders', 'environment'] } },
  ], optional: [] },
  connectedAccountDescriptors: { [ACCOUNT_ID]: {
    declaration: { title: 'Fly', ui: { category: 'cloud-machines' }, authentication: { account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{
      id: 'token', kind: 'manual', title: { key: 'bundledPlugins.shared.apiToken', fallback: 'API token' }, browserReachability: 'unreachable', outcomeReconciliation: 'none',
      setup: { url: 'https://docs.fly.io/security/tokens', createKeyTitle: { key: 'plugins.machineFly.text.readFlyIoTokenInstructions', fallback: 'Read Fly.io token instructions' },
        checklist: [{ key: 'plugins.machineFly.text.signInToFlyIoWithFly', fallback: 'Sign in to Fly.io with fly auth login.' }, { key: 'plugins.machineFly.text.runFlyTokensCreateOrgOrgYour', fallback: 'Run fly tokens create org --org YOUR_ORGANIZATION to create a token for the organization that will own your Machines.' }, { key: 'plugins.machineFly.text.pasteTheTokenHereAndEnterThe', fallback: 'Paste the token here and enter the same organization slug below.' }],
        shapeHint: { key: 'plugins.machineFly.text.useAnOrganizationTokenThatCanManage', fallback: 'Use an organization token that can manage apps and Machines.' } },
      credentialFieldKeys: { token: 'token' },
      credentialOrigin: 'authentication',
      directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
      fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiToken', fallback: 'API token' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [
        { id: 'organizationSlug', title: { key: 'plugins.machineFly.text.organization', fallback: 'Organization' }, schema: { type: 'string', minLength: 1 }, required: true, secret: false },
      ] },
    }] } }, runtime: connectedAccountRuntime, accountRuntime: flyAccountRuntime,
  } },
  machineProvisioners: { [PROVISIONER_ID]: MACHINE_PROVISIONER },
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
  actions: {
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.fly.actions.prepare-build', fallback: 'Build Fly prepared image' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineFly.text.buildThisFlyImageQuestion', fallback: 'Build this Fly image?' }, body: { key: 'plugins.machineFly.text.flyChargesApplyWhileTheCleanBuilder', fallback: 'Fly charges apply while the clean builder runs. See https://fly.io/docs/about/pricing/ for current prices.' } },
      inputSchema: PREPARATION_SCHEMAS.buildInput, resultSchema: PREPARATION_SCHEMAS.buildResult,
      async run(input, context) {
        const client = createFlyPreparationClient(nativeFetch(context), await organization(context), context.signal);
        const material = await context.services.connectedAccounts.materialize(ACCOUNT_PURPOSE,
          { kind: 'environment', keys: ['FLY_REGISTRY_TOKEN'] }, { signal: context.signal });
        if (material.kind !== 'environment' || !material.env.FLY_REGISTRY_TOKEN) throw new PluginError({ code: 'credential_unavailable' });
        return client.build(input, material.env.FLY_REGISTRY_TOKEN);
      } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.fly.actions.prepare-inspect', fallback: 'Inspect Fly prepared image' }, dangerLevel: 'safe',
      inputSchema: PREPARATION_SCHEMAS.inspectInput, resultSchema: PREPARATION_SCHEMAS.inspectResult,
      async run(input, context) {
        return createFlyPreparationClient(nativeFetch(context), await organization(context), context.signal)
          .inspect('nativeOperation' in input ? { nativeOperation: input.nativeOperation.value } : input);
      } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.fly.actions.prepare-destroy', fallback: 'Delete Fly prepared image' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineFly.text.deleteThisFlyPreparedImageQuestion', fallback: 'Delete this Fly prepared image?' }, body: { key: 'plugins.machineFly.text.thisRemovesTheOwnedBuilderAndThe', fallback: 'This removes the owned builder and the prepared image registry app.' } },
      inputSchema: PREPARATION_SCHEMAS.destroyInput, resultSchema: PREPARATION_SCHEMAS.destroyResult,
      async run(input, context) {
        return createFlyPreparationClient(nativeFetch(context), await organization(context), context.signal).destroy({
          ...(input.artifact === undefined ? {} : { artifact: input.artifact.value }),
          ...(input.nativeOperation === undefined ? {} : { nativeOperation: input.nativeOperation.value }),
        });
      } },
    check: { ...defaults, title: { key: 'plugins.machine.fly.actions.check', fallback: 'Check Fly API access' }, dangerLevel: 'safe',
      inputSchema: ROLE_SCHEMAS.checkInput, resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) {
        return machineCheckPresentation(await runtime(context).check({ organizationSlug: await organization(context) }));
      },
    },
    options: { ...defaults, readsAccountContent: true, title: { key: 'plugins.machine.fly.actions.options', fallback: 'Discover Fly options' }, dangerLevel: 'safe',
      inputSchema: FlyLaunchQueryV1Schema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: optionsInputHints,
      async run(input, context) {
        const organizationSlug = await organization(context);
        const facts = await runtime(context).options({ organizationSlug, includeVolumes: input.volume?.kind === 'attach',
          ...(input.app?.ownership === 'existing' ? { appName: input.app.name } : input.appName ? { appName: input.appName } : {}) });
        if (facts.kind !== 'available') return projectMachineProvisionerOptionsFailure(
          readMachineProvisionerCredentialRefusal(facts.status), facts.nativeCause);
        const emptyDimensions = { size: [], image: [], location: [], network: [], duration: [] };
        const selected = resolveFlyLaunchQueryCandidate(input);
        if (selected.success) {
          const launch = selected.data;
          const size = { id: `${launch.guest.cpuKind}/${launch.guest.cpus}/${launch.guest.memoryMb}`, title: machinePresentationLabel('customSize'),
            cpuCores: launch.guest.cpus, memoryBytes: launch.guest.memoryMb * 1024 * 1024,
            ...(launch.volume.kind === 'create' ? { diskBytes: launch.volume.sizeGb * 1024 * 1024 * 1024 } : {}) };
          const image = { id: launch.imageReference ?? FLY_DEFAULT_IMAGE, title: launch.imageReference ?? 'Ubuntu 24.04' };
          const location = { id: launch.region, title: facts.regions.find(region => region.code === launch.region)?.name ?? launch.region };
          return { base: { launch, guestPlatform: 'linux' as const, available: isLaunchAvailable(launch, facts, organizationSlug) }, dimensions: { ...emptyDimensions,
            size: [{ id: size.id, title: size.title, assignments: [], nativeFacts: { size } }],
            image: [{ id: image.id, title: image.title, guestPlatform: 'linux' as const, assignments: [{ path: 'imageReference', value: image.id }], nativeFacts: { image,
              preparationGuest: { target: { os: 'linux' as const, arch: 'x64' as const }, remoteHomeDir: FLY_PREPARATION_HOME } } }],
            location: [{ id: location.id, title: location.title, assignments: [], nativeFacts: { location } }],
          } };
        }
        // App and volume remain explicit form inputs, qualified again by acquire.
        // These catalog facts cannot complete an unreviewed form on their own.
        return { dimensions: { ...emptyDimensions,
          image: [{ id: FLY_DEFAULT_IMAGE, title: 'Ubuntu 24.04', guestPlatform: 'linux' as const, assignments: [{ path: 'imageReference', value: FLY_DEFAULT_IMAGE }],
            nativeFacts: { image: { id: FLY_DEFAULT_IMAGE, title: 'Ubuntu 24.04' },
              preparationGuest: { target: { os: 'linux' as const, arch: 'x64' as const }, remoteHomeDir: FLY_PREPARATION_HOME } } }],
          location: facts.regions.map(region => ({ id: region.code, title: region.name, available: !region.deprecated,
            assignments: [{ path: 'region', value: region.code }], nativeFacts: { location: { id: region.code, title: region.name } } })),
          size: facts.sizes.flatMap(size => {
            const cpuKind = (['shared', 'performance'] as const).find(kind => flyGuestSizeName(kind, size.cpuCores) === size.name);
            if (!cpuKind) return [];
            return [{ id: size.name, title: `${size.name} · ${size.cpuCores} CPU · ${size.memoryMb} MB`,
              assignments: [
                { path: 'guest.cpuKind', value: cpuKind },
                { path: 'guest.cpus', value: size.cpuCores },
                // The preset's default steps in unless this size also offers the memory already chosen.
                ...(input.guest?.memoryMb === undefined || !offersFlyMemory(size, cpuKind, input.guest.memoryMb) ? [{ path: 'guest.memoryMb', value: size.memoryMb }] : []),
              ],
              nativeFacts: { size: { id: size.name, title: size.name, cpuCores: size.cpuCores, memoryBytes: size.memoryMb * 1024 * 1024 } } }];
          }),
        } };
      },
    },
    acquire: { ...defaults, title: { key: 'plugins.machine.fly.actions.acquire', fallback: 'Acquire Fly Machine' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineFly.text.createThisFlyMachineQuestion', fallback: 'Create this Fly Machine?' }, body: { key: 'plugins.machineFly.text.thisCreatesTheReviewedPaidMachineAnd', fallback: 'This creates the reviewed paid Machine and any selected owned app or volume.' } },
      inputSchema: ROLE_SCHEMAS.acquireInput, resultSchema: reconciliation.result,
      async run(input, context) {
        if (!input.managedId) return { kind: 'rejected', code: 'invalid_request' };
        const organizationSlug = await organization(context);
        const result = await runtime(context, organizationSlug)
          .acquire({ launch: input.launch, requestId: input.managedId, boot: FLY_GUEST_BOOT });
        if (result.kind === 'rejected') return { kind: 'rejected',
          code: result.reason === 'credential_unavailable' ? result.reason : result.reason === 'provider-unavailable' ? 'provider_unavailable' : 'invalid_request',
          ...(result.nativeCause ? { nativeCause: result.nativeCause } : {}) };
        if (result.kind === 'refused') return { kind: 'rejected',
          code: result.reason === 'volume-unavailable' ? 'invalid_request' : 'provider_unavailable',
          ...(result.nativeCause ? { nativeCause: result.nativeCause } : {}) };
        const reference = { contributionRef: { pluginId: PLUGIN_ID, localId: PROVISIONER_ID }, schemaVersion: 1 };
        return result.kind === 'bound' ? { kind: 'bound', resource: { ...reference, value: result.resource, origin: 'created' as const } }
          : { kind: 'pending', nativeOperationRef: { ...reference, value: { operation: result.operation, launch: input.launch } },
            ...(result.nativeCause ? { nativeCause: result.nativeCause } : {}) };
      },
    },
    reconcile: { ...defaults, title: { key: 'plugins.machine.fly.actions.reconcile', fallback: 'Recover exact Fly acquisition' }, dangerLevel: 'safe',
      inputSchema: reconciliation.input, resultSchema: reconciliation.result,
      async run(input, context) {
        let native: { operation: FlyAcquireOperationV1; launch: FlyLaunchV1 };
        if ('nativeOperation' in input) {
          if ('machineId' in input.nativeOperation) return { kind: 'bound', resource: { origin: 'created' as const,
            contributionRef: { pluginId: PLUGIN_ID, localId: PROVISIONER_ID }, schemaVersion: 1, value: input.nativeOperation,
          } };
          native = input.nativeOperation;
        }
        else {
          const { launch, managedId } = input.correlation;
          // Acquire marks what it makes with the managed row id, independently of
          // the outer Action request. An existing attachment is never owned.
          const app = { name: launch.app.name, ownership: launch.app.ownership === 'existing' ? 'existing' as const : 'unknown' as const };
          const operation: FlyAcquireOperationV1 = launch.volume.kind === 'attach'
            ? { app, volume: { id: launch.volume.volumeId, ownership: 'attached' }, requestId: managedId, phase: 'machine' }
            : { app, requestId: managedId, phase: launch.app.ownership === 'existing' ? 'volume' : 'app' };
          native = { operation, launch };
        }
        const { operation, launch } = native;
        const result = await runtime(context).recover(operation, launch, FLY_GUEST_BOOT);
        const reference = { contributionRef: { pluginId: PLUGIN_ID, localId: PROVISIONER_ID }, schemaVersion: 1 };
        return result.kind === 'bound' ? { kind: 'bound', resource: { ...reference, value: result.resource, origin: 'created' as const } }
          : { kind: 'pending', nativeOperationRef: { ...reference, value: { operation: 'operation' in result ? result.operation : operation, launch } },
            ...(result.nativeCause ? { nativeCause: result.nativeCause } : {}) };
      },
    },
    bootstrap: { ...defaults, title: { key: 'plugins.machine.fly.actions.bootstrap', fallback: 'Resolve private Fly bootstrap' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.machineFly.text.prepareThisFlyMachineForHappierQuestion', fallback: 'Prepare this Fly Machine for Happier?' }, body: { key: 'plugins.machineFly.text.allowHappierToUseThePrivateNative', fallback: 'Allow Happier to use the private native transport for the exact managed Machine.' } },
      inputSchema: ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) {
        const observed = await runtime(context).inspect(input.resource);
        if (observed.kind !== 'present' && observed.kind !== 'absent') throw nativeFailure('provider_unavailable', observed.nativeCause);
        if (observed.kind === 'present' && ['created', 'starting'].includes(observed.state)) throw nativeFailure('native_not_ready');
        if (observed.kind !== 'present' || !['started', 'stopped'].includes(observed.state)
          || observed.volumeMountPath !== FLY_GUEST_BOOT.homeDir) throw new Error('provider_unavailable');
        return { kind: 'native', transport: { contributionRef: { pluginId: PLUGIN_ID, localId: PROVISIONER_ID }, schemaVersion: 1 },
          guestHome: { homeDir: FLY_GUEST_BOOT.homeDir, happyHomeDir: FLY_GUEST_BOOT.happyHomeDir, daemonStartup: 'native-process' } };
      },
    },
    inspect: { ...defaults, title: { key: 'plugins.machine.fly.actions.inspect', fallback: 'Inspect exact Fly Machine' }, dangerLevel: 'safe',
      inputSchema: ROLE_SCHEMAS.resourceInput, resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) {
        const observed = await runtime(context).inspect(input.resource);
        return observeMachineProvisionerNativeRead(context.invokedAtMs, {
          kind: observed.kind === 'present' || observed.kind === 'absent' ? observed.kind : 'unknown',
          ...(observed.kind !== 'present' && observed.kind !== 'absent' ? { reason: observed.reason === 'cleanup-unconfirmed' ? 'native_cleanup_incomplete' : observed.reason,
            ...(observed.nativeCause ? { nativeCause: observed.nativeCause } : {}) } : {}),
          ...(observed.kind === 'present' ? { power: observed.state === 'started' ? 'running' as const
            : observed.state === 'stopped' ? 'stopped' as const : observed.state === 'suspended' ? 'suspended' as const : 'unknown' as const,
            storage: observed.storage, billing, ...(observed.size ? { size: observed.size } : {}),
            ...(observed.autonomousPower ? { reason: 'native_autonomous_power' } : {}) } : {}) });
      },
    },
    power: { ...defaults, title: { key: 'plugins.machine.fly.actions.power', fallback: 'Change Fly Machine power' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineFly.text.changeThisFlyMachinesPowerQuestion', fallback: 'Change this Fly Machine’s power?' }, body: { key: 'plugins.machineFly.text.stoppingResetsTheRootFilesystemWhileKeeping', fallback: 'Stopping resets the root filesystem while keeping its volume. Resume may cold-start and lose running memory.' } },
      inputSchema: ROLE_SCHEMAS.powerInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) {
        if (input.intent !== 'start' && input.intent !== 'stop' && input.intent !== 'suspend' && input.intent !== 'resume') return { kind: 'refused', code: 'native_unsupported_intent' };
        const observed = await runtime(context).power(input.resource, input.intent);
        const expected = input.intent === 'start' || input.intent === 'resume' ? 'started' : input.intent === 'stop' ? 'stopped' : 'suspended';
        return observed.kind === 'present' && observed.state === expected ? { kind: 'confirmed' }
          : controlFailure(observed.kind === 'present' || observed.kind === 'absent' ? {} : observed, 'native_power_pending');
      },
    },
    destroy: { ...defaults, title: { key: 'plugins.machine.fly.actions.destroy', fallback: 'Delete exact Fly Machine and owned attachments' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineFly.text.deleteThisFlyMachineQuestion', fallback: 'Delete this Fly Machine?' }, body: { key: 'plugins.machineFly.text.thisPermanentlyDeletesTheExactMachineAnd', fallback: 'This permanently deletes the exact Machine and its owned volume and app. Pre-existing attached resources are retained.' } },
      inputSchema: reconciliation.destroyInput, resultSchema: reconciliation.destroyResult,
      async run(input, context) {
        const resource = 'resource' in input ? input.resource : 'machineId' in input.nativeOperation ? input.nativeOperation : undefined;
        const continuing = !('resource' in input);
        let result: FlyCleanup, retained: FlyResourceV1 | { operation: FlyAcquireOperationV1; launch: FlyLaunchV1 };
        if (resource) { result = await runtime(context).destroy(resource, continuing); retained = resource; }
        else if ('nativeOperation' in input && 'operation' in input.nativeOperation) {
          const { operation, launch } = input.nativeOperation;
          result = await runtime(context, launch.app.organizationSlug).destroyPending(operation);
          retained = result.resource ?? { operation: result.operation ?? operation, launch };
        }
        else return { kind: 'refused', code: 'native_cleanup_unavailable' };
        if (result.kind === 'pending') {
          return { kind: 'accepted', nativeOperationRef: {
            contributionRef: { pluginId: PLUGIN_ID, localId: PROVISIONER_ID }, schemaVersion: 1,
            value: retained,
          } };
        }
        return result.complete ? { kind: 'confirmed' } : controlFailure(result, 'native_cleanup_incomplete'); },
    },
    'observe-cleanup': { ...defaults, title: { key: 'plugins.machine.fly.actions.observe-cleanup', fallback: 'Observe exact pending Fly cleanup' }, dangerLevel: 'safe',
      inputSchema: reconciliation.cleanupInput, resultSchema: reconciliation.cleanupResult,
      async run(input, context) {
        const result = 'machineId' in input.nativeOperation
          ? await runtime(context).inspectCleanup(input.nativeOperation)
          : await runtime(context).inspectPendingCleanup(input.nativeOperation.operation);
        if (result.nativeCause) throw nativeFailure(result.reason ?? 'native_cleanup_unconfirmed', result.nativeCause);
        return result.complete ? { kind: 'confirmed' } : result.retryable ? { kind: 'retryable' }
          : { kind: 'unknown', code: result.reason ?? 'native_cleanup_unconfirmed' };
      },
    },
    exec: { ...defaults, title: { key: 'plugins.machine.fly.actions.exec', fallback: 'Execute private Fly bootstrap IO' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.machineFly.text.runHappierSetupInThisFlyMachineQuestion', fallback: 'Run Happier setup in this Fly Machine?' }, body: { key: 'plugins.machineFly.text.thisRunsTheAdmittedSetupCommandInside', fallback: 'This runs the admitted setup command inside the exact managed Machine.' } },
      inputSchema: ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) {
        if (input.processConfig) {
          if (input.inputBase64 !== undefined) throw new Error('invalid_request');
          const configured = await runtime(context).configureProcess(input.resource, {
            command: [...input.argv], environment: input.processConfig.environment,
          });
          if (configured.kind !== 'configured' || context.signal.aborted) throw nativeFailure('native_boot_unconfirmed',
            'nativeCause' in configured ? configured.nativeCause : undefined);
          return { kind: 'process-configured' };
        }
        // Fly accepts a JSON UTF-8 stdin string. Refuse unrepresentable bytes
        // rather than silently replacing them; putFile preserves arbitrary bytes.
        const stdin = input.inputBase64 === undefined ? undefined : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decodeBase64(input.inputBase64));
        // flyctl v0.3.214 internal/command/machine/exec.go declares the native
        // integer timeout in seconds. Round upward before the native client applies Fly's ceiling.
        const result = await runtime(context).exec(input.resource, { command: [...input.argv], ...(stdin === undefined ? {} : { stdin }),
          ...(input.timeoutMs == null || input.timeoutMs === 0 ? {} : { timeout: Math.ceil(input.timeoutMs / 1000) }) });
        if (result.kind !== 'completed') throw nativeFailure('provider_unavailable', 'nativeCause' in result ? result.nativeCause : undefined);
        return { termination: { observed: result.exitSignal ? { kind: 'signal' as const, signal: String(result.exitSignal) }
          : { kind: 'exit' as const, exitCode: result.exitCode }, requestedBy: { kind: context.signal.aborted ? 'abort' as const : 'none' as const } },
          stdoutBase64: encodeBase64(new TextEncoder().encode(result.stdout)), stderrBase64: encodeBase64(new TextEncoder().encode(result.stderr)),
          stdoutTruncated: false, stderrTruncated: false };
      },
    },
    'put-file': { ...defaults, title: { key: 'plugins.machine.fly.actions.put-file', fallback: 'Write private Fly bootstrap file' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.machineFly.text.writeThisFlyMachinesSetupFileQuestion', fallback: 'Write this Fly Machine’s setup file?' }, body: { key: 'plugins.machineFly.text.thisWritesThePrivateSetupPayloadTo', fallback: 'This writes the private setup payload to its reviewed path inside the exact managed Machine.' } },
      inputSchema: ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) {
        const result = await runtime(context).putFile(input.resource, { guestPath: input.guestPath, bytesBase64: input.bytesBase64, ...(input.mode === undefined ? {} : { mode: input.mode }) });
        return result.kind === 'written' && !context.signal.aborted ? { kind: 'confirmed' }
          : controlFailure(result.kind === 'written' || result.kind === 'absent' ? {} : result, 'native_write_unconfirmed');
      },
    },
  },
});
export const PLUGIN_MANIFEST = PLUGIN.manifest;
export const activateAccount = (api: Parameters<typeof PLUGIN.activateAccount>[0]) =>
  PLUGIN.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
