import { withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { PluginError, type DefinePluginInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

const pluginId = 'happier.deploy.neon';
const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;
function record(value: unknown): value is Record<string, JsonValue> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
const runtime: PluginDynamicResourceRuntime = {
  async read(options) {
    const draft = options.query?.draftInput;
    if (!record(draft)) throw new PluginError({ code: 'invalid_parameters' });
    const field = options.query?.fieldPath;
    const localId = field === 'regionId' ? 'provision-options-read' : field === 'projectId' || field === 'branchId' ? 'projects-list-read' : null;
    if (!localId) return JSON.stringify({ options: [] });
    if (!draft.providerAccountId) {
      throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath: 'providerAccountId' } });
    }
    if (field === 'branchId' && typeof draft.projectId !== 'string') {
      throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath: 'projectId' } });
    }
    // Pass only the canonical custody and this read's own operands. Create fields never leak into a read Action.
    const custody = Object.fromEntries(Object.keys(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema.properties ?? {})
      .flatMap(key => draft[key] === undefined ? [] : [[key, draft[key]!]]));
    // Initial choices spend the read Action's own purpose; a linked target keeps its recorded principal.
    const principal = custody.credentialPrincipal;
    if (!custody.targetLinkId && record(principal) && record(principal.purpose)) {
      custody.credentialPrincipal = { ...principal, purpose: { ...principal.purpose, consumer: { pluginId, localId } } };
    }
    const search = options.query?.query;
    const cursor = options.query?.cursor;
    // A selected project can be verified by a project-scoped key that cannot list the organization.
    const selectedProjectId = typeof draft.projectId === 'string' && !search && !cursor ? draft.projectId : undefined;
    const result = await options.readAction({ pluginId, localId }, { ...custody,
      ...(field === 'branchId' ? { projectId: draft.projectId!, includeBranches: true, ...(cursor ? { cursor } : {}) } : {}),
      ...(field === 'projectId' ? { ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) } : {}) }, { signal: options.signal });
    if (!result.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : 'deployment_unavailable' }), { phase: 'deployment.neon.options', causeKind: 'native_failure', error: result });
    const value = result.result;
    if (!record(value)) throw new PluginError({ code: 'provider_response_invalid' });
    const rows = field === 'regionId' ? value.regions : field === 'branchId' ? value.branches : value.projects;
    if (!Array.isArray(rows)) throw new PluginError({ code: 'provider_response_invalid' });
    return JSON.stringify({ options: rows.flatMap(row => record(row) ? [{ value: field === 'regionId' ? row.id : field === 'branchId' ? row.branchId : row.providerProjectId,
      label: field === 'regionId' ? row.title : row.name }] : []), ...(typeof value.nextCursor === 'string' ? { nextCursor: value.nextCursor } : {}) });
  },
  observe: () => ({ dispose() {} }),
};
export const dataInputResources = { 'input-options': { source: 'dynamic', kind: 'config', scope: 'global', execution,
  contentType: 'application/json', runtime } } satisfies NonNullable<DefinePluginInput['resources']>;
export const dataInputTypes = {
  project: { title: { key: 'bundledPlugins.deploymentNeon.text.neonProject', fallback: 'Neon project' }, semantic: 'neonProject', valueSchema: { type: 'string', minLength: 1 }, options: { resource: 'input-options' } },
  branch: { title: { key: 'bundledPlugins.deploymentNeon.text.neonBranch', fallback: 'Neon branch' }, semantic: 'neonBranch', valueSchema: { type: 'string', minLength: 1 }, options: { resource: 'input-options' } },
  region: { title: { key: 'bundledPlugins.deploymentNeon.text.neonRegion', fallback: 'Neon region' }, semantic: 'neonRegion', valueSchema: { type: 'string', minLength: 1 }, options: { resource: 'input-options' } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;
export const dataInputHints = {
  account: { path: 'providerAccountId', title: { key: 'bundledPlugins.shared.organizationId', fallback: 'Organization ID' }, widget: 'text', required: true },
  project: { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' }, widget: 'select', required: true, allowCustomValue: true, inputType: { pluginId, localId: 'project' } },
  branch: { path: 'branchId', title: { key: 'bundledPlugins.deploymentNeon.text.branch', fallback: 'Branch' }, widget: 'select', required: true, inputType: { pluginId, localId: 'branch' } },
  region: { path: 'regionId', title: { key: 'bundledPlugins.shared.region', fallback: 'Region' }, widget: 'select', required: true, inputType: { pluginId, localId: 'region' } },
  name: { path: 'name', title: { key: 'bundledPlugins.deploymentNeon.text.name', fallback: 'Name' }, widget: 'text', required: true },
  // Saved for the person who creates it. The reviewed request still names every value.
  save: [
    { path: 'id', title: { key: 'bundledPlugins.shared.savedSecretKind', fallback: 'Saved secret kind' }, widget: 'text', defaultValue: 'database', disabledWhen: { path: 'id', op: 'truthy' } },
    { path: 'purpose', title: { key: 'bundledPlugins.shared.secretPurpose', fallback: 'Secret purpose' }, widget: 'text', defaultValue: 'data.connection', disabledWhen: { path: 'purpose', op: 'truthy' } },
    { path: 'audience', title: { key: 'bundledPlugins.shared.secretAudience', fallback: 'Secret audience' }, widget: 'json', defaultValue: {}, visibleWhenContextSlot: 'moreSettings' },
    { path: 'labels.DATABASE_URL', title: { key: 'bundledPlugins.shared.applicationConnectionLabel', fallback: 'Application connection label' }, widget: 'text', defaultValue: 'Neon DATABASE_URL', visibleWhenContextSlot: 'moreSettings' },
    { path: 'labels.DIRECT_URL', title: { key: 'bundledPlugins.shared.migrationConnectionLabel', fallback: 'Migration connection label' }, widget: 'text', defaultValue: 'Neon DIRECT_URL', visibleWhenContextSlot: 'moreSettings' },
    { path: 'database', title: { key: 'bundledPlugins.deploymentNeon.text.databaseName', fallback: 'Database name' }, widget: 'text', visibleWhenContextSlot: 'moreSettings' },
    { path: 'role', title: { key: 'bundledPlugins.deploymentNeon.text.databaseRole', fallback: 'Database role' }, widget: 'text', visibleWhenContextSlot: 'moreSettings' },
    { path: 'previous', title: { key: 'bundledPlugins.shared.previousSave', fallback: 'Previous save' }, widget: 'json', visibleWhen: { path: 'previous', op: 'truthy' }, disabledWhen: { path: 'previous', op: 'truthy' } },
  ],
  created: [
    { path: 'database', title: { key: 'bundledPlugins.deploymentNeon.text.databaseName', fallback: 'Database name' }, widget: 'text', defaultValue: 'neondb', visibleWhenContextSlot: 'moreSettings' },
    { path: 'role', title: { key: 'bundledPlugins.deploymentNeon.text.databaseRole', fallback: 'Database role' }, widget: 'text', defaultValue: 'neondb_owner', visibleWhenContextSlot: 'moreSettings' },
    { path: 'rolePasswordLabel', title: { key: 'bundledPlugins.deploymentNeon.text.rolePasswordLabel', fallback: 'Role password label' }, widget: 'text', defaultValue: 'Neon database password', visibleWhenContextSlot: 'moreSettings' },
  ],
  exactProject: [
    { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' }, widget: 'text', visibleWhenContextSlot: 'moreSettings' },
    { path: 'includeBranches', title: { key: 'bundledPlugins.deploymentNeon.text.includeBranches', fallback: 'Include branches' }, widget: 'boolean', visibleWhenContextSlot: 'moreSettings' },
  ],
} as const;
