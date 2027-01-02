import { projectSessionAllowedItems, sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1, WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS } from '../actionIds.js';
import { WorkspaceSyncConflictResolveActionInputV1Schema, WorkspaceSyncConflictsListActionInputV1Schema, WorkspaceSyncConflictInspectActionInputV1Schema, WorkspaceSyncRelationshipsListActionInputV1Schema, WorkspaceSyncRelationshipsListActionOutputV1Schema, WORKSPACE_SYNC_RELATIONSHIP_WRITE_ACTION_INPUT_SCHEMAS_V1, WorkspaceSyncRelationshipCreateResultV1Schema, WorkspaceSyncRelationshipDisableActionInputV1Schema, WorkspaceSyncRelationshipDisableActionOutputV1Schema, WorkspaceSyncRelationshipEnableActionInputV1Schema, WorkspaceSyncRelationshipEnableActionOutputV1Schema, WorkspaceSyncRelationshipFlushActionInputV1Schema, WorkspaceSyncRelationshipFlushActionOutputV1Schema, WorkspaceSyncRelationshipTerminateActionInputV1Schema, WorkspaceSyncRelationshipTerminateActionOutputV1Schema, WorkspaceSyncConflictResolutionResultV1Schema, computeWorkspaceSyncPolicyDigest } from '../../sessions/control/handoff/workspaceSyncSchemas.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { readNonEmptyString, readRecord } from '../../inputs/inputRecords.js';
import type { PreNormalizedActionSpec } from './definition.js';

function projectRelationshipCreated(result: ActionExecuteResult): 'done' | undefined {
  if (!result.ok) return;
  const settled = WorkspaceSyncRelationshipCreateResultV1Schema.safeParse(result.result);
  if (settled.success && settled.data.created) return 'done';
}

function createWorkspaceSyncActionSpecs() {
  const controllerMachineRuntimeDemandForInput: NonNullable<PreNormalizedActionSpec['machineRuntimeDemandForInput']> = (input, context) => {
    const machineId = readNonEmptyString(readRecord(input).controllerMachineId);
    return machineId ? { target: { kind: 'machine', machineId }, ...(context.serverId ? { serverId: context.serverId } : {}) } : null;
  };
  const relationshipControlExecution = { executionPlacement: 'machine', originalExecution: { accountRoot: 'allowed',
    requesterCredentials: 'none' },
    machineRuntimeDemandForInput: controllerMachineRuntimeDemandForInput,
  } satisfies Pick<PreNormalizedActionSpec, 'executionPlacement' | 'originalExecution' | 'machineRuntimeDemandForInput'>;
  const relationshipCreate = {
    id: 'workspace.sync.relationship.create', executionPlacement: 'machine', sideEffectClass: 'danger', changesAccount: true, approval: {result: 'required',flow: 'deferred'},
    workspaceWrite: true,
    // A finished link names both folders, and an unknown outcome is looked up again with this input.
    approvalPresentation: { retainInputOnSettlement: true },
    originalExecution: { accountRoot: 'allowed' },
    bindings: { mcpToolName: 'workspace_sync_relationship_create', rpcMethod: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE },
    operation: {
      version: 1,
      visibility: 'activity',
      progress: 'reported',
      presentation: { onStart: 'current' },
    },
    title: 'Add machine to workspace',
    description: 'Link a workspace to a folder on the machine you choose, which can be the one it is on. Attaching an existing folder preserves its contents; creating from this workspace replaces files with the same name and keeps the rest, unless the mode mirrors exactly.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      title: 'Add a machine to this workspace',
      description: 'Links this workspace to a folder on the machine you choose.',
      fields: [
        { path: 'sourceWorkspaceRefId', title: 'Source workspace id', widget: 'text', required: true },
        { path: 'targetMachineId', title: 'Destination machine id', widget: 'text', required: true },
        { path: 'targetPath', title: 'Destination folder', widget: 'text', required: true },
        { path: 'mode', title: 'Sync mode', widget: 'select', options: [
          { value: 'keep_synced', label: 'Keep updated', labelKey: 'workspaceSync.mode.keepSynced' },
          { value: 'mirror_exactly', label: 'Mirror exactly', labelKey: 'workspaceSync.mode.mirrorExactly' },
          { value: 'keep_both_in_sync', label: 'Keep both in sync', labelKey: 'workspaceSync.mode.keepBothInSync' },
        ], required: true },
        { path: 'destinationIntent', title: 'Folder setup', widget: 'select', options: [
          { value: 'use_existing', label: 'Use existing folder', labelKey: 'settingsSession.handoff.targetBootstrap.useExistingTitle' },
          { value: 'materialize_from_source_workspace', label: 'Prepare from this workspace', labelKey: 'settingsSession.handoff.targetBootstrap.materializeTitle' },
        ], required: true },
        { path: 'contentPolicy', title: 'Content policy', widget: 'select', required: true, options: [
          {
            label: 'Git-tracked files',
            description: 'Sync the Git worktree while respecting ignore rules.',
            value: {
              v: 1,
              selection: 'git_worktree',
              extraIgnorePatterns: [],
              extraIncludePatterns: [],
              policyDigest: computeWorkspaceSyncPolicyDigest({
                v: 1, selection: 'git_worktree', extraIgnorePatterns: [], extraIncludePatterns: [],
              }),
            },
          },
          {
            label: 'All files',
            description: 'Sync every file except explicit exclusions.',
            value: {
              v: 1,
              selection: 'all_files',
              extraIgnorePatterns: [],
              extraIncludePatterns: [],
              policyDigest: computeWorkspaceSyncPolicyDigest({
                v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [],
              }),
            },
          },
        ] },
      ],
    },
    outputSchema: WorkspaceSyncRelationshipCreateResultV1Schema,
    sessionAllowedOutcome: projectRelationshipCreated,
    inputSchema: WORKSPACE_SYNC_RELATIONSHIP_WRITE_ACTION_INPUT_SCHEMAS_V1['workspace.sync.relationship.create'],
  } satisfies PreNormalizedActionSpec;

  return Object.freeze([
  {
    id: 'workspace.sync.conflict.resolve', executionPlacement: 'machine',
    // It writes one of the linked folders in this person's name, so a controller somebody shared needs what the link needed.
    originalExecution: { accountRoot: 'allowed', machineAdmission: 'requester_manage' },
    machineRuntimeDemandForInput: controllerMachineRuntimeDemandForInput,
    sideEffectClass: 'danger', changesAccount: false, approval: {result: 'required',flow: 'deferred'},
    workspaceWrite: true,
    // The review names the file and both versions in words; what the yes is bound to stays readable below it.
    approvalPresentation: { technicalInputPaths: ['controllerMachineId', 'hubWorkspaceRefId', 'source', 'targets', 'relationshipIds', 'alternatives'] },
    operation: {
      version: 1,
      visibility: 'activity',
      progress: 'reported',
      presentation: { onStart: 'current' },
    },
    title: 'Resolve workspace conflict',
    description: 'Apply the exact reviewed workspace entry to the explicitly approved current destinations.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'workspace_sync_conflict_resolve' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Settle a conflict between linked folders by keeping the version you reviewed.',
      title: 'Resolve workspace conflict',
      fields: [
        { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
        { path: 'hubWorkspaceRefId', title: 'Hub workspace ref id', widget: 'text', required: true },
        { path: 'path', title: 'Conflict path', widget: 'text', required: true },
        { path: 'source', title: 'Reviewed source', widget: 'json', required: true },
        { path: 'targets', title: 'Approved destinations', widget: 'json', required: true },
        { path: 'relationshipIds', title: 'Relationship ids', widget: 'json', required: true },
        { path: 'strategy', title: 'Resolution strategy', widget: 'select', options: [{ value: 'use_source', label: 'Use reviewed source' }, { value: 'keep_both', label: 'Use source and keep alternatives' }], required: true },
      ],
    },
    outputSchema: WorkspaceSyncConflictResolutionResultV1Schema,
    sessionAllowedOutcome: sessionAllowedReceipt(WorkspaceSyncConflictResolutionResultV1Schema, receipt =>
      projectSessionAllowedItems([
        ...receipt.endpoints.map(item => item.status),
        ...(receipt.preserved ?? []).map(item => item.outcome.status),
      ], status => {
        if (status === 'applied' || status === 'applied_paused' || status === 'preserved') return 'done';
        if (status === 'unknown' || status === 'recovery_needed') return 'unknown';
      })),
    inputSchema: WorkspaceSyncConflictResolveActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  relationshipCreate,
  {
    ...relationshipCreate,
    id: 'workspace.sync.relationship.replace', changesAccount: true,
    // It has no computer method of its own to take the access from, so it names what creating the link needs.
    originalExecution: { ...relationshipCreate.originalExecution, machineAdmission: 'requester_manage' },
    titleKey: "workspaceSync.replace.title",
    title: 'Replace workspace sync link',
    description: 'Stop the selected link and start a new synchronization history with the reviewed mode and content policy. Both folders stay in place.',
    bindings: { mcpToolName: 'workspace_sync_relationship_replace' },
    inputHints: {
      ...relationshipCreate.inputHints,
      title: 'Replace workspace sync link',
      description: 'Replaces the selected link with a new mode or content policy while preserving both folders.',
      fields: [
        { path: 'replaceRelationshipId', title: 'Link to replace', widget: 'text', required: true },
        ...relationshipCreate.inputHints.fields.filter(field => field.path !== 'destinationIntent'),
        { path: 'destinationIntent', title: 'Destination', widget: 'select', required: true,
          options: [{ value: 'use_existing', label: 'Keep existing folders' }] },
      ],
    },
    inputSchema: WORKSPACE_SYNC_RELATIONSHIP_WRITE_ACTION_INPUT_SCHEMAS_V1['workspace.sync.relationship.replace'],
    outputSchema: WorkspaceSyncRelationshipCreateResultV1Schema,
    sessionAllowedOutcome: projectRelationshipCreated,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.relationship.disable', ...relationshipControlExecution, sideEffectClass: 'danger', changesAccount: true, approval: { result: 'required', flow: 'deferred' },
    approvalPolicy: { uiConfirmation: 'direct' }, workspaceWrite: true,
    title: 'Pause workspace sync', description: 'Pause automatic syncing between two linked folders.',
    safety: 'danger', placements: [], bindings: { mcpToolName: 'workspace_sync_relationship_disable',
      rpcMethod: WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS['workspace.sync.relationship.disable'] },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Pause automatic syncing until it is resumed.', fields: [
      { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
      { path: 'relationshipId', title: 'Linked folders id', widget: 'text', required: true },
    ] },
    outputSchema: WorkspaceSyncRelationshipDisableActionOutputV1Schema,
    inputSchema: WorkspaceSyncRelationshipDisableActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.relationship.enable', ...relationshipControlExecution, sideEffectClass: 'danger', changesAccount: true, approval: { result: 'required', flow: 'deferred' },
    approvalPolicy: { uiConfirmation: 'direct' }, workspaceWrite: true,
    title: 'Resume workspace sync', description: 'Resume automatic syncing between two linked folders.',
    safety: 'danger', placements: [], bindings: { mcpToolName: 'workspace_sync_relationship_enable',
      rpcMethod: WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS['workspace.sync.relationship.enable'] },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Resume automatic syncing between these linked folders.', fields: [
      { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
      { path: 'relationshipId', title: 'Linked folders id', widget: 'text', required: true },
    ] },
    outputSchema: WorkspaceSyncRelationshipEnableActionOutputV1Schema,
    inputSchema: WorkspaceSyncRelationshipEnableActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.relationship.flush', ...relationshipControlExecution, sideEffectClass: 'danger', changesAccount: false, approval: { result: 'required', flow: 'deferred' },
    approvalPolicy: { uiConfirmation: 'direct' }, workspaceWrite: true,
    title: 'Sync workspace now', description: 'Run one synchronization cycle between two linked folders.',
    safety: 'danger', placements: [], bindings: { mcpToolName: 'workspace_sync_relationship_flush',
      rpcMethod: WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS['workspace.sync.relationship.flush'] },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Synchronize these linked folders now.', fields: [
      { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
      { path: 'relationshipId', title: 'Linked folders id', widget: 'text', required: true },
    ] },
    outputSchema: WorkspaceSyncRelationshipFlushActionOutputV1Schema,
    // The engine reports current status, which can be identical after a no-op sync.
    sessionAllowedOutcome: false,
    inputSchema: WorkspaceSyncRelationshipFlushActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.relationship.terminate', ...relationshipControlExecution, sideEffectClass: 'danger', changesAccount: true, approval: { result: 'required', flow: 'deferred' },
    approvalPolicy: { uiConfirmation: 'policy' },
    // The person decides on what happens to the folders, not on the Action's name.
    approvalPresentation: { summary: () => 'Sync will stop and the link between these folders will be removed. Files in both workspaces stay in place.' },
    workspaceWrite: true,
    title: 'Stop workspace sync',
    description: 'Permanently stop syncing two linked folders without deleting either one.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'workspace_sync_relationship_terminate',
      rpcMethod: WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS['workspace.sync.relationship.terminate'] },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      title: 'Stop workspace sync',
      description: 'Sync will stop and the link between these folders will be removed. Files in both workspaces stay in place.',
      fields: [
        { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
        { path: 'relationshipId', title: 'Linked folders id', widget: 'text', required: true },
      ],
    },
    outputSchema: WorkspaceSyncRelationshipTerminateActionOutputV1Schema,
    inputSchema: WorkspaceSyncRelationshipTerminateActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.relationships.list', executionPlacement: 'account', sideEffectClass: 'read', approval: {result: 'required'},
    title: 'List linked workspace relationships',
    description: 'List linked workspace relationships and their current sync status on the exact controller. Missing status stays unknown, never zero.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'workspace_sync_relationships_list' },
    examples: {
      mcp: { argsExample: '{"controllerMachineId":"{{machineId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See which folders are linked across your machines and whether they are in sync.',
      title: 'List linked workspace relationships',
      fields: [
        { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text' },
        { path: 'workspaceRefId', title: 'Workspace ref id', widget: 'text' },
      ],
    },
    outputSchema: WorkspaceSyncRelationshipsListActionOutputV1Schema,
    inputSchema: WorkspaceSyncRelationshipsListActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.sync.conflicts.list', returnsContent: 'none', executionPlacement: 'account', sideEffectClass: 'read', approval: {result: 'required'},
    title: 'List workspace sync conflicts',
    description: 'Read one bounded conflict page for a linked workspace relationship. Pages keep their cursor; coverage can be partial.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'workspace_sync_conflicts_list' },
    examples: {
      mcp: { argsExample: '{"controllerMachineId":"{{machineId}}","relationshipId":"{{relationshipId}}","limit":50}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See the files that changed in more than one linked folder.',
      title: 'List workspace sync conflicts',
      fields: [
        { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text', required: true },
        { path: 'relationshipId', title: 'Linked folders id', widget: 'text', required: true },
        { path: 'limit', title: 'Limit', widget: 'integer', required: true },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: WorkspaceSyncConflictsListActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1, returnsContent: 'files', executionPlacement: 'account', sideEffectClass: 'read', approval: {result: 'required'},
    // The controller computer reads the other folder in this person's name, so their signed request goes there.
    originalExecution: { accountRoot: 'allowed', requesterCredentials: 'none', machineAdmission: 'requester_use' },
    title: 'Inspect workspace sync conflict',
    description: 'Inspect the current endpoint versions of a linked workspace path. Reads current bytes, not history; coverage can be partial.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'workspace_sync_conflict_inspect' },
    examples: {
      mcp: { argsExample: '{"controllerMachineId":"{{machineId}}","workspaceRefId":"{{workspaceRefId}}","path":"src/index.ts"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Compare the versions of a file that changed in more than one linked folder.',
      title: 'Inspect workspace sync conflict',
      fields: [
        { path: 'controllerMachineId', title: 'Controller machine id', widget: 'text' },
        { path: 'workspaceRefId', title: 'Workspace ref id', widget: 'text', required: true },
        { path: 'path', title: 'Conflict path', widget: 'text', required: true },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: WorkspaceSyncConflictInspectActionInputV1Schema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const WORKSPACE_SYNC_ACTION_SPECS: ReturnType<typeof createWorkspaceSyncActionSpecs> = lazyActionSpecArray(createWorkspaceSyncActionSpecs);

