import { readRecord } from '../../inputs/inputRecords.js';
import { ProjectDefaultsApprovalHistorySchema, readReplacedDefaultsApprovalReference } from './governanceDefaultsApproval.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
export { PROJECT_SOURCE_ACTION_IDS_V1 } from './projectSourcesActionIdsV1.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from '../actionSpecs.js';
import { actionInputServerId } from './definition.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { withoutClientActionInput } from '../clientActionInput.js';
import {
  ProjectSourcesListInputV1Schema, ProjectSourcesListOutputV1Schema,
  ProjectSourcesReadInputV1Schema, ProjectSourcesReadOutputV1Schema,
  ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateActionInputV1Schema, ProjectSourcesCreateActionOutputV1Schema,
  ProjectSourcesUpdateInputV1Schema, ProjectSourcesUpdateOutputV1Schema,
  ProjectSourcesDeleteInputV1Schema, ProjectSourcesDeleteOutputV1Schema,
  ProjectSourcesMoveToTeamInputV1Schema, ProjectSourcesMoveToTeamOutputV1Schema,
} from '../../projects/sources/projectSourceV1.js';
import { ProjectDeploymentDefaultsReadActionInputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema, ProjectDeploymentDefaultsOutputV1Schema } from '../../projects/projectDeploymentDefaultsV1.js';
import { SourceSetupRequirementsV1Schema } from '../../projects/projectSetupChangeV1.js';
import { PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1, PROJECT_SOURCE_READ_PUBLISHED_SETUP_ROLE_V1, PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 } from './projectSourcesActionIdsV1.js';

const ProjectSourceApprovalHistorySchema = lazyZodSchema(() => z.strictObject({
  serverId: ProjectSourcesUpdateInputV1Schema.shape.serverId,
  sourceId: ProjectSourcesUpdateInputV1Schema.shape.sourceId,
  patch: z.strictObject({ sessionDefaults: z.optional(ProjectDefaultsApprovalHistorySchema) }),
}));

const common = {
  executionPlacement: 'account', placements: [],
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
} as const;

/** Choosing the Project's design system on Design's own page. A renamed, shared or moved Source is another change and keeps its question. */
function attachesOnlyDesignSystem(input: unknown): boolean {
  const update = ProjectSourcesUpdateInputV1Schema.safeParse(input);
  if (!update.success) return false;
  const { attachment, designBreakpoints: _breakpoints, ...others } = update.data.patch;
  return attachment?.kind === 'attach' && attachment.attachment.purpose === 'design_system' && Object.keys(others).length === 0;
}

type ProjectSourceActionSchemas = {
  'projects.sources.list': { inputSchema: typeof ProjectSourcesListInputV1Schema; outputSchema: typeof ProjectSourcesListOutputV1Schema };
  'projects.sources.read': { inputSchema: typeof ProjectSourcesReadInputV1Schema; outputSchema: typeof ProjectSourcesReadOutputV1Schema };
  [PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1]: { inputSchema: typeof ProjectSourcesReadInputV1Schema; outputSchema: typeof SourceSetupRequirementsV1Schema };
  'projects.sources.create': { inputSchema: typeof ProjectSourcesCreateActionInputV1Schema; outputSchema: typeof ProjectSourcesCreateActionOutputV1Schema };
  'projects.sources.update': { inputSchema: typeof ProjectSourcesUpdateInputV1Schema; outputSchema: typeof ProjectSourcesUpdateOutputV1Schema };
  'projects.sources.delete': { inputSchema: typeof ProjectSourcesDeleteInputV1Schema; outputSchema: typeof ProjectSourcesDeleteOutputV1Schema };
  'projects.sources.moveToTeam': { inputSchema: typeof ProjectSourcesMoveToTeamInputV1Schema; outputSchema: typeof ProjectSourcesMoveToTeamOutputV1Schema };
  [PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1]: { inputSchema: typeof ProjectDeploymentDefaultsReadActionInputV1Schema; outputSchema: typeof ProjectDeploymentDefaultsOutputV1Schema; };
  'projects.deploymentDefaults.set': { inputSchema: typeof ProjectDeploymentDefaultsSetInputV1Schema; outputSchema: typeof ProjectDeploymentDefaultsOutputV1Schema };
};
type ProjectSourceActionSpec = {
  [Id in keyof ProjectSourceActionSchemas]: ActionSpecProjectionMetadata & Omit<typeof common, 'executionPlacement' | 'surfaces'> & Readonly<ProjectSourceActionSchemas[Id]> & Readonly<{
    id: Id;
    requiredAuthority?: PreNormalizedActionSpec['requiredAuthority'];
    originalExecution?: PreNormalizedActionSpec['originalExecution'];
    surfaces: PreNormalizedActionSpec['surfaces'];
    executionPlacement: Id extends 'projects.sources.moveToTeam' ? 'client' : 'account';
    approval: { result: 'required' };
  }>;
}[keyof ProjectSourceActionSchemas];
export const PROJECT_SOURCE_ACTION_SPECS_V1: readonly ProjectSourceActionSpec[] = lazyActionSpecArray(() => [
  {
    ...common, id: PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Project deployment defaults',
    description: 'Read the current defaults revision and its protected content reference for a Project Source you can access.',
    safety: 'safe', sideEffectClass: 'read',
    requiredAuthority: 'account_automation',
    automationPrimarySubject: { kind: 'app', field: 'id' },
    approvalScope: { subjectKinds: ['app'], project: (input) => {
      const target = ProjectDeploymentDefaultsReadActionInputV1Schema.parse(input);
      return { subjects: [{ kind: 'app', serverId: target.serverId, projectSourceId: target.id }] };
    } },
    surfaces: { ...common.surfaces, voice: false },
    bindings: { mcpToolName: 'projects_deployment_defaults_read' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'deployment-defaults', 'read'], visibility: 'canonical' }] },
    serverTransport: { method: 'GET', path: '/v1/projects/:id/deployment-defaults' },
    inputSchema: ProjectDeploymentDefaultsReadActionInputV1Schema, outputSchema: ProjectDeploymentDefaultsOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectDeploymentDefaultsReadActionInputV1Schema, input => input.serverId),
    inputHints: { description: 'See the current deployment defaults for a Project Source you can access.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'id', title: 'Project source', widget: 'text', required: true }] },
  },
  {
    ...common, id: 'projects.deploymentDefaults.set', approval: { result: 'required' },
    automationPrimarySubject: { kind: 'app', field: 'projectSourceId' },
    approvalScope: { subjectKinds: ['app'], project: (input) => {
      const target = ProjectDeploymentDefaultsSetInputV1Schema.parse(input);
      return { subjects: [{ kind: 'app', serverId: target.serverId, projectSourceId: target.projectSourceId }] };
    } },
    title: 'Set Project deployment defaults',
    description: 'Save or clear one shared Project defaults leaf under Source and content revisions. Existing Environments keep their configured values.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, approvalPolicy: { uiConfirmation: 'direct' },
    requiredAuthority: 'account_automation',
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_deployment_defaults_set' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'deployment-defaults', 'set'], visibility: 'canonical' }] },
    serverTransport: { method: 'PUT', path: '/v1/projects/:projectSourceId/deployment-defaults', preservePathFieldsInBody: true },
    inputSchema: ProjectDeploymentDefaultsSetInputV1Schema, outputSchema: ProjectDeploymentDefaultsOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectDeploymentDefaultsSetInputV1Schema, input => input.serverId),
    inputHints: { description: 'Set or clear a shared Project deployment default. Existing Environments keep their values.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'projectSourceId', title: 'Project source', widget: 'text', required: true },
      { path: 'expectedSourceRevision', title: 'Source revision', widget: 'number', required: true },
      { path: 'expectedRevision', title: 'Defaults revision', widget: 'number', required: true },
      { path: 'content', title: 'Prepared defaults content or null to clear', widget: 'json', required: true }] },
    // The request carries only the prepared document's address: the reviewer reads that document by its name (and can
    // open it), its exact id and versions stay under Technical details, and a null says the defaults are cleared.
    approvalPresentation: {
      summary: (input: unknown) => typeof input === 'object' && input !== null && 'content' in input && input.content
        ? 'The new defaults are in this prepared document. Existing Environments keep their values.' : null,
      referenceForField: (path, value) => path === 'content' && typeof value === 'object' && value !== null
        && 'contentArtifactId' in value && typeof value.contentArtifactId === 'string' ? { kind: 'artifact', id: value.contentArtifactId } : undefined,
      clearInputPaths: ['content'],
      inputHints: { fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
        { path: 'projectSourceId', title: 'Project source', widget: 'text', required: true },
        { path: 'expectedSourceRevision', title: 'Source revision', widget: 'number', required: true },
        { path: 'expectedRevision', title: 'Defaults revision', widget: 'number', required: true },
        { path: 'content', title: 'approvals.deploymentDefaults.content', widget: 'json', required: true }] },
    },
  },
  {
    ...common, id: 'projects.sources.moveToTeam', executionPlacement: 'client', approval: { result: 'required' },
    automationPrimarySubject: { kind: 'app', field: 'sourceId' },
    approvalScope: { subjectKinds: ['app'], project: (input) => {
      const target = ProjectSourcesMoveToTeamInputV1Schema.parse(withoutClientActionInput(input));
      return { subjects: [{ kind: 'app', serverId: target.serverId, projectSourceId: target.sourceId }] };
    } },
    title: 'Move Source to Team',
    description: 'Move a personal Source through one signed-in client review covering Machine access, used secrets, bindings, Source ownership, CI tokens, trigger approvals and previews. Unknown or partial steps must settle before personal access is withdrawn.',
    safety: 'danger', sideEffectClass: 'write', permissionChanging: true,
    approvalPolicy: { uiConfirmation: 'policy' },
    bindings: { mcpToolName: 'projects_sources_move_to_team', voiceClientToolName: 'moveProjectSourceToTeam' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'move-to-team'], visibility: 'canonical' }] },
    inputSchema: ProjectSourcesMoveToTeamInputV1Schema, outputSchema: ProjectSourcesMoveToTeamOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesMoveToTeamInputV1Schema, input => input.serverId),
    inputHints: { description: 'Review access and dependencies, then transfer a personal Source to a Team.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'sourceId', title: 'Source id', widget: 'text', required: true },
      { path: 'expectedRevision', title: 'Current revision', widget: 'number', required: true },
      { path: 'teamId', title: 'Team id', widget: 'text', required: true },
      { path: 'requestKey', title: 'Move intent key', widget: 'text', required: true }] },
    examples: { voice: { argsExample: '{"serverId":"home","sourceId":"source","expectedRevision":1,"teamId":"team","requestKey":"move-1"}' } },
  },
  {
    ...common, id: 'projects.sources.list', approval: {result: 'required'}, title: 'List repository sources',
    description: 'Search authorized personal and Team repository metadata on the selected Home. Coverage describes the returned catalog page.',
    safety: 'safe', sideEffectClass: 'read',
    bindings: { mcpToolName: 'projects_sources_list', voiceClientToolName: 'listProjectSources' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'list'], visibility: 'canonical' }] },
    serverTransport: { method: 'GET', path: '/v1/projects/sources' },
    inputSchema: ProjectSourcesListInputV1Schema, outputSchema: ProjectSourcesListOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesListInputV1Schema, input => input.serverId),
    inputHints: { description: 'Find repository sources you can access on this Home, including personal and Team sources.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'query', title: 'Search', widget: 'text' }, { path: 'audience', title: 'Audience', widget: 'json' },
      { path: 'cursor', title: 'Page cursor', widget: 'text' }] },
  },
  {
    ...common, id: 'projects.sources.read', approval: {result: 'required'}, title: 'Read repository source',
    description: 'Read a Source’s current metadata, revision and management rights as the authenticated actor. Source visibility does not grant repository or Machine access.',
    safety: 'safe', sideEffectClass: 'read',
    bindings: { mcpToolName: 'projects_sources_read', voiceClientToolName: 'readProjectSource' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'read'], visibility: 'canonical' }] },
    serverTransport: { method: 'GET', path: '/v1/projects/sources/:sourceId' },
    inputSchema: ProjectSourcesReadInputV1Schema, outputSchema: ProjectSourcesReadOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesReadInputV1Schema, input => input.serverId),
    inputHints: { description: 'See the selected Source’s metadata and your permissions to manage it.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'sourceId', title: 'Source id', widget: 'text', required: true }] },
  },
  {
    ...common, id: PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1, approval: { result: 'required' },
    hostReviewedChildren: (input: unknown) => [{ action: 'artifact.get', role: PROJECT_SOURCE_READ_PUBLISHED_SETUP_ROLE_V1,
      scopeInput: { projectSourceId: ProjectSourcesReadInputV1Schema.parse(input).sourceId } }],
    title: 'Read Source setup requirements',
    description: 'Read the environment variable names declared by the Source’s published setup and their publication revision.',
    safety: 'safe', sideEffectClass: 'read',
    surfaces: { ...common.surfaces, voice: false },
    bindings: { mcpToolName: 'projects_sources_setup_requirements' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'setup-requirements'], visibility: 'canonical' }] },
    inputSchema: ProjectSourcesReadInputV1Schema, outputSchema: SourceSetupRequirementsV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesReadInputV1Schema, input => input.serverId),
    inputHints: { description: 'See which environment variables the published Source setup expects.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'sourceId', title: 'Source id', widget: 'text', required: true }] },
  },
  {
    ...common, id: 'projects.sources.create', approval: {result: 'required'}, title: 'Save repository source',
    description: 'Save credential-free repository metadata for its selected audience and optionally link an accepted checkout on this Home.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    bindings: { mcpToolName: 'projects_sources_create', voiceClientToolName: 'createProjectSource' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'create'], visibility: 'canonical' }] },
    serverTransport: { method: 'POST', path: '/v1/projects/sources', inputSchema: ProjectSourcesCreateInputV1Schema },
    inputSchema: ProjectSourcesCreateActionInputV1Schema, outputSchema: ProjectSourcesCreateActionOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesCreateActionInputV1Schema, input => input.serverId),
    inputHints: { description: 'Save credential-free repository metadata for its selected audience and optionally link an accepted checkout on this Home.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'requestKey', title: 'Create intent key', widget: 'text', required: true },
      { path: 'name', title: 'Name', widget: 'text', required: true },
      { path: 'repository', title: 'Repository selector', widget: 'json' },
      { path: 'checkout', title: 'Accepted checkout on this Home', widget: 'json' },
      { path: 'defaultRef', title: 'Default revision', widget: 'text' }, { path: 'subdir', title: 'Contained folder', widget: 'text' },
      { path: 'audience', title: 'Audience', widget: 'json' }] },
  },
  {
    ...common, id: 'projects.sources.update', approval: {result: 'required'}, title: 'Update repository source',
    approvalPolicy: { mountedHostedUiDirect: attachesOnlyDesignSystem },
    automationPrimarySubject: { kind: 'app', field: 'sourceId' },
    approvalScope: { subjectKinds: ['app'], project: (input) => {
      const target = ProjectSourcesUpdateInputV1Schema.parse(withoutClientActionInput(input));
      return { subjects: [{ kind: 'app', serverId: target.serverId, projectSourceId: target.sourceId }] };
    } },
    description: 'Edit Source metadata or one exact context/dashboard attachment under the current Source revision. Artifact content and grants are independent.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    requesterAccountContentDemandForInput: (input: unknown) => {
      const sourceUpdate = ProjectSourcesUpdateInputV1Schema.safeParse(input);
      return sourceUpdate.success && sourceUpdate.data.patch.attachment?.kind === 'attach';
    },
    bindings: { mcpToolName: 'projects_sources_update', voiceClientToolName: 'updateProjectSource' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'update'], visibility: 'canonical' }] },
    serverTransport: { method: 'PATCH', path: '/v1/projects/sources/:sourceId', preservePathFieldsInBody: true },
    inputSchema: ProjectSourcesUpdateInputV1Schema, outputSchema: ProjectSourcesUpdateOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesUpdateInputV1Schema, input => input.serverId),
    inputHints: { description: 'Edit the selected Source’s metadata or a context or dashboard attachment.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'sourceId', title: 'Source id', widget: 'text', required: true },
      { path: 'patch', title: 'Metadata or attachment intent', widget: 'json', required: true }] },
    // A Session default's approval profile reads by its name (VC p73). The defaults are replaced whole and shared, so a
    // null profile falls back to each person's own Account settings and a left-out one to whatever other defaults apply
    // (SEC-REVIEW-UISYS-J12-APPROVAL-CARD-1222 F1, F2).
    approvalPresentation: {
      retainInputOnSettlement: true,
      inputSchema: lazyZodSchema(() => z.union([ProjectSourcesUpdateInputV1Schema, ProjectSourceApprovalHistorySchema])),
      projectInput: (input, context) => {
        if (!context?.settlement) return input;
        const { serverId, sourceId, patch } = ProjectSourcesUpdateInputV1Schema.parse(input);
        return ProjectSourceApprovalHistorySchema.parse({ serverId, sourceId, patch: { sessionDefaults: patch.sessionDefaults } });
      },
      referenceForField: (path, value, input, parent) => path === 'patch.sessionDefaults.defaults.[]'
        ? readReplacedDefaultsApprovalReference(value, readRecord(input).expectedRevision !== undefined ? parent : undefined)
        : path === 'patch.sessionDefaults.defaults.startAsPresetId' && typeof value === 'string' ? { kind: 'launchProfile', id: value }
        : path !== 'patch.sessionDefaults.defaults.approvalProfileId' ? undefined
        : value === undefined ? { kind: 'approvalProfile', id: null, unset: 'notSet' }
        : value === null || typeof value === 'string' && value.trim() ? { kind: 'approvalProfile', id: value, unset: 'eachAccountSettings' } : undefined,
      clearInputPaths: ['patch.sessionDefaults.defaults'],
      absentInputPaths: ['patch.sessionDefaults.defaults.approvalProfileId', 'patch.sessionDefaults.defaults.[]'],
      inputHints: { fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
        { path: 'sourceId', title: 'Source id', widget: 'text', required: true },
        { path: 'expectedRevision', title: 'Expected revision', widget: 'number', required: true },
        { path: 'patch', title: 'Metadata or attachment intent', widget: 'json', required: true },
        { path: 'patch.requiredReviewerAccountIds', title: 'reviewWalkthrough.requiredPeople.title', widget: 'json' },
        { path: 'patch.sessionDefaults', title: 'projects.pages.defaults', widget: 'json' },
        { path: 'patch.sessionDefaults.defaults', title: 'approvals.projectFields.sharedDefaults', widget: 'json' },
        { path: 'patch.sessionDefaults.defaults.startAsPresetId', title: 'newSession.wizardSection.startAs', widget: 'text' },
        { path: 'patch.sessionDefaults.defaults.preferredLocalCheckout', title: 'approvals.projectFields.checkout', widget: 'text' }] },
    },
  },
  {
    ...common, id: 'projects.sources.delete', approval: {result: 'required'}, title: 'Delete repository source',
    automationPrimarySubject: { kind: 'app', field: 'sourceId' },
    approvalScope: { subjectKinds: ['app'], project: (input) => {
      const target = ProjectSourcesDeleteInputV1Schema.parse(withoutClientActionInput(input));
      return { subjects: [{ kind: 'app', serverId: target.serverId, projectSourceId: target.sourceId }] };
    } },
    irreversible: true,
    description: 'Delete the Source metadata for its audience under the current revision. Checkout files, Artifact bytes and Artifact grants stay.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    bindings: { mcpToolName: 'projects_sources_delete', voiceClientToolName: 'deleteProjectSource' },
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'sources', 'delete'], visibility: 'canonical' }] },
    serverTransport: { method: 'DELETE', path: '/v1/projects/sources/:sourceId', preservePathFieldsInBody: true },
    inputSchema: ProjectSourcesDeleteInputV1Schema, outputSchema: ProjectSourcesDeleteOutputV1Schema,
    invocationServerIdForInput: actionInputServerId(ProjectSourcesDeleteInputV1Schema, input => input.serverId),
    inputHints: { description: 'Remove the selected Source’s metadata while keeping its checked-out files and Artifacts.', fields: [{ path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'sourceId', title: 'Source id', widget: 'text', required: true }] },
  },
] as const satisfies readonly PreNormalizedActionSpec[]);
