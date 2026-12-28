import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { isRpcError, isRpcMethodNotFoundError, readRpcErrorCode, RPC_ERROR_CODES } from '../rpc/errorIdentity.js';
import { MachineAvailabilityDiagnosticV1Schema } from '../machines/machineAccessV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ActionFailureCauseV1Schema, projectActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import type { ActionExecuteFailure } from '../actions/executor/types.js';
import { ScmRepositoryCloneSourceV1Schema, ScmRepositoryCloneInputSchema, ScmRepositoryContainedSubdirV1Schema } from '../scm/repositoryClone.js';
import { ScmWorktreeIncludeSummarySchema } from '../scm/worktrees.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { GitHubAppCloneSelectionV1Schema } from '../identity/githubApps.js';
import { SessionAuthoringCheckoutCreationDraftV1Schema } from '../sessions/authoring/creationFieldsV1.js';
import { HandoffWorkspaceActionV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { INSTALLATION_KEY_REFUSAL_CODES_V1, installationKeyRefusedMessage, isInstallationKeyRefusalV1 } from '../sessions/creation/sessionMachineEncryptionAdmission.js';
import { WorkspaceAddressV2Schema, ManagedWorkspaceRefV2WriteSchema, WorkspaceRefV1WriteSchema, WorkspaceProjectFactsV1Schema } from '../workspaces/workspaceRefV1.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { WorkspacePathSpellingV1Schema } from '../workspaces/workspacePathSpellingV1.js';
import { ProjectSourceRepositorySelectorV1Schema } from './sources/projectSourceV1.js';
import { WorkspaceManifestSchema, WorkspaceManifestRelativePathSchema } from '../workspaces/manifestSchema.js';
import { OpenProjectRefusalV1Schema } from './openProjectRefusalV1.js';
import { ProjectAccountWorkspaceRefV1Schema } from './projectAccountRowsV1.js';

export { OpenProjectRefusalV1Schema } from './openProjectRefusalV1.js';

const IdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const PathSchema = lazyZodSchema(() => WorkspacePathSpellingV1Schema.check(z.refine(value => !value.includes('\0'))));
const OpenManagedTargetSchema = lazyZodSchema(() => z.pick(ManagedWorkspaceRefV2WriteSchema, { managedId: true, controller: true }));

/** Closed choices consumed by the incumbent SCM and Sync realization owners. */
export const WorkspaceActivationRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('attach'), targetManaged: z.optional(OpenManagedTargetSchema) }),
  z.strictObject({
    kind: z.literal('worktree'),
    checkout: SessionAuthoringCheckoutCreationDraftV1Schema,
    targetPath: z.optional(PathSchema),
  }),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.pick(ScmRepositoryCloneInputSchema, { destinationParentPath: true, destinationDirectoryName: true, initialCheckout: true, authentication: true }), {
    kind: z.literal('clone'),
    /** Session creation only; the destination Machine supplies its requester-owned repository scope. */
    managedSessionCheckout: z.optional(z.literal(true)),
    /** An account reference only; host-side selection materializes credentials. */
    gitAccount: z.optional(asProtocolZod(QualifiedConnectedAccountRefSchema)),
    gitHubApp: z.optional(GitHubAppCloneSelectionV1Schema),
  })),
  z.strictObject({
    kind: z.literal('sync'),
    targetPath: PathSchema,
    targetManaged: z.optional(OpenManagedTargetSchema),
    workspaceAction: HandoffWorkspaceActionV1Schema.check(z.refine(action => action.kind !== 'none')),
  }),
]).check(z.refine(value => value.kind !== 'clone'
  || value.gitAccount === undefined && value.gitHubApp === undefined
  || value.authentication === 'connected_account'))
  .check(z.refine(value => value.kind !== 'clone' || value.gitAccount === undefined || value.gitHubApp === undefined)));
export type WorkspaceActivationRequestV1 = z.infer<typeof WorkspaceActivationRequestV1Schema>;

export const OpenProjectInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: IdSchema,
  machineId: IdSchema,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('workspace'), workspaceId: IdSchema, checkout: z.optional(WorkspaceAddressV2Schema) }),
    z.strictObject({ kind: z.literal('folder'), path: PathSchema }),
    z.strictObject({
      kind: z.literal('source'), id: IdSchema, revision: z.number().check(z.int(), z.positive()),
      selector: ProjectSourceRepositorySelectorV1Schema,
      defaultRef: z.optional(IdSchema), subdir: z.optional(ScmRepositoryContainedSubdirV1Schema),
      checkout: z.optional(WorkspaceAddressV2Schema),
      /** Explicit folder already chosen for this Source, before a Workspace row exists. */
      checkoutPath: z.optional(PathSchema),
    }),
    z.strictObject({ kind: z.literal('repository'), selector: ProjectSourceRepositorySelectorV1Schema }),
  ]),
  ref: z.optional(IdSchema),
  subdir: z.optional(ScmRepositoryContainedSubdirV1Schema),
  materialization: WorkspaceActivationRequestV1Schema,
  /** Opt-in facts from the admitted attached folder, before destination clone effects. */
  cloneSource: z.optional(z.literal(true)),
  /** Returns the copied, skipped and refused files when a new worktree reports them. */
  includeWorktreeSummary: z.optional(z.literal(true)),
}).check(z.superRefine((input, context) => {
  if (input.cloneSource && input.materialization.kind !== 'attach') {
    context.addIssue({ code: 'custom', path: ['cloneSource'], message: 'Clone source facts require attachment' });
  }
  if ((input.materialization.kind === 'attach' || input.materialization.kind === 'sync') && input.materialization.targetManaged
    && input.materialization.targetManaged.controller.machineId !== input.machineId) {
    context.addIssue({ code: "custom", path: ['materialization', 'targetManaged'], message: 'Native destination must match its controller Machine' });
  }
  if (input.materialization.kind === 'attach' && input.materialization.targetManaged && (input.source.kind !== 'folder' || input.cloneSource)) {
    context.addIssue({ code: 'custom', path: ['materialization', 'targetManaged'], message: 'Native attachment selects a folder' });
  }
  if (input.source.kind === 'source' && input.source.checkoutPath !== undefined
    && (input.materialization.kind !== 'attach' || input.source.checkout !== undefined)) {
    context.addIssue({ code: 'custom', path: ['source', 'checkoutPath'], message: 'An existing folder is a single attachment choice' });
  }
  if ((input.source.kind === 'workspace' || input.source.kind === 'source') && input.source.checkout) {
    if (input.source.checkout.serverId !== input.serverId
      || input.source.kind === 'workspace' && input.source.checkout.workspaceId !== input.source.workspaceId) {
      context.addIssue({ code: "custom", path: ['source', 'checkout'], message: 'Checkout must match the selected Home and Workspace' });
    }
  }
})));
export type OpenProjectInputV1 = z.infer<typeof OpenProjectInputV1Schema>;

/** Where Open and app starters suggest placing new checkouts on a Machine. */
export function projectCheckoutParentPath(homeDir: string): string {
  return `${homeDir.replace(/[\\/]+$/u, '')}/src`;
}

/** Known checkout rows guide the suggestion. Open checks destination availability at execution. */
export function suggestProjectOpenCloneDestinationV1(input: Readonly<{
  machineId: string | null;
  name: string;
  checkouts: readonly Pick<WorkspaceRefV1, 'machineId' | 'rootPath'>[];
  occupiedPaths?: readonly string[];
}> & ({ homeDir: string; destinationParentPath?: never } | { destinationParentPath: string; homeDir?: never })): Pick<Extract<WorkspaceActivationRequestV1, { kind: 'clone' }>, 'destinationParentPath' | 'destinationDirectoryName'> {
  const comparable = (path: string) => path.replace(/\\/gu, '/').replace(/\/+$/u, '');
  const taken = new Set(input.checkouts.filter(ref => ref.machineId === input.machineId).map(ref => comparable(ref.rootPath)));
  for (const path of input.occupiedPaths ?? []) taken.add(comparable(path));
  const destinationParentPath = input.homeDir === undefined ? input.destinationParentPath : projectCheckoutParentPath(input.homeDir);
  let destinationDirectoryName = input.name;
  for (let suffix = 2; taken.has(comparable(`${destinationParentPath}/${destinationDirectoryName}`)); suffix += 1) {
    destinationDirectoryName = `${input.name}-${suffix}`;
  }
  return { destinationParentPath, destinationDirectoryName };
}

export const OpenProjectResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('opened'), workspace: WorkspaceAddressV2Schema, directory: PathSchema,
    setup: z.enum(['notRequired', 'approvalRequired', 'prepared', 'failed']),
    facts: z.optional(WorkspaceProjectFactsV1Schema),
    cloneSource: z.optional(ScmRepositoryCloneSourceV1Schema),
    worktreeInclude: z.optional(ScmWorktreeIncludeSummarySchema),
    /** The attached folder belongs to no repository, so no ignore rules can choose its files. */
    noRepository: z.optional(z.literal(true)),
    copyOnceBaseline: z.optional(WorkspaceManifestSchema),
    copyOnceExcludedPaths: z.optional(z.readonly(z.array(WorkspaceManifestRelativePathSchema))),
    copyCleanupFailure: z.optional(ActionFailureCauseV1Schema),
    /** What this Open changed in the Projects of an encrypted guest, for their own device to save. */
    accountRows: z.optional(z.array(ProjectAccountWorkspaceRefV1Schema)),
  }),
  z.strictObject({ kind: z.literal('ambiguous'), candidates: z.array(WorkspaceRefV1WriteSchema) }),
  OpenProjectRefusalV1Schema,
  z.strictObject({ kind: z.literal('outcomeUnknown'), operationId: z.optional(IdSchema), failureCause: z.optional(ActionFailureCauseV1Schema) }),
]));
export type OpenProjectResultV1 = z.infer<typeof OpenProjectResultV1Schema>;

const UNSENT_PROJECT_OPEN_PRESERVED_RPC_CODES: ReadonlySet<string> = new Set([
  ...INSTALLATION_KEY_REFUSAL_CODES_V1,
  RPC_ERROR_CODES.UPDATE_REQUIRED,
  RPC_ERROR_CODES.FORBIDDEN,
  RPC_ERROR_CODES.MACHINE_ROLE_INACTIVE,
  RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED,
  RPC_ERROR_CODES.TEAM_AUTHENTICATION_UNAVAILABLE,
]);

export function readProjectOpenUnsentRefusalV1(error: unknown): z.infer<typeof OpenProjectRefusalV1Schema> {
  const rpcCode = readRpcErrorCode(error);
  const availability = MachineAvailabilityDiagnosticV1Schema.safeParse(isRpcError(error) ? error.details : undefined);
  const code = isRpcMethodNotFoundError(error)
    ? RPC_ERROR_CODES.UPDATE_REQUIRED
    : rpcCode && UNSENT_PROJECT_OPEN_PRESERVED_RPC_CODES.has(rpcCode)
      ? rpcCode
      : availability.success ? availability.data.reason : 'machine_unreachable';
  return {
    kind: 'refused',
    code,
    effectAttempted: false,
    failureCause: projectActionFailureCauseV1(
      error !== undefined && error !== null ? error : { ok: false, errorCode: code, error: code },
      'projects.open.transport',
    ),
  };
}

/** Recovery guidance for checkout choices that can be reviewed and retried. */
export function readProjectOpenRefusalGuidanceV1(code: string): string | undefined {
  if (isInstallationKeyRefusalV1(code)) return installationKeyRefusedMessage('that computer');
  switch (code) {
    case 'invalid_materialization': return 'Review the source and checkout options, then try opening the project again.';
    case 'git_selection_unavailable': return 'The source folder is not a Git checkout. Choose All files and try again.';
    case 'source_selection_changed': return 'The project source changed. Review the current source, then try opening the project again.';
    default: return undefined;
  }
}

/** Settlement and operation history retain the same typed Open refusal in details. */
export function projectOpenProjectRefusalV1(result: z.infer<typeof OpenProjectRefusalV1Schema>):
  ActionExecuteFailure & Readonly<{ details: z.infer<typeof OpenProjectRefusalV1Schema> }> {
  return { ok: false, errorCode: result.code,
    error: result.message ?? result.remediation?.label ?? readProjectOpenRefusalGuidanceV1(result.code) ?? result.code, details: result,
    ...(result.effectAttempted !== undefined ? { effectAttempted: result.effectAttempted } : {}),
    ...(result.failureCause ? { failureCause: result.failureCause } : {}) };
}

/** Private source-host acknowledgement; target Open still validates and accepts its local directory. */
export const ProjectOpenSyncMaterializationResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('materialized'), copyOnceBaseline: z.optional(WorkspaceManifestSchema),
    copyOnceExcludedPaths: z.optional(z.readonly(z.array(WorkspaceManifestRelativePathSchema))),
    copyCleanupFailure: z.optional(ActionFailureCauseV1Schema) }),
  // The SOURCE owner's typed cause travels to the opening Machine unchanged.
  z.strictObject({ kind: z.literal('refused'), code: IdSchema, message: z.optional(z.string()), failureCause: z.optional(ActionFailureCauseV1Schema) }),
  z.strictObject({ kind: z.literal('outcomeUnknown'), failureCause: z.optional(ActionFailureCauseV1Schema) }),
]));
export type ProjectOpenSyncMaterializationResultV1 = z.infer<typeof ProjectOpenSyncMaterializationResultV1Schema>;
