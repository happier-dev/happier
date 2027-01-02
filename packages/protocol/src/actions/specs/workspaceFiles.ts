import { projectWorkspaceFileEditHistory } from '../workspaceFileEditHistory.js';
import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { DaemonWorkspaceFileExecRequestSchema, DaemonWorkspaceFileExecResultSchema, DaemonWorkspaceFileSearchRequestSchema,
  DaemonWorkspaceFileSearchResponseSchema } from '../../machines/workspaceFiles.js';
import { DaemonWorkspaceFileReplacePreviewRequestSchema, DaemonWorkspaceFileReplacePreviewResponseSchema, DaemonWorkspaceFileReplaceApplyRequestSchema, DaemonWorkspaceFileReplaceApplyResponseSchema, WorkspaceFileReplaceOperationSchema, WorkspaceFileRestoreOperationSchema } from '../../machines/workspaceFiles.js';
import { ActionOperationGetV1RequestSchema } from '../operations/v1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { WORKSPACE_FILES_EXEC_ACTION_ID_V1 } from '../actionIds.js';
import type { PreNormalizedActionSpec } from './definition.js';


export const WorkspaceFilesReplacePreviewActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...DaemonWorkspaceFileReplacePreviewRequestSchema.shape,
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));
export const WorkspaceFilesReplaceActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...DaemonWorkspaceFileReplaceApplyRequestSchema.shape,
  operation: z.discriminatedUnion('kind', [WorkspaceFileReplaceOperationSchema, WorkspaceFileRestoreOperationSchema]),
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));
export type WorkspaceFilesReplacePreviewActionInput = z.infer<typeof WorkspaceFilesReplacePreviewActionInputSchema>;
export type WorkspaceFilesReplaceActionInput = z.infer<typeof WorkspaceFilesReplaceActionInputSchema>;
export const WorkspaceFilesReplaceActionOutputSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  DaemonWorkspaceFileReplaceApplyResponseSchema,
  z.strictObject({ operation: ActionOperationGetV1RequestSchema }),
])));

export const WorkspaceFilesSearchActionInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonWorkspaceFileSearchRequestSchema, {
  machineId: z.string().check(z.trim(), z.minLength(1)),
})));

function createWorkspaceFileActionSpecs() {
  return Object.freeze([
  {
    id: WORKSPACE_FILES_EXEC_ACTION_ID_V1, executionPlacement: 'machine', approval: { result: 'required' },
    title: 'Run a shell command in the Session workspace',
    description: 'Run a shell command in the calling Session’s managed workspace. The exit code and bounded output tails are returned. The optional cwd is relative to that workspace.',
    inputHints: { description: 'Run a shell command in the Session’s managed workspace. See its exit status and the end of its output.', fields: [], },
    sideEffectClass: 'danger', changesAccount: false, safety: 'danger', placements: [],
    workspaceWrite: true,
    sessionAllowedOutcome: false,
    bindings: { mcpToolName: 'workspace_files_exec', rpcMethod: RPC_METHODS.DAEMON_WORKSPACE_FILES_EXEC },
    surfaces: { ui: false, voice: false, agent: true, mcp: true, cli: false, rpc: true },
    approvalPresentation: { codeInputPaths: ['command'] },
    inputSchema: z.strictObject({
      ...DaemonWorkspaceFileExecRequestSchema.shape,
      workspace: z.optional(DaemonWorkspaceFileExecRequestSchema.shape.workspace),
      machineId: z.string().check(z.trim(), z.minLength(1)),
    }),
    contextualDefaults: { rootPath: 'current_session_root' },
    outputSchema: DaemonWorkspaceFileExecResultSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.files.search', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'Search text in workspace files',
    description: 'Search the addressed machine workspace and return one bounded page of grouped text matches with explicit coverage. Refine the query when hasMore is true. Machine and root default to the calling session; supply both for another Machine or outside a session.',
    sideEffectClass: 'read',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'workspace_files_search' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Find text across files in a workspace on the selected Machine.', title: 'Search text in workspace files', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'rootPath', title: 'Workspace root', widget: 'text' },
      { path: 'query', title: 'Search text', widget: 'text' },
      { path: 'matchCase', title: 'Match case', widget: 'boolean' },
      { path: 'regex', title: 'Regular expression', widget: 'boolean' },
      { path: 'includeHidden', title: 'Include hidden files', widget: 'boolean' },
    ] },
    inputSchema: WorkspaceFilesSearchActionInputSchema,
    contextualDefaults: { rootPath: 'current_session_root' },
    outputSchema: DaemonWorkspaceFileSearchResponseSchema,
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.files.replace.preview', executionPlacement: 'machine', approval: { result: 'required' },
    title: 'Preview replacement in workspace files',
    description: 'Review matching text and raw file hashes before applying a single-line replacement. Continue with the returned cursor when hasMore is true. Machine and root default to the calling session; supply both for another Machine or outside a session.',
    contextualDefaults: { rootPath: 'current_session_root' },
    sideEffectClass: 'read', safety: 'safe', placements: [],
    bindings: { mcpToolName: 'workspace_files_replace_preview', rpcMethod: RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: WorkspaceFilesReplacePreviewActionInputSchema,
    outputSchema: DaemonWorkspaceFileReplacePreviewResponseSchema,
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
    inputHints: { description: 'See matching text and review a replacement before any file changes.', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'rootPath', title: 'Workspace root', widget: 'text' },
      { path: 'query', title: 'Search text', widget: 'text' },
      { path: 'replacement', title: 'Replacement text', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'workspace.files.replace', executionPlacement: 'machine', approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' },
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } },
    title: 'Replace text in workspace files',
    description: 'Apply a reviewed replacement or restore its inverse edits only when the raw file hashes still match. Machine and root default to the calling session; supply both for another Machine or outside a session.',
    contextualDefaults: { rootPath: 'current_session_root' },
    sideEffectClass: 'danger', changesAccount: false, safety: 'danger', placements: [],
    workspaceWrite: true,
    bindings: { mcpToolName: 'workspace_files_replace', sdkMethod: 'workspace.files.replace.apply', rpcMethod: RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: WorkspaceFilesReplaceActionInputSchema,
    outputSchema: WorkspaceFilesReplaceActionOutputSchema,
    sessionAllowedOutcome: projectWorkspaceFileEditHistory,
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
    inputHints: { description: 'Apply the reviewed text replacement or undo it if the files still match the reviewed versions.', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'rootPath', title: 'Workspace root', widget: 'text' },
      { path: 'operation', title: 'Guarded replacement or restore', widget: 'json' },
    ] },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const WORKSPACE_FILE_ACTION_SPECS: ReturnType<typeof createWorkspaceFileActionSpecs> = lazyActionSpecArray(createWorkspaceFileActionSpecs);

