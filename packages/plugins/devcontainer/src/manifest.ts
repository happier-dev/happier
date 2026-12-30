import { readManagedDependencyExecutable, projectUnavailableManagedDependency } from '@happier-dev/plugin-sdk/managed-services';
import { Buffer } from 'node:buffer';
import { platform } from 'node:os';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import { defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import {
  defineMachineProvisionerSchemas, defineMachineProvisionerReconciliationSchemas, defineMachineProvisionerPreparationSchemas, MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema,
  MachineProvisionerNativeExecResultV1Schema, MachineProvisionerNativeStreamResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema,
  MachineProvisionerOptionsResultV1Schema,
  MachineProvisionerResizeResultV1Schema, disposeMachineProvisionerProcess,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import type { MachineProvisionerAuthorDefinitionV1, MachineProvisionerCheckResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { createDevcontainerProvider, DEVCONTAINER_PLUGIN_ID, DEVCONTAINER_PROVISIONER_ID } from './machine/provider.js';
import { DevcontainerResourceSchema, DevcontainerReviewQuerySchema, DevcontainerNativeOperationSchema, DevcontainerRuntimeSchema, DEVCONTAINER_EFFECT_REVIEW_REQUIREMENT } from './machine/schemas.js';
import { DevcontainerConfigUnreadable, DevcontainerReviewRefusal } from './machine/configuration.js';
import { readDevcontainerEffectReview, readDevcontainerNativeEnvironment } from './machine/effectReview.js';
import { RuntimeRepairInputSchema, runtimeRepairSources, installContainerRuntime, type RuntimeRepairInput } from './machine/runtimeRepair.js';
import { createDevcontainerPreparation, devcontainerPreparationOperation, resolveDevcontainerPreparationInput, DevcontainerPreparationInputSchema, DevcontainerPreparedImageSchema, DevcontainerPreparationOperationSchema } from './machine/preparation.js';

export const DEVCONTAINER_ROLE_SCHEMAS = defineMachineProvisionerSchemas({ launch: DevcontainerReviewQuerySchema, resource: DevcontainerResourceSchema });
export const DEVCONTAINER_RECONCILIATION_SCHEMAS = defineMachineProvisionerReconciliationSchemas({ launch: DevcontainerReviewQuerySchema, resource: DevcontainerResourceSchema,
  nativeOperation: DevcontainerNativeOperationSchema });
const preparationSchemas = defineMachineProvisionerPreparationSchemas({ input: DevcontainerPreparationInputSchema, launch: DevcontainerReviewQuerySchema,
  artifact: DevcontainerPreparedImageSchema, nativeOperation: DevcontainerPreparationOperationSchema });
const processAccess = 'devcontainer-process';
const devcontainerDependencyId = 'devcontainer-cli';
const defaults = { scopes: ['machine'], surfaces: ['cli', 'plugin'], hostAccess: [processAccess] } as const;
function code(error: unknown) { return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'provider_unavailable'; }
type NativeSelection = Readonly<{ runtime?: 'docker' | 'podman'; configPath?: string; configuration?: { kind: string } }>;
class DependencyUnavailable extends Error {
  readonly code = 'provider_unavailable';
  constructor(readonly dependencyId: 'docker' | 'podman' | 'devcontainer-cli', readonly missing: boolean) { super('Container prerequisite unavailable'); }
}
function unavailable(error: unknown): MachineProvisionerCheckResultV1 {
  const failure = { available: false, code: code(error) };
  if (!(error instanceof DependencyUnavailable) || !error.missing) return failure;
  const runtime = error.dependencyId === devcontainerDependencyId ? undefined : error.dependencyId;
  const recipeRepair = runtime !== undefined && platform() === 'linux';
  return { ...failure, prerequisites: [projectUnavailableManagedDependency({ pluginId: DEVCONTAINER_PLUGIN_ID, localId: error.dependencyId }, {
    ...(recipeRepair ? { setupSources: runtimeRepairSources({ runtime }) } : {}),
    repairAction: { action: { pluginId: DEVCONTAINER_PLUGIN_ID,
      localId: runtime === undefined ? 'install-cli' : recipeRepair ? 'install-runtime' : 'runtime-install-docs' },
      input: runtime === undefined || recipeRepair && runtime === 'docker' ? {} : { runtime } },
  })] };
}
async function provider(context: PluginInvocationContext, selection?: NativeSelection) {
  return createDevcontainerProvider(await nativeTools(context, selection));
}
async function preparation(context: PluginInvocationContext, runtime?: 'docker' | 'podman') {
  return createDevcontainerPreparation(await nativeTools(context, { runtime }));
}
async function nativeTools(context: PluginInvocationContext, selection?: NativeSelection) {
  const executable = async (id: 'docker' | 'podman' | 'devcontainer-cli') => {
    const status = await readManagedDependencyExecutable(context.services.managedServices.dependencies, id, context.signal);
    if (status.state !== 'ready') throw new DependencyUnavailable(id, status.state === 'missing');
    return status.executable;
  };
  const docker = await executable(selection?.runtime ?? 'docker');
  const advanced = selection && selection.configuration?.kind !== 'image' && (selection.configuration || selection.configPath !== undefined);
  const devcontainer = advanced ? await executable(devcontainerDependencyId) : undefined;
  return { exec: context.services.exec, docker,
    ...(devcontainer ? { devcontainer } : {}), signal: context.signal, observedAt: context.invokedAtMs,
    environment: readDevcontainerNativeEnvironment() };
}
function bytes(value: string) {
  return Buffer.from(value, 'base64');
}
export const DEVCONTAINER_MACHINE_PROVISIONER = {
  title: { key: 'plugins.devcontainer.text.dockerContainer', fallback: 'Docker container' }, icon: 'cube', resourceKind: 'devcontainer', schemaVersion: 1,
  nestedChild: true,
  description: { key: 'plugins.devcontainer.text.containersFromYourChosenImage', fallback: 'Containers from your chosen image' },
  enrollmentRole: 'sandbox',
  launchSchema: DevcontainerReviewQuerySchema.jsonSchema, resourceSchema: DevcontainerResourceSchema.jsonSchema,
  resourceIdentityPath: 'containerId',
  platforms: ['darwin', 'linux', 'win32'],
  // Arbitrary images and authored devcontainers do not guarantee the kernel
  // privileges needed by an Agent's nested native sandbox.
  sessionPlacement: { kind: 'controller-local', supportsAgentNativeSandbox: false },
  effectReview: DEVCONTAINER_EFFECT_REVIEW_REQUIREMENT,
  prerequisites: [],
  billing: { location: 'local', stoppedBilling: 'not-billed' },
  // Its workspace is a named volume or a folder of the controller, and Delete removes the container only.
  retention: { supportedIntents: ['start', 'stop', 'delete', 'rebuild'], deleteKeepsWorkspace: true },
  resize: { cpuCores: { kind: 'supported', requiresRestart: false, changes: 'any' },
    memoryBytes: { kind: 'supported', requiresRestart: false, changes: 'any' },
    diskBytes: { kind: 'unsupported', code: 'container_disk_resize_unsupported' } },
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy', rebuild: 'rebuild', resize: 'resize' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file', stream: 'stream' },
  reconciliation: { nativeOperationSchema: DevcontainerNativeOperationSchema.jsonSchema, action: 'reconcile', cleanup: 'observe-cleanup' },
  preparation: { inputSchema: DevcontainerPreparationInputSchema.jsonSchema, artifactSchema: DevcontainerPreparedImageSchema.jsonSchema,
    nativeOperationSchema: DevcontainerPreparationOperationSchema.jsonSchema,
    artifactLaunchPath: 'launch',
    actions: { build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const DEVCONTAINER_PLUGIN = definePlugin({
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
    'i18n-en': { kind: 'asset', path: 'src/i18n/en.json', contentType: 'application/json' },
    'i18n-de': { kind: 'asset', path: 'src/i18n/de.json', contentType: 'application/json' },
    'i18n-es': { kind: 'asset', path: 'src/i18n/es.json', contentType: 'application/json' },
    'i18n-fr': { kind: 'asset', path: 'src/i18n/fr.json', contentType: 'application/json' },
    'i18n-it': { kind: 'asset', path: 'src/i18n/it.json', contentType: 'application/json' },
    'i18n-pt': { kind: 'asset', path: 'src/i18n/pt.json', contentType: 'application/json' },
    'i18n-ca': { kind: 'asset', path: 'src/i18n/ca.json', contentType: 'application/json' },
    'i18n-ru': { kind: 'asset', path: 'src/i18n/ru.json', contentType: 'application/json' },
    'i18n-pl': { kind: 'asset', path: 'src/i18n/pl.json', contentType: 'application/json' },
    'i18n-ja': { kind: 'asset', path: 'src/i18n/ja.json', contentType: 'application/json' },
    'i18n-zh-hans': { kind: 'asset', path: 'src/i18n/zh-Hans.json', contentType: 'application/json' },
    'i18n-zh-hant': { kind: 'asset', path: 'src/i18n/zh-Hant.json', contentType: 'application/json' },
  },
  id: DEVCONTAINER_PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugin.devcontainer.name', fallback: 'Docker container Machines' } satisfies PluginLocalizedStringV2,
  description: { key: 'plugin.devcontainer.description', fallback: 'Ordinary managed children on their physical Docker controller.' }, entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [{ id: processAccess, capability: 'process', reason: 'Realize and manage the reviewed Devcontainer on this controller.',
    scope: { executables: [{ kind: 'managedDependency', id: 'docker' }, { kind: 'managedDependency', id: 'podman' }, { kind: 'managedDependency', id: devcontainerDependencyId }] } }], optional: [] },
  managedDependencies: {
    docker: { id: 'docker', title: 'Docker', executable: 'docker', sources: [{ kind: 'system', executableNames: ['docker'], versionArguments: ['--version'] }] },
    podman: { id: 'podman', title: 'Podman', executable: 'podman', sources: [{ kind: 'system', executableNames: ['podman'], versionArguments: ['--version'] }] },
    [devcontainerDependencyId]: { id: devcontainerDependencyId, title: 'Dev Containers CLI', executable: 'devcontainer',
      sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.devcontainer-cli', packageName: '@devcontainers/cli', version: 'latest' }] },
  },
  machineProvisioners: { [DEVCONTAINER_PROVISIONER_ID]: DEVCONTAINER_MACHINE_PROVISIONER },
  actions: {
    'prepare-build': { ...defaults, title: { key: 'plugins.devcontainer.actions.prepare-build', fallback: 'Prepare container image' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.buildThisPreparedContainerImageQuestion', fallback: 'Build this prepared container image?' } },
      inputSchema: preparationSchemas.buildInput, resultSchema: preparationSchemas.buildResult,
      async run(input, context) {
        try {
          const resolved = resolveDevcontainerPreparationInput(input.input);
          return await (await preparation(context, resolved.launch.runtime)).build(input.operationId, resolved);
        }
        catch (error) { return { kind: 'refused' as const, code: code(error) }; }
      } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.devcontainer.actions.prepare-inspect', fallback: 'Inspect prepared container image' }, dangerLevel: 'safe',
      inputSchema: preparationSchemas.inspectInput, resultSchema: preparationSchemas.inspectResult,
      async run(input, context) {
        const operation = 'nativeOperation' in input ? input.nativeOperation.value
          : devcontainerPreparationOperation(input.operationId, { launch: input.launch });
        let observed;
        try { observed = await (await preparation(context, operation.runtime)).inspect(operation); }
        catch (error) { return { kind: 'unknown' as const, code: code(error), nativeOperationRef: {
          contributionRef: { pluginId: DEVCONTAINER_PLUGIN_ID, localId: DEVCONTAINER_PROVISIONER_ID }, schemaVersion: 1, value: operation,
        } }; }
        if (observed.kind === 'refused') throw new PluginError({ code: observed.code });
        return observed;
      } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.devcontainer.actions.prepare-destroy', fallback: 'Delete owned prepared container image' }, dangerLevel: 'destructive',
      confirmation: { title: { key: 'plugins.devcontainer.text.deleteThisPreparedContainerImageQuestion', fallback: 'Delete this prepared container image?' } },
      inputSchema: preparationSchemas.destroyInput, resultSchema: preparationSchemas.destroyResult,
      async run(input, context) {
        const reference = input.artifact ?? input.nativeOperation!;
        try { return await (await preparation(context, reference.value.runtime)).destroy(reference.value); }
        catch (error) { return { kind: 'unknown' as const, code: code(error), nativeOperationRef: reference }; }
      } },
    'install-runtime': { changesAccount: true, title: { key: 'plugins.devcontainer.actions.install-runtime', fallback: 'Install container runtime' }, scopes: ['machine'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      execution: { target: 'daemon' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.installTheContainerRuntimeOnThisComputerQuestion', fallback: 'Install the container runtime on this computer?' }, confirmLabel: { key: 'bundledPlugins.shared.install', fallback: 'Install' } },
      inputSchema: RuntimeRepairInputSchema, resultSchema: defineProtocolJsonValue(),
      async run(input, context) {
        // The host validates this JSON input against the recipe-owned mode schema.
        return installContainerRuntime(context, input as RuntimeRepairInput);
      } },
    'runtime-install-docs': { title: { key: 'plugins.devcontainer.actions.runtime-install-docs', fallback: 'Install a container runtime' }, surfaces: ['ui', 'agent', 'plugin'], dangerLevel: 'safe',
      execution: { target: 'client', client: { artifactId: 'runtime-install', exportName: 'activate' }, platforms: ['web', 'ios', 'android'] },
      inputSchema: defineProtocolObject({ runtime: DevcontainerRuntimeSchema }, { policy: 'closed' }),
      resultSchema: defineProtocolLiteral(null) },
    'install-cli': { changesAccount: true, title: { key: 'plugins.devcontainer.actions.install-cli', fallback: 'Install Dev Containers CLI' }, scopes: ['machine'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.installDevContainersCliOnThisComputerQuestion', fallback: 'Install Dev Containers CLI on this computer?' }, confirmLabel: { key: 'bundledPlugins.shared.install', fallback: 'Install' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.checkInput, resultSchema: defineProtocolLiteral(null),
      async run(_input, context) { await context.services.managedServices.dependencies.ensure(devcontainerDependencyId, { signal: context.signal }); return null; } },
    options: { ...defaults, title: { key: 'plugins.devcontainer.actions.options', fallback: 'Review Devcontainer effects' }, dangerLevel: 'safe',
      inputSchema: DevcontainerReviewQuerySchema, resultSchema: MachineProvisionerOptionsResultV1Schema,
      inputHints: { fields: [
        // The image is the one thing the form asks; everything else keeps a default and sits under Advanced.
        { path: 'configuration.image', title: { key: 'plugins.devcontainer.text.containerImage', fallback: 'Container image' }, widget: 'text', role: 'image', description: { key: 'plugins.devcontainer.text.anyImageThisComputerCanPullFor', fallback: 'Any image this computer can pull, for example node:24. Code steps in a Workflow need Node in the image.' },
          visibleWhen: { op: 'eq', path: 'configuration.kind', value: 'image' }, requiredWhen: { op: 'eq', path: 'configuration.kind', value: 'image' } },
        { path: 'configuration.setupScript', title: { key: 'plugins.devcontainer.text.containerScript', fallback: 'Container script' }, widget: 'textarea',
          description: { key: 'plugins.devcontainer.text.runsInsideTheContainerWhenItIs', fallback: 'Runs inside the container when it is created, before Happier joins.' }, visibleWhen: { op: 'eq', path: 'configuration.kind', value: 'image' } },
        { path: 'runtime', title: { key: 'plugins.devcontainer.text.containerRuntime', fallback: 'Container runtime' }, widget: 'select', defaultValue: 'docker', options: [
          { value: 'docker', label: 'Docker' }, { value: 'podman', label: 'Podman' },
        ] },
        { path: 'workspaceFolder', title: { key: 'plugins.devcontainer.text.configurationFolderOnThisComputer', fallback: 'Configuration folder on this computer' }, widget: 'text',
          description: { key: 'plugins.devcontainer.text.containsTheConfigurationAndBuildSourcesProject', fallback: 'Contains the configuration and build sources. Project files are placed separately in the container.' },
          visibleWhen: { op: 'not', predicate: { op: 'eq', path: 'configuration.kind', value: 'image' } },
          requiredWhen: { op: 'not', predicate: { op: 'eq', path: 'configuration.kind', value: 'image' } } },
        { path: 'configuration.kind', title: { key: 'plugins.devcontainer.text.buildFrom', fallback: 'Build from' }, widget: 'select', defaultValue: 'image', options: [
          { value: 'image', label: { key: 'plugins.devcontainer.text.containerImage', fallback: 'Container image' } }, { value: 'file', label: { key: 'plugins.devcontainer.text.anExistingDevcontainerJson', fallback: 'An existing devcontainer.json' } }, { value: 'inline', label: { key: 'plugins.devcontainer.text.devcontainerJson', fallback: 'Devcontainer JSON' } },
        ] },
        { path: 'configPath', title: { key: 'plugins.devcontainer.text.devcontainerJsonPathOnThisComputer', fallback: 'devcontainer.json path on this computer' }, widget: 'text',
          visibleWhen: { op: 'or', any: [{ op: 'eq', path: 'configuration.kind', value: 'file' }, { op: 'not', predicate: { op: 'truthy', path: 'configuration.kind' } }] },
          requiredWhen: { op: 'or', any: [{ op: 'eq', path: 'configuration.kind', value: 'file' }, { op: 'not', predicate: { op: 'truthy', path: 'configuration.kind' } }] } },
        { path: 'configuration.config', title: { key: 'plugins.devcontainer.text.devcontainerConfiguration', fallback: 'Devcontainer configuration' }, description: { key: 'plugins.devcontainer.text.jsonOrJsoncRelativePathsResolveFrom', fallback: 'JSON or JSONC. Relative paths resolve from the workspace .devcontainer folder.' }, widget: 'textarea',
          visibleWhen: { op: 'eq', path: 'configuration.kind', value: 'inline' }, requiredWhen: { op: 'eq', path: 'configuration.kind', value: 'inline' } },
      ] },
      async run(input, context) {
        const dimensions = { size: [], image: [], location: [], network: [], duration: [] };
        try {
          const reviewed = await readDevcontainerEffectReview(await nativeTools(context, input), input);
          // An image launch names its image, the native fact a receipt and review say for a local machine.
          const image = input.configuration?.kind === 'image' ? input.configuration.image : undefined;
          return { base: { available: true, prerequisites: [], guestPlatform: 'linux' as const,
            launch: input, effectReview: reviewed.effectReview,
            ...(image ? { nativeFacts: { image: { id: image, title: image },
              ...('preparationGuest' in reviewed && reviewed.preparationGuest ? { preparationGuest: reviewed.preparationGuest } : {}) } } : {}) }, dimensions };
        } catch (error) {
          if (error instanceof DevcontainerConfigUnreadable || error instanceof DevcontainerReviewRefusal) {
            const fieldPath = error instanceof DevcontainerConfigUnreadable
              ? (input.configuration?.kind === 'inline' ? 'configuration.config' : 'configPath') : error.fieldPath;
            return { base: { launch: input, available: false, prerequisites: [], guestPlatform: 'linux' as const,
              unavailableReason: { code: error.code, status: error.message, ...(fieldPath ? { fieldPath } : {}) } }, dimensions };
          }
          if (code(error) === 'image_unavailable' && input.configuration?.kind === 'image') {
            return { base: { launch: input, available: false, prerequisites: [], guestPlatform: 'linux' as const,
              unavailableReason: { code: 'image_unavailable', fieldPath: 'configuration.image', status: { key: 'plugins.devcontainer.text.thisComputerCouldntGetThisImage',
                fallback: 'This computer couldn’t get this image. Check its name and tag, that Docker or Podman runs there, and its registry sign-in for a private image.' } } }, dimensions };
          }
          if (!(error instanceof DependencyUnavailable)) throw error;
          return { base: { launch: input, available: false,
            prerequisites: unavailable(error).prerequisites, guestPlatform: 'linux' as const,
            unavailableReason: { code: 'provider_unavailable', status: !error.missing ? 'Could not verify the container prerequisite.' : error.dependencyId === devcontainerDependencyId
              ? 'Install Dev Containers CLI to use a devcontainer.json configuration.'
              : `Install ${error.dependencyId === 'podman' ? 'Podman' : 'Docker'} on this computer.` } }, dimensions };
        }
      } },
    check: { ...defaults, title: { key: 'plugins.devcontainer.actions.check', fallback: 'Check Devcontainer availability' }, dangerLevel: 'safe', inputSchema: DEVCONTAINER_ROLE_SCHEMAS.checkInput,
      resultSchema: MachineProvisionerCheckResultV1Schema,
      async run(_input, context) {
        const checkRuntime = async (runtime: 'docker' | 'podman') => {
          try { return await (await provider(context, { runtime })).check(); }
          catch (error) { return unavailable(error); }
        };
        const docker = await checkRuntime('docker');
        if (docker.available) return docker;
        const podman = await checkRuntime('podman');
        return podman.available ? podman : docker;
      } },
    acquire: { ...defaults, title: { key: 'plugins.devcontainer.actions.acquire', fallback: 'Realize Devcontainer child' }, dangerLevel: 'writesLocal', inputSchema: DEVCONTAINER_ROLE_SCHEMAS.acquireInput,
      confirmation: { title: { key: 'plugins.devcontainer.text.createDevcontainer', fallback: 'Create Devcontainer' }, body: { key: 'plugins.devcontainer.text.runsTheReviewedHostAndChildSetup', fallback: 'Runs the reviewed host and child setup hooks on this controller.' }, confirmLabel: { key: 'bundledPlugins.shared.create', fallback: 'Create' } },
      resultSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.result,
      async run(input, context) { try {
        return await (await provider(context, input.launch)).acquire({ ...input.launch,
          ...(input.reviewedEffectDigest ? { reviewedEffectDigest: input.reviewedEffectDigest } : {}) }, input.managedId ?? '', input.guestHome);
      }
        catch (error) {
          if (error instanceof DependencyUnavailable) return { kind: 'rejected' as const, code: error.code };
          return { kind: 'unknown' as const, recovery: { reference: input.launch.configPath ?? input.managedId ?? '', reason: code(error) } };
        } } },
    bootstrap: { ...defaults, title: { key: 'plugins.devcontainer.actions.bootstrap', fallback: 'Resolve private child enrollment transport' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.prepareDevcontainerEnrollment', fallback: 'Prepare Devcontainer enrollment' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.bootstrapInput, resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      async run(input, context) { return (await provider(context, input.resource)).bootstrap(input.resource); } },
    inspect: { ...defaults, title: { key: 'plugins.devcontainer.actions.inspect', fallback: 'Inspect retained Devcontainer' }, dangerLevel: 'safe', inputSchema: DEVCONTAINER_ROLE_SCHEMAS.resourceInput,
      resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) { try { return await (await provider(context, input.resource)).inspect(input.resource); }
        catch (error) { return { observedAt: context.invokedAtMs, availability: 'unavailable' as const, reason: code(error) }; } } },
    resize: { ...defaults, title: { key: 'plugins.devcontainer.actions.resize', fallback: 'Resize container' }, dangerLevel: 'writesLocal', inputSchema: DEVCONTAINER_ROLE_SCHEMAS.resizeInput,
      confirmation: { title: { key: 'plugins.devcontainer.text.resizeThisContainerQuestion', fallback: 'Resize this container?' } }, resultSchema: MachineProvisionerResizeResultV1Schema,
      async run(input, context) {
        try { return await (await provider(context, { runtime: input.resource.runtime })).resize(input.resource, input.size); }
        catch (error) { return { kind: 'refused' as const, code: code(error) }; }
      } },
    power: { ...defaults, title: { key: 'plugins.devcontainer.actions.power', fallback: 'Change Devcontainer power' }, dangerLevel: 'writesLocal', inputSchema: DEVCONTAINER_ROLE_SCHEMAS.powerInput,
      confirmation: { title: { key: 'plugins.devcontainer.text.changeDevcontainerPower', fallback: 'Change Devcontainer power' } },
      resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) {
        if (input.intent !== 'start' && input.intent !== 'stop') return { kind: 'refused' as const, code: 'unsupported_intent' };
        try { return await (await provider(context, input.resource)).power(input.resource, input.intent); }
        catch (error) { return { kind: 'unknown' as const, code: code(error) }; }
      } },
    destroy: { ...defaults, title: { key: 'plugins.devcontainer.actions.destroy', fallback: 'Delete exact Devcontainer installation' }, dangerLevel: 'destructive',
      confirmation: { title: { key: 'plugins.devcontainer.text.deleteDevcontainer', fallback: 'Delete Devcontainer' }, body: { key: 'plugins.devcontainer.text.deletesThisContainerPreservingBindMountedSources', fallback: 'Deletes this container. Files in volumes or folders on the computer stay there. Files stored only in the container are lost.' }, confirmLabel: { key: 'bundledPlugins.shared.delete', fallback: 'Delete' } },
      inputSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.destroyInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) {
        const operation = 'resource' in input ? input.resource : input.nativeOperation;
        const selection = 'launch' in operation ? operation.launch : operation;
        try { return await (await provider(context, { runtime: selection.runtime })).destroy(operation); }
        catch (error) { return { kind: 'unknown' as const, code: code(error) }; } } },
    'observe-cleanup': { ...defaults, title: { key: 'plugins.devcontainer.actions.observe-cleanup', fallback: 'Observe Devcontainer deletion' }, dangerLevel: 'safe',
      inputSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.cleanupInput, resultSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.cleanupResult,
      async run(input, context) {
        const operation = input.nativeOperation;
        const selection = 'launch' in operation ? operation.launch : operation;
        try { return await (await provider(context, { runtime: selection.runtime })).observeCleanup(operation); }
        catch (error) { return { kind: 'unknown' as const, code: code(error) }; }
      } },
    rebuild: { ...defaults, title: { key: 'plugins.devcontainer.actions.rebuild', fallback: 'Rebuild exact Devcontainer installation' }, dangerLevel: 'destructive',
      confirmation: { title: { key: 'plugins.devcontainer.text.rebuildDevcontainer', fallback: 'Rebuild Devcontainer' }, body: { key: 'plugins.devcontainer.text.replacesThisContainerAndRunsTheReviewed', fallback: 'Replaces this container and runs the reviewed host and child setup hooks. Files in volumes or folders on the computer stay there. Files stored only in the container are lost.' }, confirmLabel: { key: 'plugins.devcontainer.text.rebuild', fallback: 'Rebuild' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.rebuildInput, resultSchema: DEVCONTAINER_ROLE_SCHEMAS.rebuildResult,
      async run(input, context) { return (await provider(context, input.resource)).rebuild(input.resource, input.reviewedEffectDigest, input.guestHome); } },
    reconcile: { ...defaults, title: { key: 'plugins.devcontainer.actions.reconcile', fallback: 'Observe Devcontainer replacement' }, dangerLevel: 'safe',
      inputSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.input, resultSchema: DEVCONTAINER_RECONCILIATION_SCHEMAS.result,
      async run(input, context) {
        if (!('nativeOperation' in input)) {
          try { return await (await provider(context, { runtime: input.correlation.launch.runtime })).reconcileAcquisition(input.correlation.managedId, input.correlation.launch.runtime); }
          catch (error) { return { kind: 'unknown' as const, recovery: { reference: input.correlation.managedId, reason: code(error) } }; }
        }
        const selection = 'launch' in input.nativeOperation ? input.nativeOperation.launch : input.nativeOperation;
        return (await provider(context, selection)).reconcile(input.nativeOperation); } },
    exec: { ...defaults, title: { key: 'plugins.devcontainer.actions.exec', fallback: 'Execute private child bootstrap IO' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.executeDevcontainerEnrollment', fallback: 'Execute Devcontainer enrollment' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.execInput, resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) {
        const result = await (await provider(context, input.resource)).exec(input.resource, input.argv,
          input.inputBase64 === undefined ? undefined : bytes(input.inputBase64));
        return { termination: result.termination, stdoutBase64: Buffer.from(result.stdout).toString('base64'),
          stderrBase64: Buffer.from(result.stderr).toString('base64'), stdoutTruncated: result.stdoutTruncated, stderrTruncated: result.stderrTruncated };
      } },
    stream: { ...defaults, title: { key: 'plugins.devcontainer.actions.stream', fallback: 'Open a private child channel' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.openADevcontainerChannel', fallback: 'Open a Devcontainer channel' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.streamInput, resultSchema: MachineProvisionerNativeStreamResultV1Schema,
      async run(input, context) {
        const channel = await (await provider(context, input.resource)).stream(input.resource, input.argv);
        try { return { termination: await channel.waitForExit() }; } finally { await disposeMachineProvisionerProcess(channel); }
      } },
    'put-file': { ...defaults, title: { key: 'plugins.devcontainer.actions.put-file', fallback: 'Write private child bootstrap payload' }, dangerLevel: 'writesLocal',
      confirmation: { title: { key: 'plugins.devcontainer.text.writeDevcontainerEnrollmentPayload', fallback: 'Write Devcontainer enrollment payload' } },
      inputSchema: DEVCONTAINER_ROLE_SCHEMAS.putFileInput, resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) { return (await provider(context, input.resource)).putFile(input.resource, input.guestPath, bytes(input.bytesBase64), input.mode); } },
  },
});
export const PLUGIN_MANIFEST = DEVCONTAINER_PLUGIN.manifest;
