import { DeploymentTargetPreparationBaseV1ProtocolSchema, type DefinePluginInput, type JsonValue } from '@happier-dev/plugin-sdk';
import { readInputPath } from '@happier-dev/plugin-sdk/actions';
import type { InputOption, PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createDeploymentTargetOptionsResource } from '@happier-dev/plugin-sdk/resources';
import { RAILWAY_PROJECT_KEY, createRailwayProjectOperations } from '@happier-dev/railway-api';
import { ACCOUNT_PURPOSE, projectRailwayFailure, railwayAccountAction, railwayIdentity, railwayRequest, type RailwayAccountIo } from './account.js';
import { railwayNewProject, railwayProjectModePath, railwayRoleInput } from './coordinates.js';

const paths = ['providerAccountId', 'railwayEnvironmentId', 'providerEnvironment', 'workspaceId'] as const;
const base = railwayRoleInput(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema).properties!;
const id = { type: 'string', minLength: 1 } as const;
const actionId = 'target-options-read';
export const railwayEnvironmentOptionSchema = id;

function missing(requiredDraftPath: string): never {
  throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath } });
}

type OptionsInput = Readonly<{ fieldPath: typeof paths[number]; providerAccountId?: string;
  railwayEnvironmentId?: string; creating?: true; newProject?: true; query?: string; cursor?: string }>;

async function options(input: OptionsInput, context: RailwayAccountIo,
  connectedProject?: () => Promise<InputOption | undefined>) {
  const matches = (option: InputOption) => !input.query || option.label.toLowerCase().includes(input.query.toLowerCase());
  const after = input.cursor ?? null;
  const projectPage = (page: { choices: { id: string; name: string; deployedAt?: string }[]; nextCursor: string | null },
    source?: InputOption['source'],
    toValue: (id: string) => InputOption['value'] = id => id,
    icon?: InputOption['icon']) => ({
    options: page.choices.map(choice => ({ value: toValue(choice.id), label: choice.name,
      ...(choice.deployedAt ? { description: `Last deploy ${choice.deployedAt}` } : {}),
      ...(source ? { source } : {}), ...(icon ? { icon } : {}) })).filter(matches),
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
  });
  const choices = () => createRailwayProjectOperations(railwayRequest(context), context.signal);
  try {
    if (input.fieldPath === 'workspaceId' || (input.fieldPath === paths[0] && input.newProject)) {
      return projectPage({ choices: [...await choices().listGrantedWorkspaces()], nextCursor: null });
    }
    if (input.fieldPath === paths[0]) {
      const savedProject = await connectedProject?.();
      if (!savedProject) {
        const page = await choices().readAccountProjectsPage(after);
        return projectPage(page, page.workspaceId ? { kind: 'railway-workspace', locator: page.workspaceId } : undefined,
          undefined, 'folder');
      }
      return { options: [savedProject].filter(matches) };
    }
    // In the staged-new branch the account operand names a workspace, not a project.
    if (input.newProject) return { options: [] };
    const projectId = input.providerAccountId ?? missing(paths[0]);
    if (input.fieldPath === paths[1]) {
      return projectPage(await choices().readEnvironmentsPage(projectId, after), undefined, undefined, 'target');
    }
    if (input.creating) {
      return projectPage(await choices().readEnvironmentsPage(projectId, after), undefined,
        environmentId => ({ kind: 'native', selection: { projectId, environmentId } }), 'target');
    }
    const environmentId = input.railwayEnvironmentId ?? missing(paths[1]);
    return projectPage(await choices().readEnvironmentServicesPage(projectId, environmentId, after, undefined, false, true), undefined,
      serviceId => ({ kind: 'native', selection: { projectId, environmentId, serviceId } }), 'asset');
  } catch (error) {
    return projectRailwayFailure(error, context, 'options');
  }
}

export const optionsAction: PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>> = {
  ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.readRailwayTargetOptions', fallback: 'Read Railway target options' }, dangerLevel: 'safe', readOnly: true, readsAccountContent: true, returnsContent: 'none',
  inputSchema: { type: 'object', additionalProperties: false, properties: { credentialRef: base.credentialRef!,
    credentialPrincipal: base.credentialPrincipal!, fieldPath: { type: 'string', enum: [...paths] },
    providerAccountId: id, railwayEnvironmentId: id, creating: { type: 'boolean', const: true },
    newProject: { type: 'boolean', const: true }, query: { type: 'string' }, cursor: id },
  required: ['credentialRef', 'credentialPrincipal', 'fieldPath'] },
  resultSchema: { type: 'object', additionalProperties: false, properties: { options: { type: 'array', items: {
    type: 'object', properties: { value: { oneOf: [id, base.providerEnvironment!] }, label: id, description: id, icon: id,
      source: { type: 'object', additionalProperties: false, properties: { kind: id, locator: id }, required: ['kind', 'locator'] },
    },
    required: ['value', 'label'], additionalProperties: false,
  } }, nextCursor: id }, required: ['options'] },
  run: (input: JsonValue, context: PluginAccountActionContext) => options(input as unknown as OptionsInput, context, async () => {
    const material = await context.services.connectedAccounts.materialize(ACCOUNT_PURPOSE,
      { kind: 'environment', keys: [RAILWAY_PROJECT_KEY] }, { signal: context.signal });
    if (material.kind !== 'environment') throw new PluginError({ code: 'credential_unavailable' });
    const savedProject = material.env[RAILWAY_PROJECT_KEY];
    if (!savedProject) return undefined;
    const binding = await context.services.connectedAccounts.getBinding(ACCOUNT_PURPOSE, { signal: context.signal });
    if (!binding) throw new PluginError({ code: 'credential_unavailable' });
    return { value: savedProject, label: binding.target.displayName, icon: 'folder' };
  }),
};

function projectCoordinates(draft: Readonly<Record<string, JsonValue>>) {
  return {
    ...(typeof draft.providerAccountId === 'string' ? { providerAccountId: draft.providerAccountId } : {}),
    ...(typeof draft.railwayEnvironmentId === 'string' ? { railwayEnvironmentId: draft.railwayEnvironmentId } : {}),
  };
}

export function readRailwayHostedTargetOptions(input: Readonly<{ fieldPath: string; fields: Readonly<Record<string, JsonValue>>;
  query?: string; cursor?: string }>, context: { http: NonNullable<RailwayAccountIo['services']['http']>; signal: AbortSignal }): Promise<{ options: readonly InputOption[]; nextCursor?: string }> {
  const fieldPath = paths.find(path => path === input.fieldPath);
  if (!fieldPath || fieldPath === 'workspaceId') throw new PluginError({ code: 'invalid_parameters' });
  return options({ ...projectCoordinates(input.fields), fieldPath, query: input.query, cursor: input.cursor },
    { services: { http: context.http }, signal: context.signal });
}

const optionResource = (creating: boolean) => ({
  source: 'dynamic', kind: 'config', scope: 'global',
  execution: railwayAccountAction.execution, optionsAction: actionId, contentType: 'application/json',
  runtime: createDeploymentTargetOptionsResource({ pluginId: railwayIdentity.id, localId: actionId },
    'deployment.railway.options', draft => ({
      ...(creating ? { creating: true } : {}),
      ...(readInputPath(draft, railwayProjectModePath) === railwayNewProject ? { newProject: true } : {}),
      ...projectCoordinates(draft),
    })),
} as const);
export const optionsResources = {
  'target-options': optionResource(false), 'create-options': optionResource(true),
} satisfies NonNullable<DefinePluginInput['resources']>;
const types = ['railway-project', 'railway-environment', 'railway-service'] as const;
const titles = ['Railway project', 'Railway environment', 'Railway service'] as const;
// A field sits under Railway's own name (Setup's place card, the sheet's "On Railway"), so it says only what it is.
const fieldTitles = [
  { key: 'plugins.railway.picker.project', fallback: 'Project' },
  { key: 'plugins.railway.picker.environment', fallback: 'Environment' },
  { key: 'plugins.railway.picker.service', fallback: 'Service' },
] as const;
export const optionsInputTypes = {
  'railway-workspace': { title: { key: 'bundledPlugins.shared.railwayWorkspace', fallback: 'Railway workspace' }, semantic: 'railway-workspace', valueSchema: id,
    options: { resource: 'target-options' } },
  [types[0]]: { title: { key: 'plugins.railway.picker.type.project', fallback: titles[0] }, semantic: types[0], valueSchema: id, options: { resource: 'target-options' } },
  [types[1]]: { title: { key: 'plugins.railway.picker.type.environment', fallback: titles[1] }, semantic: types[1], valueSchema: id, options: { resource: 'target-options' } },
  [types[2]]: { title: { key: 'plugins.railway.picker.type.service', fallback: titles[2] }, semantic: types[2], valueSchema: base.providerEnvironment!, options: { resource: 'target-options' } },
  'railway-create-environment': { title: { key: 'plugins.railway.picker.type.environment', fallback: titles[1] }, semantic: 'railway-create-environment',
    valueSchema: base.providerEnvironment!, options: { resource: 'create-options' } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;

const environmentResult = { valuePath: 'environment.id', labelPath: 'environment.name' };
const nativeEnvironmentResult = { valuePath: 'environmentSelection', labelPath: 'environment.name' };
const projectCreate = {
  action: { pluginId: railwayIdentity.id, localId: 'project-create' },
  initialInput: { workspaceId: { path: 'workspaceId' } },
  result: { valuePath: 'project.id', labelPath: 'project.name' },
  alsoSelect: { railwayEnvironmentId: environmentResult },
  duplicateName: { path: 'name', message: { key: 'plugins.railway.picker.duplicateProject',
    fallback: 'A project with that name already exists.' },
    source: { kind: 'railway-workspace', inputPath: 'workspaceId' } },
} as const;

function environmentCreate(valuePath: string) {
  return {
    action: { pluginId: railwayIdentity.id, localId: 'environment-create' },
    initialInput: { projectId: { path: 'providerAccountId', required: true } },
    result: { valuePath, labelPath: 'name' },
    duplicateName: { path: 'name', message: { key: 'plugins.railway.picker.duplicateEnvironment',
      fallback: 'An environment with that name already exists.' } },
  } as const;
}

export const optionsInputHints = { fields: paths.slice(0, 3).map((path, index) => ({ path, title: fieldTitles[index]!, required: true,
  widget: 'select' as const, inputType: { pluginId: railwayIdentity.id, localId: types[index]! },
  optionsDraftDependencies: paths.slice(0, index),
  ...(index === 0 ? { createNew: projectCreate } : index === 1 ? { createNew: environmentCreate('id') } : {}),
  ...(index === 0 ? {} : { visibleWhen: { op: 'truthy' as const, path: paths[index - 1]! } }),
})) };

const creatingProject = { op: 'eq', path: railwayProjectModePath, value: railwayNewProject } as const;
export const createOptionsInputHints = { fields: [
  { ...optionsInputHints.fields[0]!, optionsDraftDependencies: [railwayProjectModePath], createNew: {
    ...projectCreate, alsoSelect: { providerEnvironment: nativeEnvironmentResult },
  } },
  { path: 'providerEnvironment', title: fieldTitles[1], required: true, widget: 'select' as const,
    inputType: { pluginId: railwayIdentity.id, localId: 'railway-create-environment' },
    optionsDraftDependencies: [paths[0], railwayProjectModePath],
    createNew: environmentCreate('environmentSelection'),
    visibleWhen: { op: 'and' as const, all: [
      { op: 'truthy' as const, path: 'providerAccountId' },
      { op: 'not' as const, predicate: creatingProject },
    ] } },
  { path: 'resourceName', title: { key: 'plugins.deployRailway.text.serviceName', fallback: 'Service name' }, widget: 'text' as const, required: true },
  { path: 'productionBranch', title: { key: 'plugins.deployRailway.text.githubBranch', fallback: 'GitHub branch' }, widget: 'text' as const, required: true },
] };
