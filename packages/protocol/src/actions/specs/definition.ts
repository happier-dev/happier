import type { RequesterAccountContentDemand } from '../../auth/accountApiTokenCredentialV1.js';
import type { ApprovalActionReference, WorkflowTriggerApprovalLabels } from '../actionApprovalPresentation.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { InputPathSchema } from '../../inputs/inputPredicates.js';
import { ApprovalInputCustodySchema } from '../../approvals/approvalInputCustody.js';
import { PluginLocalizedStringV2Schema } from '../../plugins/contributions/publicTypes.js';
import { ActionSessionTargetDeclarationV1Schema } from '../sessionTargetV1.js';
import { ActionAutomationPrimarySubjectV1Schema } from '../actionDefinitionV1.js';
import { ActionPromptingSchema, ActionReturnsContentV1Schema } from '../metadata.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ApprovalNarrowing } from '../../approvals/approvalNarrowing.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import type { SessionAllowedActionEvent } from '../executor/coreInvocation.js';
import type { ActionCompletionDeclaration } from '../actionCompletion.js';
import { AutomationSubjectKindV1Schema, type AutomationSubjectV1 } from '../../automations/automationSubjectV1.js';
import { ActionOperationDeclarationV1Schema, ActionOperationReentryPolicyV1Schema } from '../operations/v1.js';
import { ActionCliProjectionSchema, readActionSchemaTopLevelFieldNames } from '../actionCliProjection.js';
import { ActionExecutionPlacementSchema, ActionInputHintsSchema, ActionRequiredAuthoritySchema, ActionPermissionChangingSchema, ActionSurfaceSchema, ActionToolExposureSchema, type ActionExecutionPlacement, type ActionRequiredAuthority, type ActionSurfaces } from '../metadata.js';
import { ApprovalReviewInputHintsSchema } from '../../inputs/inputFields.js';
import type { ActionCaller, ActionExecutorContext, ActionMachineRuntimeDemandV1, HostReviewedChildrenPlanV1 } from '../executor/types.js';
import { HostReviewedChildDeclarationV1Schema } from '../executor/hostReviewedChildrenV1.js';
import type { DeploymentPreparationScopeDeclarationV1 } from './deploymentPreparationScope.js';
import type { DeploymentReadScopeV1 } from './deploymentReadScope.js';
import type { ExternalActionTargetV1 } from '../externalActionApi.js';
import { ActionSafetySchema } from '../safety.js';
import { ActionIdSchema, SECRET_REQUEST_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { ActionUiPlacementSchema, type ActionUiPlacement } from '../actionUiPlacements.js';
import { ActionApprovalSchema, ActionApprovalPolicySchema, resolveActionApprovalFlow } from '../actionApprovalMetadata.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { ActionContextualDefaultsSchema } from '../contextualDefaults.js';
import { SessionSurfaceItemV1Schema, type SessionSurfaceItemDestinationV1 } from '../../sessions/board/item.js';
import { readSessionVisualCapabilitiesV1 } from '../../sessions/board/visualPolicy.js';
import type { UiSurfaceNetworkPolicyV1 } from '../../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import type { TeamCredentialApprovalSource, TeamCredentialSourceSelection } from './teamCredentialApproval.js';
import type { TeamSetupBatchInputV1 } from '../../teams/setupBatchV1.js';
import type { TeamMemberApprovalPresentation, TeamMemberSeatApproval } from './teamMemberApproval.js';
import type { ScmApprovalRepository } from './scmApproval.js';
import type { HomeLayoutApprovalEffect } from './homeHub.js';
import type { PortableSettingDeclarationV1 } from '../settings/settingsDeclarations.js';
import { phrase } from './approvalPhrase.js';

export type SessionVisualCopyApprovalSummaryInput = Readonly<{
  source: string;
  destination: SessionSurfaceItemDestinationV1;
  network: UiSurfaceNetworkPolicyV1 | null;
}>;

/** The domain declares its admitted operands alongside its existing approval scope. */
export type ActionApprovalScopeProjectionV1 = (
  input: unknown,
  context: Readonly<{ serverId?: string | null }>,
) => Readonly<{ scope?: 'machine' | 'environment'; subjects: readonly AutomationSubjectV1[] }>;

export type GovernanceApprovalSummary =
  | Readonly<{ kind: 'teamArchive' | 'nativeCredentialDelivery' | 'machinePresetPrepare' }>
  | Readonly<{ kind: 'teamPolicy'; signIn: 'inherit' | 'inheritMayExpand' | null; clearTeamDefaults: boolean; clearGroupDefaults: boolean }>
  | Readonly<{ kind: 'teamSetup'; setup: TeamSetupBatchInputV1 }>
  | Readonly<{ kind: 'homeLayout'; effect: HomeLayoutApprovalEffect }>;

/** Keep the legacy summary recognizable to a pending card that already carries it. */
export function formatGovernanceApprovalSummary(context: ApprovalPresentationContext | undefined,
  summary: GovernanceApprovalSummary, legacy: () => string | null): string | null {
  return context?.formatGovernanceSummary?.(summary, legacy) ?? legacy();
}

/** What a presenting app knows that an approval summary may use; every field is optional. */
export type ApprovalPresentationContext = Readonly<{
  /** A durable review can retain fewer operands than the person sees before deciding. */
  settlement?: true;
  /** Use only title information safe to retain in Session history. */
  sessionHistory?: true;
  /** Localize a template while keeping its reviewed values intact. */
  phrase?: (template: string, values: import('./approvalPhrase.js').ApprovalPhraseValues) => string;
  /** Names of the saved Crew and selected row at admission. */
  crewMemberStart?: Readonly<{ crewName: string; memberName: string }>;
  /** Crew name and member changes captured against the admitted revision. */
  crewUpdate?: import('./crews.js').CrewUpdateApprovalFacts;
  /** The host's existing choice-label owner; never changes the reviewed input. */
  formatFieldChoice?: (key: string, value: unknown, agentId?: string) => Readonly<{ label: string; note?: string }> | null;
  /** Localize a closed choice's display label, leaving its exact value intact. */
  localizeFieldChoice?: (label: string) => string | undefined;
  /** Visible field hints and choice labels from an admitted target Action declaration. */
  targetActionFieldPresentation?: Readonly<{
    fields: readonly import('../../plugins/actions/v2.js').PluginActionConfirmationInputFieldV2[];
    formatValue: (path: string, value: unknown) => string | null;
    localizeField?: (field: import('../../plugins/actions/v2.js').PluginActionConfirmationInputFieldV2)
      => import('../../plugins/actions/v2.js').PluginActionConfirmationInputFieldV2;
  }>;
  /** The presenting host's catalog supplies declaration labels and units, never mutation policy. */
  readSettingDeclaration?: (anchor: string) => PortableSettingDeclarationV1 | null;
  /** The Coach remedy the host resolved when it created this approval. */
  usageCoachRemedy?: import('../../usage/coach/coachRemedy.js').UsageCoachRemedy;
  /** Public labels captured for the exact Team admission operands. */
  teamMemberPresentation?: TeamMemberApprovalPresentation;
  /** The seat's price, when this question approves its charge. */
  teamMemberSeat?: TeamMemberSeatApproval;
  /** The repository a Git question is about, read when the question was asked. */
  scmRepository?: ScmApprovalRepository;
  /** The addresses a maintenance page switch covers, read when the question was asked. */
  maintenanceDomains?: readonly string[];
  /** The restore preview's captured reason a Machine snapshot is unavailable. */
  deploymentRestoreSnapshotUnavailable?: import('../../deployments/deploymentBackupRestoreV1.js').DeploymentNativeSnapshotUnavailableV1;
  /** The package script a terminal runs, read by the computer that asks: the request carries only its id. */
  packageScript?: string;
  /** The listener isn't given file names: a Git question counts the files instead. */
  withoutFileNames?: boolean;
  /** Recipient-safe source names captured before admission, never selected adapter facts. */
  teamCredentialSources?: readonly TeamCredentialApprovalSource[];
  /** The target Machine's readable form of a path (home-relative). */
  formatPath?: (path: string) => string;
  /** Names captured from the admitted widget/catalog owners; presentation only, never routing. */
  widgetPresentation?: Readonly<{ widgetName?: string; pageName?: string; areaName?: string }>;
  /** The saved widget group name captured by its library owner. */
  widgetLibraryName?: string;
  /** The presenting client's canonical quantity formatter; never changes executable input. */
  formatDataBytes?: (bytes: number, options: Readonly<{ kind: 'memory' | 'storage' }>) => string;
  /** A localized view of the admitted Workflow trigger. */
  workflowTriggerLabels?: WorkflowTriggerApprovalLabels;
  /** Available RAM from the resource-summary owner, scoped to the reviewed Machine. */
  machineMemory?: Readonly<{ machineId: string; availableBytes: number | null; totalBytes: number | null }>;
  /** Channels' readable destination for this exact reply; display only, never executable routing. */
  discussionReplyDestination?: Readonly<{ discussionId: string; messageId: string;
    connectionName: string | null; conversationName: string | null }>;
  /** Localized pending governance copy selected from the admitted operands. */
  formatGovernanceSummary?: (summary: GovernanceApprovalSummary, legacy: () => string | null) => string;
  /** Localized presentation of the copy's already materialized source policy. */
  formatSessionVisualCopySummary?: (input: SessionVisualCopyApprovalSummaryInput) => string;
}>;

export const ZodSchemaLike = lazyZodSchema(() => z.custom<z.ZodMiniType>((value) => {
  if (!value || typeof value !== 'object') return false;
  const v = value as any;
  return typeof v.safeParse === 'function' && typeof v.parse === 'function';
}, { message: 'Expected a Zod schema' }));

export type ActionSurfaceBindingCaller = ActionCaller;

export type ActionSurfaceBindingContext = Readonly<{
  actionId: ActionId;
  surface: 'api' | 'rpc' | 'plugin' | 'agent' | 'mcp' | 'voice';
  caller: ActionSurfaceBindingCaller;
  defaultSessionId?: string | null;
  serverId?: string | null;
  /** The verified Home identity when the receiving daemon uses a local profile alias. */
  serverIdentityId?: string | null;
  externalActionTarget?: ExternalActionTargetV1;
  voiceCallAttemptId?: string;
  signal?: AbortSignal;
  input?: unknown;
}>;

export type ActionSurfaceBindingTransform = (
  value: unknown,
  context: ActionSurfaceBindingContext,
) => unknown | Promise<unknown>;

export const ActionSurfaceBindingTransformSchema = lazyZodSchema(() => z.custom<ActionSurfaceBindingTransform>(
  (value) => typeof value === 'function',
  { message: 'Expected an Action surface binding transform' },
));

const ActionToolSurfaceBindingSchema = lazyZodSchema(() => z.strictObject({
  inputSchema: ZodSchemaLike,
  bindInput: z.optional(ActionSurfaceBindingTransformSchema),
  inputHints: z.optional(ActionInputHintsSchema),
  // Only for the named tool advertisement. Discovery and execution use inputSchema.
  toolDescription: z.optional(z.string()),
  toolInputSchema: z.optional(ZodSchemaLike),
}));

export const ActionSpecSurfaceBindingsSchema = lazyZodSchema(() => z.strictObject({
  voice: z.optional(ActionToolSurfaceBindingSchema),
  agent: z.optional(ActionToolSurfaceBindingSchema),
  mcp: z.optional(ActionToolSurfaceBindingSchema),
  api: z.optional(z.strictObject({
    inputSchema: ZodSchemaLike,
    bindInput: z.optional(ActionSurfaceBindingTransformSchema),
    outputSchema: z.optional(ZodSchemaLike),
    inputHints: z.optional(ActionInputHintsSchema),
  })),
  rpc: z.optional(z.strictObject({
    inputSchema: ZodSchemaLike,
    decodeInput: ActionSurfaceBindingTransformSchema,
    outputSchema: ZodSchemaLike,
    encodeOutput: ActionSurfaceBindingTransformSchema,
  })),
  plugin: z.optional(z.strictObject({
    inputSchema: z.optional(ZodSchemaLike),
    bindInput: z.optional(ActionSurfaceBindingTransformSchema),
    outputSchema: z.optional(ZodSchemaLike),
    projectOutput: z.optional(ActionSurfaceBindingTransformSchema),
  })),
}));
export type ActionSpecSurfaceBindings = z.infer<typeof ActionSpecSurfaceBindingsSchema>;

/**
 * A host Action's explicit authority contract when it is callable by a
 * plugin. `caller` requires a current host-stamped plugin caller at the
 * canonical executor: the host proves the call really came from the claimed
 * plugin materialization. Further identity projection occurs only where an
 * incumbent domain owner has caller-dependent authorization — for example the
 * Account-scoped Automation owner, which fences its own reads by Account and
 * current materialization rather than by which plugin is asking. Plugins are
 * trusted, so no policy names or compares plugin identities.
 */
export const ActionPluginCallerPolicySchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('caller'),
  }),
]));
export type ActionPluginCallerPolicy = z.infer<typeof ActionPluginCallerPolicySchema>;

/** What a person approving a Session visual will see appear, and where. */
export function describeSessionVisualApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const item = value.item && typeof value.item === 'object' ? value.item as Record<string, unknown> : null;
  const destination = value.destination === 'board' || value.destination === 'both' ? value.destination : 'transcript';
  const where = destination === 'board' ? 'on the Board'
    : destination === 'both' ? 'in the conversation and on the Board' : 'in the conversation';
  if (value.copySource !== undefined && value.copySource !== null) {
    const parsedItem = SessionSurfaceItemV1Schema.safeParse(value.item);
    const network = parsedItem.success ? readSessionVisualCapabilitiesV1(parsedItem.data) : null;
    const disclosure = network?.network === 'origins' ? ` The copy keeps network access to ${network.networkOrigins.join(', ')}.`
      : network?.network === 'open' ? ' The copy keeps network access to any website.' : '';
    const source = `Copy a visual into this Session, ${where}.${disclosure}`;
    return context?.formatSessionVisualCopySummary?.({ source, network, destination }) ?? source;
  }
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const updating = typeof value.expectedItemRevision === 'string';
  if (!title) return `${updating ? 'Update' : 'Show'} a visual ${where}.`;
  switch (destination) {
    case 'board': return updating ? phrase(context, 'Update “{title}” on the Board.', { title })
      : phrase(context, 'Show “{title}” on the Board.', { title });
    case 'both': return updating ? phrase(context, 'Update “{title}” in the conversation and on the Board.', { title })
      : phrase(context, 'Show “{title}” in the conversation and on the Board.', { title });
    case 'transcript': return updating ? phrase(context, 'Update “{title}” in the conversation.', { title })
      : phrase(context, 'Show “{title}” in the conversation.', { title });
  }
}

/** Local declaration only; domain routes retain wire validation and authorization. */
export const ActionServerTransportSchema = lazyZodSchema(() => z.strictObject({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  /** Existing resource routes may validate the addressed identity again in the mutation body. */
  preservePathFieldsInBody: z.optional(z.literal(true)),
  path: z.string().check(z.startsWith('/'), z.refine((path) => !path.startsWith('//'), {
    message: 'Action transport must be a relative Home path',
  })),
  /** Host-prepared content may have a distinct closed HTTP grammar. Never serialized. */
  inputSchema: z.optional(ZodSchemaLike),
  /** `{ sessionIds, ...request }` binds to the organization batch body `{ sessionIds, op: { kind, request } }`. */
  sessionBatchOp: z.optional(z.enum(['pin', 'attentionStanding', 'tags', 'folder'])),
}));
export type ActionServerTransport = z.infer<typeof ActionServerTransportSchema>;

/** A declaration projects its own qualified Home; unrelated nested references are not routes. */
export function actionInputServerId<TSchema extends z.ZodMiniType>(schema: TSchema, project: (input: z.output<TSchema>) => string | undefined): (input: unknown) => string | undefined {
  return (input: unknown): string | undefined => {
    const parsed = z.safeParse(schema, input);
    return parsed.success ? project(parsed.data) : undefined;
  };
}

const ExecutionRunCompletionDeclarationSchema = lazyZodSchema(() => z.strictObject({
  awaits: z.literal('execution_runs'),
  settleFromRuns: z.optional(z.literal(true)),
  terminalOutputSchema: ZodSchemaLike,
  launched: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'execution_runs' }>['launched']>(
    (value) => typeof value === 'function',
  ),
  terminal: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'execution_runs' }>['terminal']>(
    (value) => typeof value === 'function',
  ),
}));

/** Private technical paths may depend on one discriminant in the complete review input. */
const ApprovalTechnicalInputPathSchema = lazyZodSchema(() => z.union([
  z.string().check(z.minLength(1)),
  z.readonly(z.object({
    path: z.string().check(z.minLength(1)),
    when: z.readonly(z.object({
      path: z.string().check(z.minLength(1)),
      equals: z.string(),
    })),
  })),
]));
export type ApprovalTechnicalInputPath = z.infer<typeof ApprovalTechnicalInputPathSchema>;

export const ActionSpecSchema = lazyZodSchema(() => z.looseObject({
  id: ActionIdSchema,
  title: z.string().check(z.minLength(1)),
  /** Presentation only: a localized verb; omission uses the host's generic approval label. */
  confirmVerb: z.optional(PluginLocalizedStringV2Schema),
  /** The effect cannot be undone; independent of safety and approval policy. */
  irreversible: z.optional(z.literal(true)),
  permissionChanging: z.optional(ActionPermissionChangingSchema),
  permissionChangingForInput: z.optional(z.custom<(input: unknown) => boolean>((value) => typeof value === 'function')),
  /** Native operand metadata; null explicitly omits a creating Action's primary subject. */
  automationPrimarySubject: z.optional(z.nullable(ActionAutomationPrimarySubjectV1Schema)),
  /**
   * The host admits this operand's scope before confirmation. Environment scopes may
   * inherit a current preview-template preference without changing child authority.
   */
  approvalScope: z.optional(z.union([
    z.enum(['machine', 'environment']),
    z.strictObject({
      /** Potential kinds; actual identities still come from the admitted domain. */
      subjectKinds: z.readonly(z.array(AutomationSubjectKindV1Schema)),
      project: z.optional(z.custom<ActionApprovalScopeProjectionV1>((value) => typeof value === 'function')),
      /** Reuse the original effect's target projection, including contextual detached Runs. */
      machineRuntimeDemand: z.optional(z.literal(true)),
    }),
  ])),
  description: z.optional(z.string().check(z.minLength(1))),
  safety: ActionSafetySchema,
  safetyForInput: z.optional(z.custom<(input: unknown) => z.infer<typeof ActionSafetySchema> | undefined>((value) => typeof value === 'function')),
  approval: ActionApprovalSchema,
  approvalPolicy: z.optional(ActionApprovalPolicySchema),
  /** Host-local child roles reviewed with this operation; never catalog or caller authority. */
  hostReviewedChildren: z.optional(z.union([
    z.readonly(z.array(HostReviewedChildDeclarationV1Schema)),
    z.custom<(input: unknown) => HostReviewedChildrenPlanV1['children']>((value) => typeof value === 'function'),
  ])),
  /** Installed child effects consumed under this Action's admission; resource routes retain access decisions. */
  executionChildEffects: z.optional(z.readonly(z.array(ActionIdSchema))),
  /** Local admitted-job declaration; never serialized as caller authority. */
  deploymentPreparationScope: z.optional(z.custom<DeploymentPreparationScopeDeclarationV1>((value) => typeof value === 'function')),
  deploymentReadScope: z.optional(z.custom<DeploymentReadScopeV1>()),
  /**
   * Read Actions this root's signed children spend inside the one Environment its mint
   * admitted for the requester; the deployment scope owner confines each operand.
   */
  environmentScopedReads: z.optional(z.readonly(z.array(ActionIdSchema))),
  // UI placements where the action can appear when the relevant surface is enabled.
  placements: z._default(z.array(ActionUiPlacementSchema), []),
  // Optional stable slash command token for UI slash-command placement.
  slash: z.optional(z.looseObject({
    tokens: z.array(z.string().check(z.minLength(1))),
  })),
  bindings: z.optional(z.looseObject({
    // Tool name the voice client is allowed to expose (surface.voice).
    voiceClientToolName: z.optional(z.string().check(z.minLength(1))),
    // Explicit mounted-client invocation for an unnamed Voice Action.
    voiceActionById: z.optional(z.enum(['current_ui', 'mounted_client'])),
    // Optional direct MCP tool name; generic action_execute invokes by Action id.
    mcpToolName: z.optional(z.string().check(z.minLength(1))),
    // Optional generated SDK method-name override. Most public Actions derive
    // their path from the canonical Action id; overrides only resolve a real
    // namespace collision.
    sdkMethod: z.optional(z.string().check(z.minLength(1))),
    // RPC method exposed when surface.rpc is true.
    rpcMethod: z.optional(z.string().check(z.minLength(1))),
    // Wire aliases accepted alongside the canonical method until their owning compatibility packet removes them.
    rpcMethodAliases: z.optional(z.array(z.string().check(z.minLength(1)))),
  })),
  surfaceBindings: z.optional(ActionSpecSurfaceBindingsSchema),
  sessionTarget: z.optional(ActionSessionTargetDeclarationV1Schema),
  outputSchema: z.optional(ZodSchemaLike),
  /** Explicit domain refusal branches; other negative observations remain successful data. */
  /** Omit for an ordinary effect, use false for ambiguous success, or project the owner's typed outcome. */
  sessionAllowedOutcome: z.optional(z.union([z.literal(false),
    z.custom<(result: ActionExecuteResult, admittedInput: unknown) => SessionAllowedActionEvent['outcome'] | undefined>(value => typeof value === 'function'),
  ])),
  outputFailures: z.optional(z.readonly(z.array(z.discriminatedUnion('discriminant', [
    z.strictObject({ discriminant: z.literal('ok'), value: z.literal(false), codeField: z.enum(['code', 'reason', 'errorCode', 'status']) }),
    z.strictObject({ discriminant: z.literal('status'), value: z.literal('error'), codeField: z.literal('errorCode') }),
  ])))),
  /** The deciding person's reduced operands; never an approval policy. */
  approvalNarrowing: z.optional(z.strictObject({
    narrow: z.custom<ApprovalNarrowing['narrow']>((value) => typeof value === 'function'),
  })),
  /** Host-private launch/terminal projection. Only its schema and awaits marker are frozen. */
  completion: z.optional(z.discriminatedUnion('awaits', [
    ExecutionRunCompletionDeclarationSchema,
    z.strictObject({
      awaits: z.literal('action_operations'),
      terminalFailure: z.optional(z.custom<NonNullable<Extract<ActionCompletionDeclaration, { awaits: 'action_operations' }>['terminalFailure']>>(
        (value) => typeof value === 'function',
      )),
      immediateResultSchema: z.optional(ZodSchemaLike),
      terminalOutputSchema: ZodSchemaLike,
      launched: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'action_operations' }>['launched']>(
        (value) => typeof value === 'function',
      ),
      terminal: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'action_operations' }>['terminal']>(
        (value) => typeof value === 'function',
      ),
    }),
    z.strictObject({
      awaits: z.literal('workflow_runs'),
      immediateResultSchema: z.optional(ZodSchemaLike),
      executionRuns: z.optional(ExecutionRunCompletionDeclarationSchema),
      terminalOutputSchema: ZodSchemaLike,
      launched: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'workflow_runs' }>['launched']>(
        (value) => typeof value === 'function',
      ),
      terminal: z.custom<Extract<ActionCompletionDeclaration, { awaits: 'workflow_runs' }>['terminal']>(
        (value) => typeof value === 'function',
      ),
    }),
  ])),
  /** Opaque input paths whose layouts are supplied by another declaration. */
  secretInputPaths: z.optional(z.readonly(z.array(InputPathSchema))),
  /** Host-private input projection for observers; secrets must never enter Action history. */
  projectObservationInput: z.optional(z.custom<(value: unknown) => unknown>(
    (value) => typeof value === 'function',
  )),
  /** Domain-owned, value-free human description of the exact effect under review. */
  approvalPresentation: z.optional(z.strictObject({
    /** Selected Team resources whose public names the existing admission preview discloses. */
    teamCredentialSources: z.optional(z.custom<(input: unknown) => TeamCredentialSourceSelection>((value) => typeof value === 'function')),
    /**
     * The presenting app may pass what only it knows (a Machine's home, to read paths `~/work/app`); without it the
     * summary still reads, so every surface (agent, CLI, MCP) gets the same contract. Optional: a review that only
     * declares its hints or technical paths (a Saved Secret binding) reads through the Action's stored summary.
     */
    summary: z.optional(z.custom<(input: unknown, context?: ApprovalPresentationContext) => string | null>((value) => typeof value === 'function')),
    /**
     * Input paths that identify or correlate the request (command, view and session ids, fixed discriminators,
     * client plumbing) rather than say what it does. Approval reads them under Technical details; a path
     * `field.member` also marks a nested member. A conditioned path reads its discriminant
     * from the complete review input; other variants retain their ordinary reading.
     */
    technicalInputPaths: z.optional(z.readonly(z.array(ApprovalTechnicalInputPathSchema))),
    /** Exact technical member paths for recursive input, resolved from the reviewed content. */
    technicalInputPathsForInput: z.optional(z.custom<(input: unknown) => readonly string[]>((value) => typeof value === 'function')),
    /** The result's own fields that say how it was carried out (its engine, its timing, its counters) and never what came of it. */
    technicalResultPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /** The question names the repository as it is when it is asked. A spoken push or publish also gets its exact target from there, a spoken commit the number of its files. */
    scmRepository: z.optional(z.enum(['named', 'commits', 'pushes', 'publishes'])),
    /** A supplied null on these paths explicitly clears the field; omitted values do not. In-process review metadata only. */
    clearInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /**
     * Members whose absence changes something, because the request replaces their whole group. Review reads each one
     * first in its group, and reads it when the request leaves it out or clears its group, through
     * `referenceForField(path, undefined)`. `[]` stands for the items or members the request doesn't name. In-process review metadata only.
     */
    absentInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /** Maps keyed by Home settings registry keys. The viewing Account supplies labels; a supplied null explicitly clears that entry. */
    homeSettingMapInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /** Input paths whose literal people compare character by character (a host key fingerprint): clients set it in the code face. */
    codeInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /**
     * Input paths a person reads in full before deciding (text replacing words someone else wrote). A compact
     * row can't show them, so it never approves the request; the person decides on the full review.
     */
    fullReviewInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /**
     * Input paths that say what this request is about, first one with words first. A compact row reads the start of
     * it, so several requests of one Session for the same Action and target can be told apart.
     */
    leadInputPaths: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
    /** Private approval review can disclose operands that must stay out of shared Action observations. */
    projectInput: z.optional(z.custom<(input: unknown, context?: ApprovalPresentationContext) => unknown>((value) => typeof value === 'function')),
    /** Admits private review/history operands when they intentionally differ from executable input. */
    inputSchema: z.optional(ZodSchemaLike),
    /** Domain-declared reference identity; undefined delegates to the shared value reading. */
    referenceForField: z.optional(z.custom<(path: string, value: unknown, input: unknown, parent?: unknown) => ApprovalActionReference | undefined>((value) => typeof value === 'function')),
    /** Private review field labels may declare strict descendants under a declared JSON parent. */
    inputHints: z.optional(ApprovalReviewInputHintsSchema),
    /** Private history keeps this review (or the input itself, without `projectInput`) after replay. Only for operands
     * that hold no secret; live-only custody still wins. */
    retainInputOnSettlement: z.optional(z.literal(true)),
  })),
  /** Successful result projection for Agent tool replies. Intentional human and plugin results stay raw. */
  projectAgentToolOutput: z.optional(z.custom<(value: unknown) => unknown>(
    (value) => typeof value === 'function',
  )),
  /** Host-private output projection for observers; never changes the intentional caller result. */
  projectObservationOutput: z.optional(z.custom<(value: unknown) => unknown>(
    (value) => typeof value === 'function',
  )),
  /**
   * Projected receipts retain the Action's observation result for replay.
   * Live-only receipts also use that projection, but replay cannot stand in
   * for the result delivered to the original invocation.
   */
  approvalResultCustody: z.optional(z.enum(['live_only', 'projected'])),
  /** Successful self-retirement permits only a live, value-free receipt when this Account can no longer settle history. */
  accountAuthorityRetirementStatuses: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))).check(z.minLength(1)))),
  /** Derives a declared retirement status from an already validated domain result. */
  projectAccountAuthorityRetirementStatus: z.optional(z.custom<(result: unknown) => string | undefined>(
    (value) => typeof value === 'function',
  )),
  /**
   * The input-side sibling of `approvalResultCustody`. Host-private custody rule
   * for secret-bearing input — credentials, verification bearers, reauthentication
   * proofs — that must never become durable Approval Artifact state. The admitted
   * invocation stays the blocking waiter and keeps the raw input; the Artifact
   * carries only this Action's own `projectObservationInput` projection, so a
   * replay that no longer has the live invocation fails closed instead of
   * recovering the secret from durable approval state.
   */
  approvalInputCustody: z.optional(ApprovalInputCustodySchema),
  /** Native input union whose safe projection preserves the arm's discriminator. */
  approvalInputCustodyForInput: z.optional(z.custom<(input: unknown) => 'live_only' | undefined>(
    (value) => typeof value === 'function',
  )),
  /** Domain-owned disclosure of this exact operation to its Session participants. */
  projectSessionConfirmation: z.optional(z.custom<(
    input: unknown,
    context: Readonly<{ sessionId: string }>,
  ) => unknown | null>((value) => typeof value === 'function')),
  execution: z.optional(z.looseObject({
      handler: z.optional(z.string().check(z.minLength(1))),
      transport: z.optional(z.enum(['host', 'plugin', 'rpc', 'api'])),
    })),
  sideEffectClass: z.optional(z.enum(['none', 'read', 'write', 'external', 'danger'])),
  returnsContent: z.optional(ActionReturnsContentV1Schema),
  /** A definitive transient failure can be retried without repeating an effect. */
  retrySafe: z.optional(z.boolean()),
  /** Literal fields editable after a Workflow starts. Never list a computer, folder, path, account, credential, command, or script. */
  workflowRunEditableLiteralInputs: z.optional(z.readonly(z.array(z.string()))),
  /** This Action mutates workspace files or repository state. Coordination writes do not. */
  workspaceWrite: z.optional(z.literal(true)),
  examples: z.optional(z.looseObject({
      voice: z.optional(z.looseObject({
          argsExample: z.optional(z.string().check(z.minLength(1))),
        })),
      mcp: z.optional(z.looseObject({
          argsExample: z.optional(z.string().check(z.minLength(1))),
        })),
      sdk: z.optional(z.looseObject({
          codeExample: z.optional(z.string().check(z.minLength(1))),
        })),
    })),
  prompting: z.optional(ActionPromptingSchema),
  toolExposure: z.optional(ActionToolExposureSchema),
  contextualDefaults: z.optional(ActionContextualDefaultsSchema),
  operation: z.optional(ActionOperationDeclarationV1Schema),
  /** Host-local exact-request policy; intentionally omitted from serialized Action discovery. */
  operationReentry: z.optional(ActionOperationReentryPolicyV1Schema),
  /** Host-owned admission floor; public callers never supply this in Action input. */
  requiredAuthority: z.optional(ActionRequiredAuthoritySchema),
  /** Host-owned routing placement; public callers never supply this in Action input. */
  executionPlacement: z.optional(ActionExecutionPlacementSchema),
  /** Mounted Session effects follow its presenting renderer; navigation remains client-owned. Never serialized. */
  clientPresenter: z.optional(z.literal('session')),
  /** This effect requires an exact answering socket selected by the requester. */
  requireClientId: z.optional(z.literal(true)),
  /** Host-only selector for an admitted input whose owner varies; never serialized as caller authority. */
  executionPlacementForInput: z.optional(z.custom<(input: unknown, caller: Readonly<{ kind: string }> | undefined, surface: keyof ActionSurfaces) => ActionExecutionPlacement>((value) => typeof value === 'function')),
  /**
   * The Agent Machine limit ("start or drive work on"): `drive` covers a read that shows another Machine's screen;
   * `configures` saves executable configuration for later Machine admission.
   * `outside` exempts Stop or cancel and changes to Home's own records. By default a Machine- or Session-placed
   * effect drives its Machine (see `agentStartActions.ts`).
   */
  agentMachineReach: z.optional(z.enum(['drive', 'outside', 'configures'])),
  /**
   * A Stop that may go on while the Account settings could not be read. It never overrides settings that were read or
   * stored: a known Off or Ask holds. Never serialized.
   */
  allowsUnreadSettings: z.optional(z.literal(true)),
  /**
   * Whether this effect changes or gives access to what belongs to the executing Account (settings, secrets, sign-ins,
   * connections, sharing, Teams, Machines, plugins, Automations). Work caused by another person never runs it unless the
   * Account's owner approved it. Required on every effect that isn't an App's own (`client`). A function
   * answers per input when one input kind already has its own owner check. Never serialized.
   */
  changesAccount: z.optional(z.union([z.boolean(), z.custom<(input: unknown) => boolean>((value) => typeof value === 'function')])),
  /** Original explicit execution demand, read once by child preparation; absent on passive reads. Never serialized. */
  machineRuntimeDemandForInput: z.optional(z.custom<(input: unknown, context: ActionExecutorContext) => ActionMachineRuntimeDemandV1 | null>(
    (value) => typeof value === 'function')),
  /** Requester content read by this input; `own-account` still answers without it. Never serialized. */
  requesterAccountContentDemandForInput: z.optional(z.custom<(input: unknown, context: ActionExecutorContext) => RequesterAccountContentDemand>(
    (value) => typeof value === 'function')),
  /** Host-private Home projection; domain schemas admit its operands before Account capture. Never serialized. */
  invocationServerIdForInput: z.optional(z.custom<(input: unknown) => string | undefined>((value) => typeof value === 'function')),
  /** Placements producible by this input selector; ingress cannot open encrypted operands. */
  executionPlacements: z.optional(z.readonly(z.array(ActionExecutionPlacementSchema).check(z.minLength(1)))),
  /** Host ingress exceptions belong to the declaration, never consumer-maintained ID groups. */
  originalExecution: z.optional(z.strictObject({
    accountRoot: z.optional(z.enum(['allowed', 'separate'])),
    terminalRoot: z.optional(z.enum(['allowed', 'host'])),
    /** Foreign Machine transport carries only invocation codec material; omission retains requester credentials. Never serialized. */
    requesterCredentials: z.optional(z.literal('none')),
    /** The admitted requester transport needs its persisted Account encryption mode. Never serialized. */
    accountEncryptionCurrentness: z.optional(z.literal(true)),
    nativePurpose: z.optional(z.enum(['quota_read', 'session_board_write', 'pending_reset_start', 'machine_npm_profile_acquisition'])),
    /** Origin hosts that delegate admission to the receiving daemon. Never serialized. */
    daemonIngressSurfaces: z.optional(z.readonly(z.array(z.enum(['cli', 'ui'])))),
    /** The native source stays on the owner's installed Machine without a live Session publisher. */
    sessionReceiver: z.optional(z.literal('linked_source_machine')),
    /**
     * Own-work Actions use the requester's Session, Project or server work on the receiving Machine.
     * Home admits it with Use (owner ruling 2026-11-23 ~15:10Z) instead of its private raw route's policy;
     * the receiving daemon's placement owner and the Action's domain owner still decide isolation and
     * whose Session or server it is. Custodian-only Actions use the Machine custodian's identity.
     * Requester use/manage admit the signed Action at the declared role. The raw RPC
     * retains its own route policy. Never serialized.
     */
    machineAdmission: z.optional(z.enum(['requester_own_work', 'requester_use', 'requester_manage', 'custodian_only'])),
  })),
  /** Explicit host-stamped caller authority for a Plugin Action. */
  pluginCallerPolicy: z.optional(ActionPluginCallerPolicySchema),
  surfaces: ActionSurfaceSchema,
  inputSchema: ZodSchemaLike,
  inputHints: z.optional(ActionInputHintsSchema),
  /** Internal domain parser, before the catalog adds the delivery selector. Never serialized. */
  clientActionDomainInputSchema: z.optional(ZodSchemaLike),
  /**
   * Friendly CLI command projection for this packaged binary. Intentionally
   * omitted by `serializeActionSpec`/`actionSpecToActionDefinitionV1`: it is not
   * a cross-version wire contract and its binder cannot be serialized.
   */
  cli: z.optional(ActionCliProjectionSchema),
  /** Not serialized; the bound domain adapter supplies encryption and Home identity. */
  serverTransport: z.optional(ActionServerTransportSchema),
}).check(z.superRefine((value, ctx) => {
  if (value.operationReentry && !value.operation) {
    ctx.addIssue({
      code: "custom",
      message: 'operationReentry requires a tracked operation declaration',
      path: ['operationReentry'],
    });
  }
  if ((value.placements?.length ?? 0) > 0 && !value.surfaces.ui) {
    ctx.addIssue({
      code: "custom",
      message: 'placements require surface.ui',
      path: ['surfaces', 'ui'],
    });
  }
  if (value.approvalResultCustody === 'live_only') {
    if (value.approval.result !== 'required') {
      ctx.addIssue({
        code: "custom",
        message: 'live-only approval custody requires a required result',
        path: ['approvalResultCustody'],
      });
    }
  }
  if (value.approvalResultCustody && !value.projectObservationOutput) {
    ctx.addIssue({
      code: "custom",
      message: 'approval result custody requires a safe observation projection',
      path: ['projectObservationOutput'],
    });
  }
  if (value.approvalInputCustody === 'live_only' || value.approvalInputCustodyForInput) {
    // Secret requests open a value-free approval before the live Session receives the person's choice.
    const defersBeforePrivateChoice = value.id === SECRET_REQUEST_ACTION_ID_V1
      && value.approval.flow === 'deferred' && value.approval.result === 'required';
    if (value.approvalInputCustody === 'live_only' && resolveActionApprovalFlow(value.approval) !== 'blocking' && !defersBeforePrivateChoice) {
      ctx.addIssue({
        code: "custom",
        message: 'live-only approval input custody requires a blocking approval flow',
        path: ['approvalInputCustody'],
      });
    }
    if (!value.projectObservationInput) {
      ctx.addIssue({
        code: "custom",
        message: 'live-only approval input custody requires a safe observation projection',
        path: ['projectObservationInput'],
      });
    }
  }
  if (value.surfaces.rpc && !value.bindings?.rpcMethod) {
    ctx.addIssue({
      code: "custom",
      message: 'surface.rpc requires bindings.rpcMethod',
      path: ['bindings', 'rpcMethod'],
    });
  }
  if (value.surfaces.mcp && !value.outputSchema) {
    ctx.addIssue({
      code: "custom",
      message: 'surface.mcp requires outputSchema',
      path: ['outputSchema'],
    });
  }
  if (value.surfaces.plugin && !value.outputSchema) {
    ctx.addIssue({
      code: "custom",
      message: 'surface.plugin requires outputSchema',
      path: ['outputSchema'],
    });
  }
  if (value.surfaces.plugin && value.inputSchema instanceof z.ZodMiniUnknown) {
    ctx.addIssue({
      code: "custom",
      message: 'surface.plugin requires a representable input schema',
      path: ['inputSchema'],
    });
  }
  if (value.surfaces.plugin && value.outputSchema instanceof z.ZodMiniUnknown) {
    ctx.addIssue({
      code: "custom",
      message: 'surface.plugin requires a representable output schema',
      path: ['outputSchema'],
    });
  }
  const nonSafePluginAction = value.surfaces.plugin && value.safety !== 'safe';
  if (nonSafePluginAction && !value.pluginCallerPolicy) {
    ctx.addIssue({
      code: "custom",
      message: 'non-safe surface.plugin requires pluginCallerPolicy',
      path: ['pluginCallerPolicy'],
    });
  }
  if (!value.surfaces.plugin && value.pluginCallerPolicy) {
    ctx.addIssue({
      code: "custom",
      message: 'pluginCallerPolicy requires a surface.plugin Action',
      path: ['pluginCallerPolicy'],
    });
  }
  if (value.surfaceBindings?.rpc && !value.surfaces.rpc) {
    ctx.addIssue({
      code: "custom",
      message: 'surfaceBindings.rpc requires surface.rpc',
      path: ['surfaceBindings', 'rpc'],
    });
  }
  if (value.surfaceBindings?.plugin && !value.surfaces.plugin) {
    ctx.addIssue({
      code: "custom",
      message: 'surfaceBindings.plugin requires surface.plugin',
      path: ['surfaceBindings', 'plugin'],
    });
  }
  if (value.cli && !value.surfaces.cli) {
    ctx.addIssue({
      code: "custom",
      message: 'cli requires surface.cli',
      path: ['surfaces', 'cli'],
    });
  }
  if (value.cli) {
    // Positionals name the effective CLI caller shape, which is the declared
    // caller schema when one exists and the canonical Action input otherwise.
    const callerShape = value.cli.inputSchema ?? value.inputSchema;
    const declaredFields = readActionSchemaTopLevelFieldNames(callerShape);
    if (declaredFields) {
      for (const [index, command] of value.cli.commands.entries()) {
        for (const [positionalIndex, positional] of (command.positionals ?? []).entries()) {
          if (!declaredFields.has(positional)) {
            ctx.addIssue({
              code: "custom",
              message: `cli positional "${positional}" is not a field of the effective CLI caller schema`,
              path: ['cli', 'commands', index, 'positionals', positionalIndex],
            });
          }
        }
        if (command.variadicPositional && !declaredFields.has(command.variadicPositional)) {
          ctx.addIssue({
            code: "custom",
            message: `cli variadic positional "${command.variadicPositional}" is not a field of the effective CLI caller schema`,
            path: ['cli', 'commands', index, 'variadicPositional'],
          });
        }
      }
      for (const [index, entry] of (value.cli.flagAliases ?? []).entries()) {
        if (!declaredFields.has(entry.path)) {
          ctx.addIssue({
            code: "custom",
            message: `cli flag alias target "${entry.path}" is not a field of the effective CLI caller schema`,
            path: ['cli', 'flagAliases', index, 'path'],
          });
        }
      }
    }
  }
  if (value.surfaceBindings?.plugin?.bindInput && !value.surfaceBindings.plugin.inputSchema) {
    ctx.addIssue({
      code: "custom",
      message: 'surfaceBindings.plugin.bindInput requires a caller input schema',
      path: ['surfaceBindings', 'plugin', 'inputSchema'],
    });
  }
})));

export type ActionSpec = z.infer<typeof ActionSpecSchema> & Readonly<{
  /** Host title copy. The catalog supplies the conventional key when a declaration has no override. */
  titleKey?: string;
  placements: readonly ActionUiPlacement[];
  requiredAuthority: ActionRequiredAuthority;
  executionPlacement: ActionExecutionPlacement;
}>;

/**
 * Evaluates the declaration-owned policy against host-stamped caller
 * provenance. Action input never manufactures, widens, or narrows caller
 * authority.
 */
export function isPluginActionCallerPolicySatisfied(
  policy: ActionPluginCallerPolicy | undefined,
  caller: ActionCaller | undefined,
): boolean {
  return policy?.kind === 'caller' && caller?.kind === 'plugin';
}

export type ParsedActionSpec = z.infer<typeof ActionSpecSchema>;
export type ActionSpecWithoutApproval = Readonly<{
  id: ParsedActionSpec['id'];
  approval: ParsedActionSpec['approval'];
  approvalPolicy?: ParsedActionSpec['approvalPolicy'];
  hostReviewedChildren?: ParsedActionSpec['hostReviewedChildren'];
  executionChildEffects?: ParsedActionSpec['executionChildEffects'];
  deploymentPreparationScope?: ParsedActionSpec['deploymentPreparationScope'];
  deploymentReadScope?: ParsedActionSpec['deploymentReadScope'];
  environmentScopedReads?: ParsedActionSpec['environmentScopedReads'];
  agentMachineReach?: ParsedActionSpec['agentMachineReach'];
  allowsUnreadSettings?: ParsedActionSpec['allowsUnreadSettings'];
  changesAccount?: ParsedActionSpec['changesAccount'];
  machineRuntimeDemandForInput?: ParsedActionSpec['machineRuntimeDemandForInput'];
  requesterAccountContentDemandForInput?: ParsedActionSpec['requesterAccountContentDemandForInput'];
  title: ParsedActionSpec['title'];
  titleKey?: ActionSpec['titleKey'];
  confirmVerb?: ParsedActionSpec['confirmVerb'];
  irreversible?: ParsedActionSpec['irreversible'];
  permissionChanging?: ParsedActionSpec['permissionChanging'];
  permissionChangingForInput?: ParsedActionSpec['permissionChangingForInput'];
  automationPrimarySubject?: ParsedActionSpec['automationPrimarySubject'];
  approvalScope?: ParsedActionSpec['approvalScope'];
  description?: ParsedActionSpec['description'];
  safety: ParsedActionSpec['safety'];
  safetyForInput?: ParsedActionSpec['safetyForInput'];
  placements: readonly ActionUiPlacement[];
  slash?: ParsedActionSpec['slash'];
  bindings?: ParsedActionSpec['bindings'];
  surfaceBindings?: ParsedActionSpec['surfaceBindings'];
  outputSchema?: ParsedActionSpec['outputSchema'];
  sessionAllowedOutcome?: ParsedActionSpec['sessionAllowedOutcome'];
  outputFailures?: ParsedActionSpec['outputFailures'];
  completion?: ParsedActionSpec['completion'];
  secretInputPaths?: ParsedActionSpec['secretInputPaths'];
  projectObservationInput?: ParsedActionSpec['projectObservationInput'];
  approvalPresentation?: ParsedActionSpec['approvalPresentation'];
  projectAgentToolOutput?: ParsedActionSpec['projectAgentToolOutput'];
  projectObservationOutput?: ParsedActionSpec['projectObservationOutput'];
  approvalResultCustody?: ParsedActionSpec['approvalResultCustody'];
  accountAuthorityRetirementStatuses?: ParsedActionSpec['accountAuthorityRetirementStatuses'];
  projectAccountAuthorityRetirementStatus?: ParsedActionSpec['projectAccountAuthorityRetirementStatus'];
  approvalInputCustody?: ParsedActionSpec['approvalInputCustody'];
  approvalInputCustodyForInput?: ParsedActionSpec['approvalInputCustodyForInput'];
  approvalNarrowing?: ParsedActionSpec['approvalNarrowing'];
  projectSessionConfirmation?: ParsedActionSpec['projectSessionConfirmation'];
  execution?: ParsedActionSpec['execution'];
  sideEffectClass?: ParsedActionSpec['sideEffectClass'];
  returnsContent?: ParsedActionSpec['returnsContent'];
  retrySafe?: ParsedActionSpec['retrySafe'];
  workflowRunEditableLiteralInputs?: ParsedActionSpec['workflowRunEditableLiteralInputs'];
  workspaceWrite?: ParsedActionSpec['workspaceWrite'];
  examples?: ParsedActionSpec['examples'];
  prompting?: ParsedActionSpec['prompting'];
  toolExposure?: ParsedActionSpec['toolExposure'];
  contextualDefaults?: ParsedActionSpec['contextualDefaults'];
  sessionTarget?: ParsedActionSpec['sessionTarget'];
  operation?: ParsedActionSpec['operation'];
  operationReentry?: ParsedActionSpec['operationReentry'];
  requiredAuthority?: ParsedActionSpec['requiredAuthority'];
  executionPlacement?: ParsedActionSpec['executionPlacement'];
  clientPresenter?: ParsedActionSpec['clientPresenter'];
  requireClientId?: ParsedActionSpec['requireClientId'];
  executionPlacementForInput?: ParsedActionSpec['executionPlacementForInput'];
  invocationServerIdForInput?: ParsedActionSpec['invocationServerIdForInput'];
  executionPlacements?: ParsedActionSpec['executionPlacements'];
  originalExecution?: ParsedActionSpec['originalExecution'];
  pluginCallerPolicy?: ParsedActionSpec['pluginCallerPolicy'];
  surfaces: ParsedActionSpec['surfaces'];
  inputSchema: ParsedActionSpec['inputSchema'];
  clientActionDomainInputSchema?: ParsedActionSpec['clientActionDomainInputSchema'];
  inputHints?: ParsedActionSpec['inputHints'];
  cli?: ParsedActionSpec['cli'];
  serverTransport?: ParsedActionSpec['serverTransport'];
}>;

/**
 * API and Plugin admission are derived by normalizeActionPublicExposure. A
 * declaration may retain an API exclusion, but cannot grant API admission.
 */
export type PreNormalizedActionSurfaces = Omit<ActionSurfaces, 'api' | 'plugin'> & Readonly<{
  api?: false;
  plugin?: never;
}>;
export type ActionSpecDefinition = Omit<ActionSpecWithoutApproval, 'surfaces'> & Readonly<{
  surfaces: PreNormalizedActionSurfaces;
}>;
export type PreNormalizedActionSpec = ActionSpecDefinition;
export type NormalizedActionSpec = ActionSpecWithoutApproval & Readonly<{
  requiredAuthority: ActionRequiredAuthority;
  executionPlacement: ActionExecutionPlacement;
}>;

export type ActionSpecProjectionKey = 'id' | 'approval' | 'inputSchema' | 'outputSchema' | 'surfaceBindings' | 'requiredAuthority';
export type ActionSpecProjectionMetadata = Omit<PreNormalizedActionSpec, ActionSpecProjectionKey>;

type ActionSpecProjection<TSpec> = TSpec extends unknown
  ? ActionSpecProjectionMetadata & {
    readonly [Key in keyof TSpec as Key extends ActionSpecProjectionKey ? Key : never]: TSpec[Key];
  } & (TSpec extends Readonly<{ surfaces: Readonly<{ api: false }> }> ? Readonly<{
    surfaces: PreNormalizedActionSurfaces & Readonly<{ api: false }>;
  }> : unknown)
  : never;

/**
 * Keeps each registry row's literal id and concrete Zod schema types intact.
 * Runtime validation still goes through ActionSpecSchema; this helper exists so
 * generated author projections do not widen back to ActionId/ZodTypeAny.
 * Validate each declaration with satisfies before projection: an array-wide
 * constraint/check lets one bad row widen or contaminate its healthy siblings.
 */
export function defineActionSpecs<const TSpecs extends readonly unknown[]>(
  specs: TSpecs,
): {
  readonly [Index in keyof TSpecs]: ActionSpecProjection<TSpecs[Index]>;
};
export function defineActionSpecs(
  specs: readonly PreNormalizedActionSpec[],
): readonly PreNormalizedActionSpec[] {
  return specs;
}

/** Static custody or the custody of an admitted input arm. Review retains that arm. */
export function requiresLiveApprovalInput(
  spec: Pick<ActionSpec, 'approvalInputCustody' | 'approvalInputCustodyForInput'>,
  input: unknown,
): boolean {
  return spec.approvalInputCustody === 'live_only' || spec.approvalInputCustodyForInput?.(input) === 'live_only';
}
