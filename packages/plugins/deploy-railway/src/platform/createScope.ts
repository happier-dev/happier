import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createRailwayProjectOperations } from '@happier-dev/railway-api';
import { railwayRoleInput } from './coordinates.js';
import { projectRailwayFailure, railwayAccountAction, railwayIdentity, railwayRequest } from './account.js';

type AccountAction = PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>;
const base = DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema.properties!;
const text = { type: 'string', minLength: 1 } as const;
const choice = { type: 'object', additionalProperties: false, properties: { id: text, name: text }, required: ['id', 'name'] as string[] } as const;
const environmentSelection = railwayRoleInput(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema).properties!.providerEnvironment!;
const selectEnvironment = (projectId: string, environmentId: string) => ({ kind: 'native', selection: { projectId, environmentId } });
const accountFields = { credentialRef: base.credentialRef!, credentialPrincipal: base.credentialPrincipal! };
const accountKeys = Object.keys(accountFields);
const common = {
  ...railwayAccountAction, dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
  surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
} as const;

function nameOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new PluginError({ code: 'invalid_parameters' });
  return value.trim();
}

export async function createRailwayProject(input: Readonly<{ name: string; workspaceId: string }>, context: Parameters<typeof railwayRequest>[0]) {
  const name = nameOf(input.name);
  try {
    return await createRailwayProjectOperations(railwayRequest(context), context.signal).createProject({ name, workspaceId: input.workspaceId });
  } catch (error) {
    return projectRailwayFailure(error, context, 'project.create', 'scope-create');
  }
}

export const railwayScopeCreateActions: Readonly<Record<string, AccountAction>> = {
  'project-create': {
    ...common, title: { key: 'plugins.deployRailway.text.createRailwayProject', fallback: 'Create Railway project' },
    description: 'Create a Railway project in the selected workspace and return its default environment.',
    confirmation: { title: { key: 'plugins.deployRailway.text.createThisRailwayProjectQuestion', fallback: 'Create this Railway project?' }, body: { key: 'plugins.deployRailway.text.railwayBillingMayApply', fallback: 'Railway billing may apply.' },
      inputFields: [{ path: 'name', title: { key: 'bundledPlugins.shared.projectName', fallback: 'Project name' } }, { path: 'workspaceId', title: { key: 'bundledPlugins.shared.railwayWorkspace', fallback: 'Railway workspace' } }] },
    inputHints: { fields: [
      { path: 'name', title: { key: 'bundledPlugins.shared.projectName', fallback: 'Project name' }, widget: 'text', required: true,
        placeholder: { key: 'plugins.railway.picker.projectNamePlaceholder', fallback: 'e.g. Orders API' } },
      { path: 'workspaceId', title: { key: 'bundledPlugins.shared.railwayWorkspace', fallback: 'Railway workspace' }, widget: 'select', required: true,
        optionsDraftDependencies: [],
        inputType: { pluginId: railwayIdentity.id, localId: 'railway-workspace' } },
    ] },
    inputSchema: { type: 'object', additionalProperties: false, properties: { ...accountFields, name: text, workspaceId: text },
      required: [...accountKeys, 'name', 'workspaceId'] },
    resultSchema: { type: 'object', additionalProperties: false, properties: { project: choice, environment: choice, environmentSelection },
      required: ['project', 'environment', 'environmentSelection'] },
    async run(value, context) {
      const input = value as Readonly<{ name: string; workspaceId: string }>;
      const created = await createRailwayProject(input, context);
      return { ...created, environmentSelection: selectEnvironment(created.project.id, created.environment.id) };
    },
  },
  'environment-create': {
    ...common, title: { key: 'plugins.deployRailway.text.createRailwayEnvironment', fallback: 'Create Railway environment' },
    description: 'Create an environment in the selected Railway project.',
    confirmation: { title: { key: 'plugins.deployRailway.text.createThisRailwayEnvironmentQuestion', fallback: 'Create this Railway environment?' }, body: { key: 'plugins.deployRailway.text.railwayBillingMayApply', fallback: 'Railway billing may apply.' },
      inputFields: [{ path: 'name', title: { key: 'plugins.deployRailway.text.environmentName', fallback: 'Environment name' } }, { path: 'projectId', title: { key: 'bundledPlugins.shared.railwayProject', fallback: 'Railway project' } }] },
    inputHints: { fields: [
      { path: 'projectId', title: { key: 'bundledPlugins.shared.railwayProject', fallback: 'Railway project' }, widget: 'text', required: true },
      { path: 'name', title: { key: 'plugins.deployRailway.text.environmentName', fallback: 'Environment name' }, widget: 'text', required: true,
        placeholder: { key: 'plugins.railway.picker.environmentNamePlaceholder', fallback: 'e.g. staging' } },
    ] },
    inputSchema: { type: 'object', additionalProperties: false, properties: { ...accountFields, name: text, projectId: text },
      required: [...accountKeys, 'name', 'projectId'] },
    resultSchema: { ...choice, properties: { ...choice.properties, environmentSelection },
      required: [...choice.required, 'environmentSelection'] },
    async run(value, context) {
      const input = value as Readonly<{ name: string; projectId: string }>;
      const name = nameOf(input.name);
      try {
        const created = await createRailwayProjectOperations(railwayRequest(context), context.signal).createEnvironment({ name, projectId: input.projectId });
        return { ...created, environmentSelection: selectEnvironment(input.projectId, created.id) };
      } catch (error) {
        return projectRailwayFailure(error, context, 'environment.create', 'scope-create');
      }
    },
  },
};
