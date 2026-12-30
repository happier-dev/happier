import {
  deploymentTargetRoleWithNativeSelectorV1,
  DeploymentTargetPreparationBaseV1ProtocolSchema,
  DeploymentTargetRoleInputProtocolSchemasV1,
  DeploymentTargetRoleResultV1ProtocolSchema,
  DeploymentTargetDataRemovalResultV1ProtocolSchema,
  DeploymentTargetTeardownVolumePreviewV1ProtocolSchema,
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { RAILWAY_PROJECT_KEY, RAILWAY_WORKSPACE_KEY, railwayWorkflowStatuses } from '@happier-dev/railway-api';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { connectionReference, inspect, previewDatabaseVolume, provision, removeDatabase, workflow } from './vendor.js';
import { ACCOUNT_PURPOSE, engines, exactSelectionSchema, nativeSelectorSchema, pluginId, railway, railwayServiceUrl, readFailure, selectedService, type Engine, type Scope } from './provider.js';

export const networkAccess = 'railway-api';
export const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;
export const text = { type: 'string', minLength: 1 } as const;
const base = DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema;
export const closed = (properties: Record<string, PluginJsonSchema>, required = Object.keys(properties)): PluginJsonSchema =>
  ({ type: 'object', properties, required, additionalProperties: false });

const railwayDeploymentPlugin = 'happier.deploy.railway';
const scope = { providerAccountId: text, railwayEnvironmentId: text, workspaceId: text };
const selection = { ...scope, serviceId: text };
const status = (...values: string[]): PluginJsonSchema => ({ type: 'string', enum: values });
const item = closed({ id: text, name: text });
const listResult = closed({ databases: { type: 'array', items: item }, nextCursor: text }, ['databases']);
const provisionResult = { anyOf: [closed({ ...scope, status: status('adoption_required'), workflowId: text, projectName: text, environmentName: text },
    [...Object.keys(scope), 'status', 'workflowId']),
  closed({ ...scope, status: status('outcome_unknown') })] } satisfies PluginJsonSchema;
const nativeEnvironment = closed({ kind: status('native'), selection: exactSelectionSchema });
const providerIdentity = closed({ providerAccountId: text, providerResourceId: text, providerEnvironment: text });
const linkResult = closed({ serviceName: text, engine: status('postgres', 'mysql'),
  providerIdentity, providerEnvironment: nativeEnvironment,
  providerConsole: closed({ label: text, url: text }),
});

const common = { execution, scopes: ['global'] as const, surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'] as const, placementBindings: [],
  hostAccess: [networkAccess, ACCOUNT_PURPOSE], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: ACCOUNT_PURPOSE }] } as const;

type SelectionInput = Scope & { workspaceId: string; providerAccountId: string; railwayEnvironmentId: string };
type ServiceInput = SelectionInput & { serviceId: string };
type Runner<T> = (input: T, context: PluginAccountActionContext) => Promise<JsonValue>;
type AccountAction = PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>;

function action<T>(title: PluginLocalizedStringV2, description: string, fields: Record<string, PluginJsonSchema>, resultSchema: PluginJsonSchema,
  run: Runner<T>, options: { fields?: NonNullable<AccountAction['inputHints']>['fields']; write?: true; lists?: true; optional?: string[] } = {}): AccountAction {
  return {
    ...common, title, description, resultSchema, readOnly: !options.write,
    ...(options.write ? {} : { returnsContent: 'none' as const }),
    dangerLevel: options.write ? 'writesRemote' as const : 'safe' as const,
    // Its one write creates a billed database.
    ...(options.write ? { changesAccount: true as const, confirmation: { title } } : {}),
    ...(options.lists ? { readsAccountContent: true as const } : {}),
    ...(options.fields ? { inputHints: { fields: options.fields } } : {}),
    inputSchema: deploymentTargetRoleWithNativeSelectorV1(closed({ ...fields, ...base.properties },
      [...(base.required ?? []), ...Object.keys(fields).filter(key => !options.optional?.includes(key) && !base.required?.includes(key))]), nativeSelectorSchema),
    run: (input: JsonValue, context: PluginAccountActionContext) => run(input as T, context),
  };
}

const coordinates = (input: SelectionInput) => ({ workspaceId: input.workspaceId, projectId: input.providerAccountId,
  environmentId: input.railwayEnvironmentId });
const serviceCoordinates = (input: ServiceInput) => ({ ...coordinates(input), serviceId: input.serviceId });

export function actionIds(engine: Engine) {
  return { list: `${engine}-list`, provision: `${engine}-provision`, link: `${engine}-link`,
    reference: `${engine}-connection-reference`, options: `${engine}-options` };
}
export const workflowActionId = 'workflow-read';
export const deleteActionId = 'database-delete';
export const observeRemovalActionId = 'database-removal-observe';
export const teardownPreviewActionId = 'teardown-preview';

function removalAction(observeOnly: boolean): AccountAction {
  const title = observeOnly
    ? { key: 'bundledPlugins.deploymentRailway.text.checkRailwayDatabaseRemoval', fallback: 'Check Railway database removal' }
    : { key: 'bundledPlugins.deploymentRailway.text.deleteTheSelectedRailwayDatabaseService', fallback: 'Delete the selected Railway database service' };
  const role = observeOnly ? 'projects.observe' : 'projects.delete';
  return {
    ...common, title,
    description: observeOnly ? 'Confirm whether the recorded Railway database service still exists after removal.'
      : 'Delete the selected Railway database service and keep its attached storage volume.',
    readOnly: observeOnly, dangerLevel: observeOnly ? 'safe' as const : 'destructive' as const,
    ...(observeOnly ? { returnsContent: 'none' as const } : {}),
    ...(!observeOnly ? { changesAccount: true as const, confirmation: { title: { key: 'bundledPlugins.deploymentRailway.text.deleteThisRailwayDatabaseServiceQuestion', fallback: 'Delete this Railway database service?' } } } : {}),
    inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema, nativeSelectorSchema),
    resultSchema: (observeOnly ? DeploymentTargetRoleResultV1ProtocolSchema : DeploymentTargetDataRemovalResultV1ProtocolSchema).jsonSchema,
    run: async (input: JsonValue, context: PluginAccountActionContext) => {
      return removeDatabase(selectedService(input as unknown as Scope), context, observeOnly);
    },
  };
}

export const deleteAction: AccountAction = removalAction(false);
export const observeRemovalAction: AccountAction = removalAction(true);
export const teardownPreviewAction: AccountAction = {
  ...common,
  title: { key: 'bundledPlugins.deploymentRailway.text.checkRailwayDatabaseVolumeRemoval', fallback: 'Check Railway database volume removal' },
  description: 'Identify the storage volume the selected Railway database service will leave behind.',
  readOnly: true, returnsContent: 'none',
  dangerLevel: 'safe',
  inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1['projects.teardownPreview'].jsonSchema, nativeSelectorSchema),
  resultSchema: DeploymentTargetTeardownVolumePreviewV1ProtocolSchema.jsonSchema,
  run: (input, context) => previewDatabaseVolume(selectedService(input as unknown as Scope), context),
};

export function engineActions(engine: Engine): Record<string, AccountAction> {
  const ids = actionIds(engine);
  const label = engines[engine].label;
  const name = (part: string, fallback: string) => ({ key: `bundledPlugins.deploymentRailway.${engine}.${part}`, fallback });
  const fields = [
    { path: 'workspaceId', title: { key: 'bundledPlugins.shared.railwayWorkspace', fallback: 'Railway workspace' }, inputType: { pluginId, localId: engine + '-workspace' }, widget: 'select', required: true },
    { path: 'providerAccountId', title: { key: 'bundledPlugins.shared.railwayProject', fallback: 'Railway project' }, inputType: { pluginId, localId: engine + '-project' }, widget: 'select', required: true, optionsDraftDependencies: ['workspaceId'],
      visibleWhen: { op: 'truthy', path: 'workspaceId' },
      createNew: {
        action: { pluginId: railwayDeploymentPlugin, localId: 'project-create' },
        initialInput: { workspaceId: { path: 'workspaceId', required: true } },
        result: { valuePath: 'project.id', labelPath: 'project.name' },
        alsoSelect: { railwayEnvironmentId: { valuePath: 'environment.id', labelPath: 'environment.name' } },
        duplicateName: { path: 'name', message: { key: 'bundledPlugins.deploymentRailway.picker.duplicateProject',
          fallback: 'A project with that name already exists.' }, source: { kind: 'railway-workspace', inputPath: 'workspaceId' } },
      } },
    { path: 'railwayEnvironmentId', title: { key: 'bundledPlugins.shared.railwayEnvironment', fallback: 'Railway environment' }, inputType: { pluginId, localId: engine + '-environment' },
      widget: 'select', required: true, optionsDraftDependencies: ['providerAccountId'],
      visibleWhen: { op: 'truthy', path: 'providerAccountId' },
      createNew: {
        action: { pluginId: railwayDeploymentPlugin, localId: 'environment-create' },
        initialInput: { projectId: { path: 'providerAccountId', required: true } },
        result: { valuePath: 'id', labelPath: 'name' },
        duplicateName: { path: 'name', message: { key: 'bundledPlugins.deploymentRailway.picker.duplicateEnvironment',
          fallback: 'An environment with that name already exists.' } },
      } },
    { path: 'serviceId', title: name('service', label + ' service'), inputType: { pluginId, localId: engine + '-service' },
      widget: 'select', required: true, optionsDraftDependencies: ['providerAccountId', 'railwayEnvironmentId'],
      visibleWhen: { op: 'truthy', path: 'railwayEnvironmentId' } },
  ] as const;
  return {
    [ids.list]: action<SelectionInput & { cursor?: string }>(name('find', `Find Railway ${label} databases`),
      `List ${label} services in the selected Railway project and environment, using the cursor to continue a previous page.`, { ...scope, cursor: text }, listResult,
      async (input, context) => {
        const page = await railway(context).project.readEnvironmentServicesPage(input.providerAccountId, input.railwayEnvironmentId,
          input.cursor ?? null, engines[engine].template).catch(readFailure);
        return { databases: page.choices, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
      }, { fields: fields.slice(0, 3), optional: ['cursor'], lists: true }),
    [ids.provision]: action<SelectionInput>(name('create', `Create Railway ${label} database`),
      `Provision a ${label} database service in the reviewed Railway project and environment.`, scope, provisionResult,
      (input, context) => provision(engine, coordinates(input), context), { write: true, fields: fields.slice(0, 3) }),
    [ids.link]: action<ServiceInput>(name('inspect', `Inspect Railway ${label} database for adoption`),
      `Verify the selected ${label} service and return the identity required to link it to an Environment.`, selection, linkResult, async (input, context) => {
      const service = await inspect(engine, serviceCoordinates(input), context);
      // The data presentation speaks the deployment template's engine vocabulary, as every database page reads it.
      return { engine: engines[engine].template, serviceName: service.name, providerIdentity: { providerAccountId: input.providerAccountId,
        providerResourceId: service.id, providerEnvironment: input.railwayEnvironmentId },
      providerEnvironment: { kind: 'native', selection: { projectId: input.providerAccountId,
        environmentId: input.railwayEnvironmentId, serviceId: service.id } },
      providerConsole: { label: 'Open in Railway', url: railwayServiceUrl({ projectId: input.providerAccountId,
        environmentId: input.railwayEnvironmentId, serviceId: service.id }) } };
    }, { fields }),
    [ids.reference]: action<Scope & { runtimeProviderIdentity: NonNullable<Scope['providerIdentity']>;
      runtimeProviderEnvironment: Scope['providerEnvironment'] }>(
      name('reference', `Read a Railway app variable reference for ${label}`),
      `Read the provider reference a linked Railway application uses to reach the ${label} service.`,
      { runtimeProviderIdentity: providerIdentity, runtimeProviderEnvironment: nativeEnvironment }, closed({ reference: text }),
      (input, context) => connectionReference(engine, selectedService(input), selectedService({
        providerIdentity: input.runtimeProviderIdentity, providerEnvironment: input.runtimeProviderEnvironment,
      }), context)),
    [ids.options]: {
      ...common, title: name('options', `List Railway ${label} picker options`),
      description: `List choices for one ${label} setup field within the selected Railway workspace, project or environment.`, readOnly: true, readsAccountContent: true, returnsContent: 'none' as const, dangerLevel: 'safe' as const,
      inputSchema: closed({ credentialRef: base.properties!.credentialRef!, credentialPrincipal: base.properties!.credentialPrincipal!,
        fieldPath: status('workspaceId', 'providerAccountId', 'railwayEnvironmentId', 'serviceId'), ...scope, cursor: text, query: { type: 'string' } },
      ['credentialRef', 'credentialPrincipal', 'fieldPath']),
      resultSchema: closed({ options: { type: 'array', items: closed({ value: text, label: text }) }, nextCursor: text }, ['options']),
      run: (input: JsonValue, context: PluginAccountActionContext) => options(engine, input as OptionsInput, context),
    },
  };
}

type OptionsInput = { fieldPath: 'workspaceId' | 'providerAccountId' | 'railwayEnvironmentId' | 'serviceId';
  workspaceId?: string; providerAccountId?: string; railwayEnvironmentId?: string; query?: string; cursor?: string };
function required(value: string | undefined, requiredDraftPath: string) {
  if (!value) throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath } });
  return value;
}

async function options(engine: Engine, input: OptionsInput, context: PluginAccountActionContext) {
  const { project } = railway(context);
  const after = input.cursor ?? null;
  const page = async () => {
    if (input.fieldPath === 'workspaceId') {
      return { choices: await project.readWorkspaceChoices(), nextCursor: null };
    }
    if (input.fieldPath === 'providerAccountId') {
      const workspaceId = required(input.workspaceId, 'workspaceId');
      // Machine Railway selects the exact granted project during OAuth setup.
      const material = await context.services.connectedAccounts.materialize(ACCOUNT_PURPOSE,
        { kind: 'environment', keys: [RAILWAY_PROJECT_KEY, RAILWAY_WORKSPACE_KEY] }, { signal: context.signal });
      if (material.kind !== 'environment') throw new PluginError({ code: 'credential_unavailable' });
      const projectId = material.env[RAILWAY_PROJECT_KEY];
      if (!projectId) return project.readProjectsPage(after, workspaceId);
      if (material.env[RAILWAY_WORKSPACE_KEY] !== workspaceId) return { choices: [], nextCursor: null };
      const binding = await context.services.connectedAccounts.getBinding(ACCOUNT_PURPOSE, { signal: context.signal });
      if (!binding) throw new PluginError({ code: 'credential_unavailable' });
      return { choices: [{ id: projectId, name: binding.target.displayName }], nextCursor: null };
    }
    const projectId = required(input.providerAccountId, 'providerAccountId');
    if (input.fieldPath === 'railwayEnvironmentId') return project.readEnvironmentsPage(projectId, after);
    return project.readEnvironmentServicesPage(projectId, required(input.railwayEnvironmentId, 'railwayEnvironmentId'), after,
      engines[engine].template);
  };
  const { choices, nextCursor } = await page().catch(readFailure);
  const needle = input.query?.toLowerCase();
  return { options: choices.filter(choice => !needle || choice.name.toLowerCase().includes(needle))
    .map(choice => ({ value: choice.id, label: input.fieldPath === 'serviceId' ? `${choice.name} (${choice.id})` : choice.name })), ...(nextCursor ? { nextCursor } : {}) };
}

export const workflowAction: AccountAction = action<{ workflowId: string }>(
  { key: 'bundledPlugins.deploymentRailway.text.readRailwayDatabaseCreationProgress', fallback: 'Read Railway database creation progress' },
  'Read the status of an already submitted Railway database creation operation.',
  { workflowId: text }, closed({ status: status(...railwayWorkflowStatuses) }),
  (input, context) => workflow(input.workflowId, context));
