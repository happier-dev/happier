import { readRecord } from '../../inputs/inputRecords.js';
import { phrase } from './approvalPhrase.js';
import { ProjectDefaultsApprovalHistorySchema, readReplacedDefaultsApprovalReference } from './governanceDefaultsApproval.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { OpenProjectInputV1Schema, OpenProjectResultV1Schema } from '../../projects/openProjectV1.js';
import { ProjectsListOutputV1Schema } from '../../projects/projectListProjectionV1.js';
import { ProjectContextUpdateInputV1Schema, ProjectContextUpdateOutputV1Schema } from '../../projects/projectContextV1.js';
import { ProjectVisibilitySetInputV1Schema, ProjectVisibilitySetOutputV1Schema } from '../../projects/projectVisibilityV1.js';
import { ProjectOrganizationUpdateInputV1Schema, ProjectOrganizationUpdateOutputV1Schema } from '../../projects/projectOrganizationV1.js';
import { ProjectSetupSetInputV1Schema, ProjectSetupSetOutputV1Schema } from '../../projects/projectSetupSetV1.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '../../projects/projectSetupV1.js';
import { PROJECT_SETUP_SET_ACTION_ID_V1, PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1 as SETUP_CHILD } from '../projectActionIdsV1.js';
import { ProjectWorkspaceUpdateInputV1Schema, ProjectWorkspaceUpdateOutputV1Schema, ProjectWorkspaceForgetInputV1Schema, ProjectWorkspaceForgetOutputV1Schema } from '../../projects/projectWorkspaceActionsV1.js';
import { ProjectServicesPinInputV1Schema, ProjectServicesPinOutputV1Schema } from '../../projects/projectServicesActionsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { actionInputServerId } from './definition.js';
import { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1 } from '../actionIds.js';
import { ProjectSessionDefaultsGetInputV1Schema, ProjectSessionDefaultsGetOutputV1Schema } from '../../projects/loadManagedSessionDefaultsContextV1.js';
import type { HostReviewedChildrenPlanV1 } from '../executor/types.js';


export const PathsListRecentInputSchema = lazyZodSchema(() => z.looseObject({
  machineId: z.optional(z.string().check(z.minLength(1))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1))),
}));

/**
 * The persisted project registry read.
 *
 * It narrows by Home, machine, visibility and an explicit count. It does not filter by
 * hosting provider or repository name: matching a repository to a checkout is
 * one decision with one owner, and a filter here would make this a second place
 * that rule lives — silently disagreeing with the caller's own matcher the day
 * either one changes. Registry coverage accompanies the result so callers
 * cannot infer uniqueness from a partial answer.
 */
export const ProjectsListInputSchema = lazyZodSchema(() => z.strictObject({
  serverId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  machineId: z.optional(z.string().check(z.minLength(1))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(200))),
  includeHidden: z.optional(z.boolean()),
  /** Also list folders only a Session brought, not yet added by the person ("From your sessions"). */
  includeUnlisted: z.optional(z.boolean()),
  includeKeywordListIds: z.optional(z.boolean()),
}));

const ProjectOrganizationApprovalHistorySchema = lazyZodSchema(() => z.strictObject({
  projectRef: ProjectOrganizationUpdateInputV1Schema.shape.projectRef,
  sessionDefaults: z.optional(ProjectDefaultsApprovalHistorySchema),
}));

const projectSetupSetDescription = 'Accept or detach one reviewed Shared setup, edit private setup overrides, or add variable names with {"kind":"addVariableNames","names":["BUILD_KEY"]}. New declarations are optional secrets. Inherited declarations keep their kind and requirement status. Keeps personal bindings. Approval grants no execution consent.';

function createProjectContextActionSpecs() {
  return Object.freeze([
  {
    id: PROJECT_SETUP_SET_ACTION_ID_V1, approval: { result: 'required' }, title: 'Change Project setup',
    approvalPolicy: {
      uiConfirmation: 'policy',
      uiConfirmationForInput: () => false,
      deciderRequirementForInput: input =>
        ProjectSetupSetInputV1Schema.safeParse(input).data?.intent.kind === 'addVariableNames' ? 'person' : undefined,
    },
    hostReviewedChildren: (input: unknown): HostReviewedChildrenPlanV1['children'] => {
      const { intent, workspace } = ProjectSetupSetInputV1Schema.parse(input);
      return [
        { action: SETUP_CHILD.artifactRead, role: SETUP_CHILD.artifactRead },
        ...(intent.kind === 'accept' ? [{ action: SETUP_CHILD.sourceRead, role: SETUP_CHILD.sourceRead,
          scopeInput: { sourceId: intent.sourceId } }] : []),
        { action: SETUP_CHILD.inspect, role: SETUP_CHILD.inspect, scopeInput: {
          workspace, read: { kind: 'editor', target: 'repository' },
        } },
        { action: SETUP_CHILD.artifactCreate, role: SETUP_CHILD.artifactCreate,
          scopeInput: { header: { kind: PROJECT_SETUP_ARTIFACT_KIND_V1 } } },
      ];
    },
    description: projectSetupSetDescription,
    approvalPresentation: {
      summary: input => {
        const { data } = ProjectSetupSetInputV1Schema.safeParse(input);
        return data?.intent.kind === 'addVariableNames' ? [...new Set(data.intent.names)].join(', ') : null;
      },
      technicalInputPaths: [{ path: 'intent', when: { path: 'intent.kind', equals: 'addVariableNames' } }],
    },
    safety: 'safe', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', placements: [],
    automationPrimarySubject: { kind: 'project', field: 'projectRef' },
    approvalScope: { subjectKinds: ['project'], project: (input) => ({ subjects: [{ kind: 'project', ...ProjectSetupSetInputV1Schema.parse(input).projectRef }] }) },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_setup_set', voiceClientToolName: 'projects_setup_set' },
    cli: { commands: [{ path: ['projects', 'setup', 'set'], visibility: 'canonical' }] },
    inputSchema: lazyZodSchema(() => ProjectSetupSetInputV1Schema), outputSchema: lazyZodSchema(() => ProjectSetupSetOutputV1Schema),
    invocationServerIdForInput: actionInputServerId(lazyZodSchema(() => ProjectSetupSetInputV1Schema), input => input.projectRef.serverId),
    inputHints: { description: projectSetupSetDescription, fields: [
      { path: 'projectRef', title: 'Project', widget: 'json', required: true },
      { path: 'workspace', title: 'Accepted checkout', widget: 'json', required: true },
      { path: 'expectedRevision', title: 'Reviewed organization revision', widget: 'json', required: true },
      { path: 'intent', title: 'Shared selection or personal edit', widget: 'json', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, returnsContent: 'none', approval: { result: 'required' },
    title: 'Read Project Session defaults',
    description: 'Read the selected Project private defaults, its admitted linked Source defaults and the effective Team or Home context.',
    sideEffectClass: 'read', safety: 'safe', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_session_defaults_get', voiceClientToolName: 'projects_session_defaults_get' },
    cli: { commands: [{ path: ['projects', 'session-defaults', 'get'], visibility: 'canonical' }] },
    inputSchema: lazyZodSchema(() => ProjectSessionDefaultsGetInputV1Schema),
    invocationServerIdForInput: actionInputServerId(lazyZodSchema(() => ProjectSessionDefaultsGetInputV1Schema),
      input => input.projectRef?.serverId ?? input.sourceRef!.serverId),
    outputSchema: lazyZodSchema(() => ProjectSessionDefaultsGetOutputV1Schema),
    inputHints: { description: 'See the selected Project’s Session defaults and the context they inherit.', fields: [
      { path: 'projectRef', title: 'Selected Project', widget: 'json' },
      { path: 'sourceRef', title: 'Linked Source', widget: 'json' },
      { path: 'primaryTeamId', title: 'Primary Team', widget: 'text' },
      { path: 'sharedTeamIds', title: 'Shared Teams', widget: 'json' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'paths.list_recent', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'List recent paths',
    sideEffectClass: 'read',
    description: 'List recent workspace directory handles (optionally filtered to a machine).',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listRecentPaths', mcpToolName: 'paths_list_recent' },
    examples: {
      voice: { argsExample: '{"limit":10}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See recently opened workspace folders, optionally on one Machine.',
      title: 'List recent paths',
      fields: [
        { path: 'machineId', title: 'Machine id', widget: 'text' },
        { path: 'limit', title: 'Limit', widget: 'number' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: PathsListRecentInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.context.update', approval: {result: 'required'},
    automationPrimarySubject: { kind: 'project', field: 'target' },
    approvalScope: { subjectKinds: ['project'], project: (input) => ({ subjects: [{ kind: 'project', ...ProjectContextUpdateInputV1Schema.parse(input).target }] }) },
    title: 'Update Project context',
    description: 'Attach, detach, reorder or adjust one personal Project context entry at the reviewed organization row revision.',
    sideEffectClass: 'write', changesAccount: true,
    safety: 'safe',
    executionPlacement: 'account',
    placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_context_update', voiceClientToolName: 'projects_context_update' },
    cli: { commands: [{ path: ['projects', 'context', 'update'], visibility: 'canonical' }] },
    // Project owners and the catalog share an import cycle.
    // Publish deferred carriers, not values captured during that import cycle.
    inputSchema: lazyZodSchema(() => ProjectContextUpdateInputV1Schema),
    invocationServerIdForInput: actionInputServerId(lazyZodSchema(() => ProjectContextUpdateInputV1Schema), input => input.target.serverId),
    outputSchema: lazyZodSchema(() => ProjectContextUpdateOutputV1Schema),
    inputHints: { description: 'Add, remove, reorder or edit a personal context item in the selected Project.', fields: [
      { path: 'target', title: 'Project', prompt: 'Which project?', widget: 'json', required: true },
      { path: 'expectedRevision', title: 'Reviewed organization revision', widget: 'json', required: true },
      { path: 'intent', title: 'Personal context edit', widget: 'json', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.organization.update', approval: {result: 'required'}, title: 'Update Project organization',
    automationPrimarySubject: { kind: 'project', field: 'projectRef' },
    approvalScope: { subjectKinds: ['project'], project: (input) => ({ subjects: [{ kind: 'project', ...ProjectOrganizationUpdateInputV1Schema.parse(input).projectRef }] }) },
    description: 'Set or reset the private Project label, a Saved Secret reference binding, or the personal Session defaults. Defaults use their own reviewed revision and are edited separately from metadata. A null value resets the selected field. Secret values are never accepted.',
    sideEffectClass: 'write', changesAccount: true, safety: 'safe', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_organization_update', voiceClientToolName: 'projects_organization_update' },
    cli: { commands: [{ path: ['projects', 'organization', 'update'], visibility: 'canonical' }] },
    inputSchema: lazyZodSchema(() => ProjectOrganizationUpdateInputV1Schema),
    outputSchema: lazyZodSchema(() => ProjectOrganizationUpdateOutputV1Schema),
    inputHints: { description: 'Edit a private Project label, Saved Secret reference or Session default.', fields: [
      { path: 'projectRef', title: 'Project', prompt: 'Which project?', widget: 'json', required: true },
      { path: 'expectedRevision', title: 'Reviewed organization revision', widget: 'json', required: true },
      { path: 'label', title: 'Project label (null to reset)', widget: 'text' },
      { path: 'environmentBinding', title: 'Environment binding name and Saved Secret reference (null to remove)', widget: 'json' },
      { path: 'sessionDefaults', title: 'Personal Session defaults and their expected revision (null defaults to clear)', widget: 'json' },
    ] },
    // The reviewer reads the Project and a Session default's approval profile by name (VC p73). The defaults are
    // replaced whole, so a cleared or left-out profile reads too: null falls back to the person's own Account settings,
    // left out to whatever other defaults apply (SEC-REVIEW-UISYS-J12-APPROVAL-CARD-1222 F1, F2).
    approvalPresentation: {
      retainInputOnSettlement: true,
      inputSchema: lazyZodSchema(() => z.union([ProjectOrganizationUpdateInputV1Schema, ProjectOrganizationApprovalHistorySchema])),
      projectInput: (input, context) => {
        if (!context?.settlement) return input;
        const { projectRef, sessionDefaults } = ProjectOrganizationUpdateInputV1Schema.parse(input);
        return ProjectOrganizationApprovalHistorySchema.parse({ projectRef, sessionDefaults });
      },
      referenceForField: (path, value, input, parent) => path === 'projectRef' && typeof value === 'object' && value !== null
        && 'projectKey' in value && typeof value.projectKey === 'string' ? { kind: 'project', id: value.projectKey }
        : path === 'sessionDefaults.defaults.[]'
          ? readReplacedDefaultsApprovalReference(value, readRecord(input).expectedRevision !== undefined ? parent : undefined)
        : path === 'sessionDefaults.defaults.startAsPresetId' && typeof value === 'string' ? { kind: 'launchProfile', id: value }
        : path !== 'sessionDefaults.defaults.approvalProfileId' ? undefined
        : value === undefined ? { kind: 'approvalProfile', id: null, unset: 'notSet' }
        : value === null || typeof value === 'string' && value.trim() ? { kind: 'approvalProfile', id: value, unset: 'accountSettings' } : undefined,
      clearInputPaths: ['sessionDefaults.defaults'],
      absentInputPaths: ['sessionDefaults.defaults.approvalProfileId', 'sessionDefaults.defaults.[]'],
      inputHints: { fields: [
        { path: 'projectRef', title: 'approvals.projectFields.project', widget: 'json', required: true },
        { path: 'expectedRevision', title: 'Reviewed organization revision', widget: 'json', required: true },
        { path: 'label', title: 'Project label (null to reset)', widget: 'text' },
        { path: 'environmentBinding', title: 'Environment binding name and Saved Secret reference (null to remove)', widget: 'json' },
        { path: 'sessionDefaults', title: 'projects.pages.defaults', widget: 'json' },
        { path: 'sessionDefaults.defaults', title: 'approvals.projectFields.yourDefaults', widget: 'json' },
        { path: 'sessionDefaults.defaults.startAsPresetId', title: 'newSession.wizardSection.startAs', widget: 'text' },
        { path: 'sessionDefaults.defaults.preferredLocalCheckout', title: 'approvals.projectFields.checkout', widget: 'text' },
      ] },
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.visibility.set', approval: {result: 'required'}, title: 'Hide or show a Project',
    automationPrimarySubject: { kind: 'project', field: 'target' },
    approvalScope: { subjectKinds: ['project'], project: (input) => ({ subjects: [{ kind: 'project', ...ProjectVisibilitySetInputV1Schema.parse(input).target }] }) },
    description: 'Change visibility for one Home-qualified private Project at the observed organization row revision. Sessions and files remain unchanged.',
    sideEffectClass: 'write', changesAccount: true, safety: 'safe', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_visibility_set', voiceClientToolName: 'projects_visibility_set' },
    cli: { commands: [{ path: ['projects', 'visibility', 'set'], visibility: 'canonical' }] },
    inputSchema: lazyZodSchema(() => ProjectVisibilitySetInputV1Schema),
    outputSchema: lazyZodSchema(() => ProjectVisibilitySetOutputV1Schema),
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'errorCode' }],
    inputHints: { description: 'Hide or show the selected Project in your own view.', fields: [
      { path: 'target', title: 'Project', prompt: 'Which project?', widget: 'json', required: true },
      { path: 'expectedRevision', title: 'Reviewed organization revision', widget: 'json', required: true },
      { path: 'hidden', title: 'Hidden', widget: 'boolean', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.workspace.update', approval: {result: 'required'}, title: 'Change this workspace',
    description: 'Update the label, personal pin, or Project grouping of an accepted Home-qualified workspace. projectKey groups it with that Project; "self" separates it into its own Project. Checkout roots, files and Sessions remain unchanged.',
    sideEffectClass: 'write', changesAccount: true, safety: 'safe', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_workspace_update', voiceClientToolName: 'projects_workspace_update' },
    cli: { acceptsServerId: true, requiresServerId: true, commands: [{ path: ['projects', 'workspace', 'update'], visibility: 'canonical' }] },
    inputSchema: ProjectWorkspaceUpdateInputV1Schema, outputSchema: ProjectWorkspaceUpdateOutputV1Schema,
    inputHints: { description: 'Change the workspace’s label or personal pin, or move it to a different Project group.', fields: [
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'workspaceId', title: 'Workspace id', prompt: 'Which workspace?', widget: 'text', required: true },
      { path: 'label', title: 'Label', widget: 'text' },
      { path: 'pinned', title: 'Pinned', widget: 'boolean' },
      { path: 'projectKey', title: 'Group with Project (key), or "self" to separate', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.services.pin', approval: {result: 'required'}, title: 'Pin or unpin a service',
    description: 'Pin an Environment to the top of the person\'s Services column on a Home, or unpin it. Personal and private to the Account; the Environment, its deploys and other people\'s pins are unchanged. Returns the Home\'s pinned Environment ids, newest first.',
    sideEffectClass: 'write', changesAccount: true, safety: 'safe', executionPlacement: 'account', placements: [],
    requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_services_pin', voiceClientToolName: 'projects_services_pin' },
    cli: { acceptsServerId: true, requiresServerId: true, commands: [{ path: ['projects', 'services', 'pin'], visibility: 'canonical' }] },
    inputSchema: ProjectServicesPinInputV1Schema, outputSchema: ProjectServicesPinOutputV1Schema,
    inputHints: { description: 'Set whether the selected Environment is pinned in your Services column.', fields: [
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'environmentId', title: 'Environment id', prompt: 'Which service?', widget: 'text', required: true },
      { path: 'pinned', title: 'Pinned', widget: 'boolean', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.workspace.forget', approval: {result: 'required'}, title: 'Remove a project',
    irreversible: true,
    description: 'Forget one accepted Home-qualified private workspace after approval. Linked workspaces are protected; no files, Sessions or Sources are deleted.',
    sideEffectClass: 'danger', changesAccount: true, safety: 'danger', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_workspace_forget', voiceClientToolName: 'projects_workspace_forget' },
    cli: { acceptsServerId: true, requiresServerId: true, commands: [{ path: ['projects', 'workspace', 'forget'], visibility: 'canonical' }] },
    inputSchema: ProjectWorkspaceForgetInputV1Schema, outputSchema: ProjectWorkspaceForgetOutputV1Schema,
    inputHints: { description: 'Forget one accepted Home-qualified private workspace after approval. Linked workspaces are protected; no files, Sessions or Sources are deleted.', fields: [
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'workspaceId', title: 'Workspace id', prompt: 'Which workspace?', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.list', toolExposure: { mcp: 'direct' }, approval: {result: 'required'},
    bindings: { mcpToolName: 'projects_list', voiceClientToolName: 'projects_list' },
    title: 'List projects',
    sideEffectClass: 'read',
    description:
      'List the projects the person added, with resolved hosting providers and the worktrees already known here. worktrees: null means they have not been looked up; read scm.status.snapshot with detail: facts for one checkout. Folders only a Session brought are listed with includeUnlisted (listed: false). Add one with projects.visibility.set hidden:false.',
    safety: 'safe',
    executionPlacement: 'account',
    placements: [],
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See your Projects, their hosting providers and the worktrees already known.',
      title: 'List projects',
      fields: [
        { path: 'serverId', title: 'Home id', widget: 'text' },
        { path: 'machineId', title: 'Machine id', widget: 'text' },
        { path: 'limit', title: 'Limit', widget: 'number' },
        { path: 'includeHidden', title: 'Include hidden projects', widget: 'boolean' },
        { path: 'includeUnlisted', title: 'Include folders from your sessions', widget: 'boolean' },
      ],
    },
    outputSchema: ProjectsListOutputV1Schema,
    inputSchema: ProjectsListInputSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['projects', 'list'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'projects.open', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: ['ui'], machineAdmission: 'requester_use' },
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } },
    titleKey: "projects.open.title",
    title: 'Open a project',
    description: 'Prepare the selected checkout on the exact Machine and return its browse address without starting an Agent. Setup requires separate approval; client focus is optional and requires a mounted client.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: false,
    executionPlacement: 'machine',
    placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'projects_open', voiceClientToolName: 'projects_open' },
    cli: { commands: [{ path: ['projects', 'open'], visibility: 'canonical' }], acceptsServerId: true, requiresServerId: true },
    inputSchema: OpenProjectInputV1Schema,
    outputSchema: OpenProjectResultV1Schema,
    approvalPresentation: { summary: (input, context) => {
      const parsed = OpenProjectInputV1Schema.safeParse(input);
      if (!parsed.success) return null;
      const { source, machineId, materialization: choice } = parsed.data;
      let summary: string;
      if (source.kind === 'source' && source.checkoutPath !== undefined) {
        summary = phrase(context, 'Attach {repository} at {checkoutPath} on Machine {machineId}.', {
          repository: source.selector.repository.nameWithOwner, checkoutPath: source.checkoutPath, machineId,
        });
      } else if (choice.kind === 'clone') {
        summary = [
          phrase(context, 'Clone on Machine {machineId}.', { machineId }),
          phrase(context, 'Destination folder: {destinationParentPath}; checkout: {destinationDirectoryName}.', {
            destinationParentPath: choice.destinationParentPath, destinationDirectoryName: choice.destinationDirectoryName,
          }),
        ].join(' ');
      } else {
        return null;
      }
      return `${summary} ${phrase(context, 'Project setup requires separate approval.')}`;
    } },
    inputHints: {
      description: 'Prepare the selected checkout on its Machine so you can open it.',
      title: 'Open a project',
      fields: [
        { path: 'serverId', title: 'Home id', widget: 'text', required: true },
        { path: 'machineId', title: 'Machine id', widget: 'text', required: true },
        { path: 'source', title: 'Source', widget: 'json', required: true },
        { path: 'ref', title: 'Branch or ref', widget: 'text' },
        { path: 'subdir', title: 'Project subdirectory', widget: 'text' },
        { path: 'materialization', title: 'Checkout choice', widget: 'json', required: true },
      ],
    },
    examples: { voice: { argsExample: '{"serverId":"{{serverId}}","machineId":"{{machineId}}","source":{"kind":"folder","path":"/workspace/project"},"materialization":{"kind":"attach"}}' } },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const PROJECT_CONTEXT_ACTION_SPECS: ReturnType<typeof createProjectContextActionSpecs> = lazyActionSpecArray(createProjectContextActionSpecs);

