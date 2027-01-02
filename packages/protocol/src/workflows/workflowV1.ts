import { RoleWorkspaceWritesV1Schema } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { WorkStartPreferencesV1Schema } from '../sessions/workStartPreferencesV1.js';
import { HomeViewCheckBindingV1Schema, type HomeViewCheckBindingV1 } from '../dataViews/homeViewCheckV1.js';
import { WorkflowStarterOriginV1Schema, type WorkflowStarterOriginV1 } from './workflowStarterOriginV1.js';
import { BrowserOpenViewCommandV1Schema } from '../browser/control/v1.js';
import { WorkflowReadingReportDeclarationV1Schema, isWorkflowReadingReportActionV1,
  omitWorkflowReadingReportInputV1 } from './workflowReportDeclarationV1.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../actions/notificationConfigurationActionIds.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../actions/invokeActionIdV1.js';
import { actionInputRefinementMessage } from '../actions/executor/actionInputValidation.js';
import { DISCUSSION_CREATE_ACTION_ID_V1 } from '../discussions/idsV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema  } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { ConnectedServiceBindingsV2IngressSchema } from '../connect/connectedServiceBindings.js';
import { ExecutionRunResultContractV1Schema, type ExecutionRunResultContractV1 } from '../execution/runs/resultContractV1.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginUiOpenResourceIntentV1Schema } from '../plugins/contributions/ui/resourceLinks.js';
import { InteractionTransientChoiceV1Schema } from '../plugins/interactions/transientV1.js';
import { LaunchProfileRevisionV1Schema } from '../profiles/launchProfileRevisionSchemaV1.js';
import { SessionModelSelectionSchema } from '../providers/selection/v2.js';
import {
  SessionAuthoringSelectionFieldsV1,
} from '../sessions/authoring/selectionFieldsV1.js';
import { PortableRuntimeDescriptorV1Schema } from '../sessions/metadata/runtimeDescriptorV1.js';
import { LeveledSettingChoicesV1Schema } from '../teams/leveledSettingChoicesV1.js';
import { SessionStartSettingsV1Schema } from '../sessions/creation/sessionStartProvenanceV1.js';
import { AcceptedHelperQuietReportV1Schema, AcceptedSessionMessageCollectV1Schema, AdmittedWorkCapacityHoldV1Schema } from '../teams/managedDefaults.js';
import { WorkflowStepComposerDocumentSchema } from './workflowComposerDocumentV1.js';
import { WorkflowRetryV1Schema } from './workflowRetryV1.js';
import { WorkflowActionFieldBindingV1Schema, type WorkflowActionFieldBindingV1 } from './workflowActionFieldBindingV1.js';
export { WorkflowActionFieldBindingV1Schema, WorkflowActionValueReferenceV1Schema,
  type WorkflowActionFieldBindingV1, type WorkflowActionValueReferenceV1 } from './workflowActionFieldBindingV1.js';
import type { WorkflowValidationIssue } from './workflowValidationIssueV1.js';
import {
  WorkflowAuthoredProducerRefSchema,
  WorkflowAuthoredResultReferenceSchema,
  WorkflowBlockIdSchema,
  WorkflowConditionSchema,
  createWorkflowDraftConditionSchema,
  WorkflowConversationSelectionSchema,
  WorkflowInputNameSchema,
  WorkflowResultPathSchema,
  WorkflowValueReferenceSchema,
  type WorkflowCondition,
  type WorkflowValueReference,
} from './workflowReferenceV1.js';
import { WorkflowWorkspaceSelectionSchema } from './workflowWorkspaceV1.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { WorkflowRoleV1Schema, type WorkflowRoleV1 } from '../prompts/roles/rolesV1.js';
import { WorkflowDefinitionRefV1StringSchema } from './workflowDefinitionRefV1.js';
import type { InputFieldHint } from '../inputs/inputFields.js';
import {
  PluginLocalizedStringV2Schema,
  resolvePluginLocalizedStringV2Text,
  type PluginLocalizedStringV2,
} from '../plugins/contributions/publicTypes.js';
import { InputTypeReferenceV1Schema } from '../inputs/inputTypes.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';
import { isWorkflowActionLiteralFieldV1, readWorkflowShellCommandInputV1 } from './workflowMachineCommandInputV1.js';
import { AgentSessionProviderResumeV1Schema } from '../runtime/agentSessionV1.js';
import { readCapabilitySelectionCarrierV1 } from '../reach/sessionCapabilitySelectionV1.js';
import { findInvalidWorkflowResultFieldName } from './workflowResultFieldsV1.js';
import { SessionSpawnEnvironmentVariablesV2Schema, SessionSpawnNewSelectionV2BaseSchema, type SessionSpawnNewSelectionV2 } from '../sessions/creation/sessionSpawnNewSelectionV2.js';
import { isWorkflowRunReadingActionIdV1 } from '../actions/actionIds.js';
import { WorkflowLeafExecutionTargetV1Schema, type WorkflowLeafExecutionTargetV1 } from './workflowExecutionTargetV1.js';
export { WorkflowLeafExecutionTargetV1Schema, type WorkflowLeafExecutionTargetV1 } from './workflowExecutionTargetV1.js';
import { workflowThresholdPolicyShape } from './workflowMetricAnomalyV1.js';
import { WorkflowSkippedReasonV1Schema } from './workflowSkippedReasonV1.js';

export {
  WorkflowStepComposerDocumentSchema,
  type WorkflowStepComposerDocument,
} from './workflowComposerDocumentV1.js';

/**
 * The one canonical, origin-neutral executable workflow definition (FLOW §3.1).
 *
 * UI, CLI, both SDKs, agent Actions and Automation admission all parse through
 * these exports. There is deliberately no second workflow dialect: the editor
 * imports this validator for instant local feedback and the Action host reruns
 * the same parser before any save or start effect.
 */

export const WorkflowInputDefinitionSchema = lazyZodSchema(() => z.strictObject({
  name: WorkflowInputNameSchema,
  valueType: z.enum(['string', 'number', 'boolean', 'json']),
  multiple: z.optional(z.boolean()),
  minItems: z.optional(z.number().check(z.int(), z.positive())),
  uniqueItems: z.optional(z.boolean()),
  conflictsWith: z.optional(z.array(WorkflowInputNameSchema)),
  enum: z.optional(z.array(z.string()).check(z.minLength(1))),
  required: z.boolean(),
  default: zMini.optional(StrictJsonValueSchema),
  /** Resolve the declared context at admission, before the accepted snapshot is written. */
  defaultFrom: z.optional(z.union([
    z.literal('origin_session'),
    z.strictObject({
      kind: z.literal('previous_calendar_month'),
      timeZone: z.optional(z.string().check(z.refine(timeZone => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone });
          return true;
        } catch {
          return false;
        }
      }))),
    }),
  ])),
  description: z.optional(z.string()),
  presentation: z.optional(z.strictObject({
    title: z.optional(PluginLocalizedStringV2Schema),
    description: z.optional(PluginLocalizedStringV2Schema),
    placeholder: z.optional(PluginLocalizedStringV2Schema),
    optionLabels: z.optional(z.record(z.string(), PluginLocalizedStringV2Schema)),
  })),
  optionsSourceId: z.optional(z.string().check(z.minLength(1))),
  inputType: zMini.optional(InputTypeReferenceV1Schema),
}).check(z.superRefine((value, ctx) => {
  const hostType = value.inputType && 'hostType' in value.inputType ? value.inputType.hostType : undefined;
  if ((value.minItems !== undefined || value.uniqueItems !== undefined) && !value.multiple) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('List constraints require a list input', ['multiple']) });
  }
  if (value.multiple && (value.valueType !== 'json' || (hostType !== 'agentParticipant' && hostType !== 'session'))) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('List inputs require the Session or executable participant type', ['multiple']) });
  }
  if (value.defaultFrom === 'origin_session' && (value.default !== undefined || value.valueType !== 'json'
    || value.multiple || hostType !== 'session')) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('A Session context default requires a single typed Session input without a literal default', ['defaultFrom']) });
  }
  if (typeof value.defaultFrom === 'object' && (!value.required || value.valueType !== 'json'
    || value.default !== undefined || value.inputType)) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('A prior month default requires a named, required JSON input without a literal default', ['defaultFrom']) });
  }
  if (value.inputType && (value.optionsSourceId || value.enum)) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('A typed input uses its declared options owner', ['inputType']) });
  }
  if (value.enum !== undefined && (value.valueType !== 'string'
    || (value.default !== undefined && (typeof value.default !== 'string' || !value.enum.includes(value.default))))) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('String choices require a string input and a matching default', ['enum']) });
  }
  if (value.required && value.default !== undefined) {
    ctx.addIssue({
      code: 'custom', ...actionInputRefinementMessage('required inputs cannot have defaults', ['default']),
    });
  }
})));
export type WorkflowInputDefinition = z.infer<typeof WorkflowInputDefinitionSchema>;

/**
 * What a Workflow input is called to a person: its declared presentation title, else its key read as
 * words ("qa_note" → "Qa note"). Every field, chip and review row names an input through this one rule.
 */
export function workflowInputTitle(
  definition: Pick<WorkflowInputDefinition, 'name' | 'presentation'>,
  resolveText: (text: PluginLocalizedStringV2) => string = resolvePluginLocalizedStringV2Text,
): string {
  if (definition.presentation?.title !== undefined) return resolveText(definition.presentation.title);
  const words = definition.name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : definition.name;
}

/** Presentation adapter only: Workflow admission, defaults and references stay Workflow-owned. */
export function workflowInputToFieldHint(
  definition: WorkflowInputDefinition,
  resolveText: (text: PluginLocalizedStringV2) => string = resolvePluginLocalizedStringV2Text,
): InputFieldHint {
  const hasChoices = definition.enum !== undefined || definition.optionsSourceId !== undefined || definition.inputType !== undefined;
  const description = definition.presentation?.description === undefined ? definition.description : resolveText(definition.presentation.description);
  return {
    path: definition.name,
    title: workflowInputTitle(definition, resolveText),
    ...(definition.presentation?.placeholder === undefined ? {} : { placeholder: resolveText(definition.presentation.placeholder) }),
    ...(description === undefined ? {} : { description }),
    // A structured choice is a list unless its declaration says one value.
    widget: hasChoices ? definition.multiple ?? (definition.valueType === 'json' && !definition.inputType) ? 'multiselect' : 'select'
      : definition.valueType === 'string' ? 'text' : definition.valueType,
    required: definition.required,
    ...(definition.inputType ? { inputType: definition.inputType } : {}),
    ...(hasChoices ? { requireExplicitSelection: true } : {}),
    ...(definition.enum === undefined ? {} : {
      options: definition.enum.map((value) => {
        const labels = definition.presentation?.optionLabels;
        const label = labels && Object.hasOwn(labels, value) ? labels[value] : undefined;
        return { value, label: label === undefined ? value : resolveText(label) };
      }),
    }),
    ...(definition.optionsSourceId === undefined ? {} : { optionsSourceId: definition.optionsSourceId }),
  };
}

export const WorkflowResultContractSchema = lazyZodSchema(() => ExecutionRunResultContractV1Schema);
export type WorkflowResultContract = z.infer<typeof WorkflowResultContractSchema>;

/**
 * The audited serializable subset of the incumbent Session authoring contract.
 *
 * Each member keeps its canonical nested schema rather than collapsing to a
 * string id, so a saved definition reproduces the exact Agent target, model
 * connection, permission intent, MCP selection and Connected Service bindings
 * the author chose. Omission inherits; a present value — including an explicit
 * `null` or a value equal to the current default — is a preserved override.
 *
 * Machine placement, directory/checkout, existing-Session identity and prompt
 * content are deliberately absent: those are owned by Run target selection,
 * `workspace`, `conversation` and the Composer document respectively. Raw
 * environment variables and Account/team placement are excluded from this
 * Session-authoring field registry. Execution-only launch values below reuse
 * the Agent launch contract and are not synced Session draft fields.
 */
const WORKFLOW_SESSION_AUTHORING_SELECTION_SHAPE = {
  allowedTools: SessionAuthoringSelectionFieldsV1.allowedTools,
  unlistedTools: SessionAuthoringSelectionFieldsV1.unlistedTools,
  agentTarget: zMini.optional(SessionAuthoringSelectionFieldsV1.agentTarget),
  // The catalog entry carries a `.default(null)` for draft hydration. A workflow
  // definition must distinguish omission from an explicit null, so this consumes
  // the underlying selection schema without that default.
  modelSelection: zMini.optional(zMini.nullable(zMini.lazy(() => SessionModelSelectionSchema))),
  profileId: zMini.optional(SessionAuthoringSelectionFieldsV1.profileId),
  approvalProfileId: zMini.optional(SessionAuthoringSelectionFieldsV1.approvalProfileId),
  permissionMode: zMini.optional(SessionAuthoringSelectionFieldsV1.permissionMode),
  acpSessionModeId: zMini.optional(SessionAuthoringSelectionFieldsV1.acpSessionModeId),
  sessionConfigOptionOverrides: zMini.optional(SessionAuthoringSelectionFieldsV1.sessionConfigOptionOverrides),
  capabilitySelection: zMini.optional(SessionAuthoringSelectionFieldsV1.capabilitySelection),
  // Portable definitions normalize supported V1 persistence into the strict
  // current selection so native/profile/group/team-resource intent survives
  // without carrying unknown fields into exported JSON.
  connectedServices: zMini.optional(zMini.nullable(ConnectedServiceBindingsV2IngressSchema)),
  transcriptStorage: zMini.optional(SessionAuthoringSelectionFieldsV1.transcriptStorage),
  terminal: zMini.optional(SessionAuthoringSelectionFieldsV1.terminal),
  windowsRemoteSessionLaunchMode: zMini.optional(SessionAuthoringSelectionFieldsV1.windowsRemoteSessionLaunchMode),
  windowsRemoteSessionConsole: zMini.optional(SessionAuthoringSelectionFieldsV1.windowsRemoteSessionConsole),
  windowsTerminalWindowName: zMini.optional(SessionAuthoringSelectionFieldsV1.windowsTerminalWindowName),
  runtimeDescriptorV1: zMini.optional(zMini.nullable(PortableRuntimeDescriptorV1Schema)),
} as const;

export const WorkflowSessionAuthoringSelectionSchema = lazyZodSchema(() => z.strictObject(WORKFLOW_SESSION_AUTHORING_SELECTION_SHAPE));
export type WorkflowSessionAuthoringSelection = z.infer<typeof WorkflowSessionAuthoringSelectionSchema>;

/** The Session-authoring field ids a workflow definition round-trips, in editor order. */
export type WorkflowSessionAuthoringSelectionFieldId = keyof typeof WORKFLOW_SESSION_AUTHORING_SELECTION_SHAPE;
export const WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS = Object.freeze(
  Object.keys(WORKFLOW_SESSION_AUTHORING_SELECTION_SHAPE) as WorkflowSessionAuthoringSelectionFieldId[],
);

export const WorkflowStepExecutionSelectionSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowSessionAuthoringSelectionSchema, {
  initialToolCalls: SessionSpawnNewSelectionV2BaseSchema.shape.initialToolCalls,
  codingPromptBehaviorOverrides: SessionSpawnNewSelectionV2BaseSchema.shape.codingPromptBehaviorOverrides,
  /** Incoming runtime intent; arbitration remains at the Session runtime snapshot owner. */
  permissionModeUpdatedAt: z.optional(z.number().check(z.int())),
  /** Execution-only launch environment in the Session spawn vocabulary, composed by the Session spawn owner. */
  environmentVariables: zMini.optional(SessionSpawnEnvironmentVariablesV2Schema),
  /** Native Agent continuation; the Happier conversation may still be fresh. */
  providerSessionResume: zMini.optional(zMini.omit(AgentSessionProviderResumeV1Schema, { source: true })),
  conversation: zMini.optional(WorkflowConversationSelectionSchema),
  workspace: zMini.optional(WorkflowWorkspaceSelectionSchema),
  settings: z.optional(LeveledSettingChoicesV1Schema),
  // New Session choices reuse the Session spawn selection's own fields and schemas,
  // so the New Session chips write exactly these keys (WORKFLOW_SESSION_LAUNCH_FIELD_IDS).
  ...z.pick(SessionSpawnNewSelectionV2BaseSchema, { title: true, organizationPlacement: true, primaryTeamId: true,
    memoryEnabled: true, secretReferenceOverlay: true, teamCredentialBindings: true, projectContext: true,
  } as const satisfies Record<WorkflowSessionLaunchFieldId, true>).shape,
})));
export type WorkflowStepExecutionSelection = z.infer<typeof WorkflowStepExecutionSelectionSchema>;

/** A frozen launch choice, carried by accepted leaves and their retained runtime selection. */
export const WorkflowAcceptedStepExecutionSelectionV1Schema = lazyZodSchema(() => z.extend(z.omit(WorkflowStepExecutionSelectionSchema, { settings: true }), {
  workspaceWrites: z.optional(RoleWorkspaceWritesV1Schema),
  helperQuietReport: z.optional(AcceptedHelperQuietReportV1Schema),
  profileRevision: z.optional(LaunchProfileRevisionV1Schema),
  sessionMessageCollect: z.optional(AcceptedSessionMessageCollectV1Schema),
  startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
  workStartPreferencesV1: z.optional(WorkStartPreferencesV1Schema),
  workCapacityHold: z.optional(AdmittedWorkCapacityHoldV1Schema),
}));
export type WorkflowAcceptedStepExecutionSelectionV1 = z.infer<typeof WorkflowAcceptedStepExecutionSelectionV1Schema>;

/**
 * New Session choices a workflow default or step carries in the Session spawn vocabulary.
 * `secretReferenceOverlay` is a launch choice every new Agent process honours; the rest shape
 * the Session record itself. Machine placement stays with the Run target (steps run on the
 * Run's Machine), so `placementOrigin` and managed-target placement are not step choices.
 */
export const WORKFLOW_SESSION_LAUNCH_FIELD_IDS = Object.freeze([
  'title', 'organizationPlacement', 'primaryTeamId', 'memoryEnabled', 'secretReferenceOverlay', 'teamCredentialBindings', 'projectContext',
] as const satisfies readonly (keyof SessionSpawnNewSelectionV2)[]);
export type WorkflowSessionLaunchFieldId = (typeof WORKFLOW_SESSION_LAUNCH_FIELD_IDS)[number];

/** Selection fields only an Agent step consumes; other leaves never launch an Agent. */
export const WORKFLOW_AGENT_STEP_ONLY_SELECTION_FIELD_IDS = Object.freeze([
  'environmentVariables', 'providerSessionResume', ...WORKFLOW_SESSION_LAUNCH_FIELD_IDS,
] as const satisfies readonly (keyof WorkflowStepExecutionSelection)[]);

/**
 * Choices a background (detached) run cannot honour because it has no Session, terminal or
 * native Session continuation. The one owner for admission refusal and the editor's reason.
 */
export const WORKFLOW_DETACHED_RUN_UNSUPPORTED_SELECTION_FIELD_IDS = Object.freeze([
  'environmentVariables', 'providerSessionResume', 'transcriptStorage', 'terminal',
  'windowsRemoteSessionLaunchMode', 'windowsRemoteSessionConsole', 'windowsTerminalWindowName',
  ...WORKFLOW_SESSION_LAUNCH_FIELD_IDS.filter(field => field !== 'secretReferenceOverlay' && field !== 'projectContext'),
] as const satisfies readonly (keyof WorkflowStepExecutionSelection)[]);

/** Whether a resolved leaf selection carries a choice its execution target cannot honour. */
export function findWorkflowUnsupportedSelectionFieldV1(selection: Readonly<WorkflowStepExecutionSelection>,
  executionTarget: WorkflowLeafExecutionTargetV1): keyof WorkflowStepExecutionSelection | null {
  const managedDirectory = selection.conversation?.kind === 'fresh' && selection.conversation.directory !== undefined;
  if (managedDirectory && executionTarget.kind === 'detached_run') return 'conversation';
  if (managedDirectory && selection.workspace?.kind === 'new_worktree') return 'workspace';
  if (executionTarget.kind !== 'detached_run') return null;
  return WORKFLOW_DETACHED_RUN_UNSUPPORTED_SELECTION_FIELD_IDS.find(field => selection[field] !== undefined) ?? null;
}

function projectStoredCapabilitySelection(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const { mcpSelection, ...canonical } = raw as Record<string, unknown>;
  const capabilitySelection = readCapabilitySelectionCarrierV1(raw);
  return { ...canonical,
    ...(capabilitySelection ? { capabilitySelection } : canonical.capabilitySelection === undefined && mcpSelection != null
      ? { capabilitySelection: { mcp: mcpSelection } } : {}),
  };
}

defineStoredReadProjection(WorkflowSessionAuthoringSelectionSchema, () => (<I extends zMini.core.$ZodType, O extends zMini.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as zMini.ZodMiniPipe<I, O>)(z.transform(projectStoredCapabilitySelection), createStoredReadSchema(lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(WorkflowSessionAuthoringSelectionSchema)))));
defineStoredReadProjection(WorkflowStepExecutionSelectionSchema, () => (<I extends zMini.core.$ZodType, O extends zMini.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as zMini.ZodMiniPipe<I, O>)(z.transform(projectStoredCapabilitySelection), createStoredReadSchema(lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(WorkflowStepExecutionSelectionSchema)))));

/** Executable identities can bind only immutable inputs or the current admitted item. */
export const WorkflowSelectionBindingV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('input'), name: WorkflowInputNameSchema, path: z.optional(WorkflowResultPathSchema) }),
  z.strictObject({ kind: z.literal('item'), field: z.literal('value'), path: z.optional(WorkflowResultPathSchema) }),
]));
export type WorkflowSelectionBindingV1 = z.infer<typeof WorkflowSelectionBindingV1Schema>;
/** Result-selected items can narrow this admitted input roster, never introduce an executable identity. */
export const WorkflowParticipantBindingV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('input'), name: WorkflowInputNameSchema, path: z.optional(WorkflowResultPathSchema) }),
  z.strictObject({ kind: z.literal('item'), field: z.literal('value'), path: z.optional(WorkflowResultPathSchema),
    roster: z.optional(WorkflowInputNameSchema) }),
]));
/**
 * The value an engine-choice input or item supplies (an option key, a Role or an Agent with its
 * model and effort). Authored selections never carry it: `resolveWorkflowStepSelectionV1` projects
 * a bound value once onto the flat `agentTarget` / `modelSelection` / `reasoning_effort` fields.
 */
export const WorkflowLiteralEngineSelectionV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ role: z.string().check(z.minLength(1)) }),
  z.strictObject({ agentTarget: AgentExecutionTargetV1Schema,
    modelSelection: zMini.optional(zMini.nullable(SessionModelSelectionSchema)), effort: z.optional(z.string().check(z.minLength(1))) }),
]));
export type WorkflowLiteralEngineSelectionV1 = z.infer<typeof WorkflowLiteralEngineSelectionV1Schema>;
export const WorkflowStepSelectionV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStepExecutionSelectionSchema, {
  /** The Role that runs the step, as the New Session role chip writes it. */
  roleId: SessionSpawnNewSelectionV2BaseSchema.shape.roleId,
  /** An engine choice supplied by an immutable input or the current item. */
  engine: z.optional(WorkflowSelectionBindingV1Schema),
  participant: z.optional(WorkflowParticipantBindingV1Schema),
  executionTarget: z.optional(WorkflowLeafExecutionTargetV1Schema),
})).check(z.superRefine((selection, context) => {
  if (selection.participant !== undefined && (selection.engine !== undefined || selection.roleId !== undefined || selection.conversation !== undefined
    || selection.agentTarget !== undefined || selection.modelSelection !== undefined
    || selection.executionTarget?.kind === 'detached_run' && selection.permissionMode !== 'read-only')) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A participant owns its Session and launch selection', ['participant']) });
  }
  if (selection.engine !== undefined && selection.roleId !== undefined) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Choose a Role or an engine binding, not both', ['roleId']) });
  }
  if (selection.engine === undefined && selection.roleId === undefined) return;
  for (const field of ['agentTarget', 'modelSelection'] as const) {
    if (selection[field] !== undefined) context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A Role or engine binding chooses the Agent and model', [field]) });
  }
  if (selection.sessionConfigOptionOverrides?.overrides.reasoning_effort !== undefined) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A Role or engine binding chooses the effort', ['sessionConfigOptionOverrides', 'overrides', 'reasoning_effort']) });
  }
})));
export type WorkflowStepSelectionV1 = z.infer<typeof WorkflowStepSelectionV1Schema>;
export const WorkflowDefaultsV1Schema = lazyZodSchema(() => z.safeExtend(WorkflowStepSelectionV1Schema, {
  browserProfileId: BrowserOpenViewCommandV1Schema.shape.profileId,
}));
export type WorkflowDefaultsV1 = z.infer<typeof WorkflowDefaultsV1Schema>;

/** Retained pre-flat Runs keep their admitted engine choice at the stored-read boundary. */
function projectStoredStepSelection(raw: unknown): unknown {
  const projected = projectStoredCapabilitySelection(raw);
  if (!projected || typeof projected !== 'object' || Array.isArray(projected)) return projected;
  const record = projected as Record<string, unknown>;
  const literal = WorkflowLiteralEngineSelectionV1Schema.safeParse(record.engine);
  if (!literal.success) return projected;
  const { engine: _engine, ...selection } = record;
  if ('role' in literal.data) return { ...selection, roleId: literal.data.role };
  const config = WorkflowStepExecutionSelectionSchema.shape.sessionConfigOptionOverrides.safeParse(selection.sessionConfigOptionOverrides);
  if (!config.success) return projected;
  return { ...selection, agentTarget: literal.data.agentTarget,
    ...(literal.data.modelSelection !== undefined ? { modelSelection: literal.data.modelSelection } : {}),
    ...(literal.data.effort !== undefined ? { sessionConfigOptionOverrides: {
      v: 1, updatedAt: config.data?.updatedAt ?? 0,
      overrides: { ...config.data?.overrides, reasoning_effort: { value: literal.data.effort, updatedAt: 0 } },
    } } : {}),
  };
}

for (const schema of [WorkflowStepSelectionV1Schema, WorkflowDefaultsV1Schema]) {
  defineStoredReadProjection(schema, () => {
    const stripped = lazyZodSchema(() => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }));
    const input = z.transform(projectStoredStepSelection);
    const output = createStoredReadSchema(stripped);
    return new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as zMini.ZodMiniPipe<typeof input, typeof output>;
  });
}

/** An authored block title; blank input restores the derived presentation label. */
export const WorkflowBlockNameV1Schema = lazyZodSchema(() => z.optional(z.pipe(z.string().check(z.trim()), z.transform((name) => name || undefined))));

function omitEmptyWorkflowBlockName<T extends { name?: string }>(block: T): T {
  if (block.name === undefined) delete block.name;
  return block;
}

/** Relative to the immediately preceding block in the same ordered list. Omission means success. */
export const WorkflowRunWhenV1Schema = lazyZodSchema(() => z.enum(['success', 'failure', 'always']));
export type WorkflowRunWhenV1 = z.infer<typeof WorkflowRunWhenV1Schema>;

export type WorkflowOnFailureV1 = Readonly<{
  then: 'stop' | 'continue';
  steps?: readonly WorkflowBlock[];
}>;

const workflowOnFailureFields = <T extends z.ZodMiniType>(block: T) => ({
  onFailure: z.optional(z.strictObject({
    then: z.enum(['stop', 'continue']),
    steps: z.optional(z.array(block)),
  })),
});

function canonicalFailureFields(): { onFailure: z.ZodMiniOptional<z.ZodMiniType<WorkflowOnFailureV1>> } {
  return workflowOnFailureFields(z.lazy((): z.ZodMiniType<WorkflowBlock> => WorkflowBlockSchema));
}

const RAW_TEMPLATE_INTERPOLATION_PATTERN = /\{\{/;

export function isWorkflowDecisionPromptStatic(text: string): boolean {
  return !RAW_TEMPLATE_INTERPOLATION_PATTERN.test(text);
}

// Only these typed draft number fields use NaN for an empty edit buffer. Native JSON writes it as null.
const WorkflowEmptyDraftNumberSchema = lazyZodSchema(() => z.union([
  z.nan(), z.pipe(z.null(), z.transform(() => Number.NaN)),
]));
const WorkflowDraftNumberSchema = lazyZodSchema(() => z.union([z.number(), WorkflowEmptyDraftNumberSchema]));
const WorkflowDraftConditionSchema = lazyZodSchema(() => createWorkflowDraftConditionSchema(WorkflowEmptyDraftNumberSchema));

function createWorkflowDecisionModeSchema(draft: boolean) {
  const choices = z.array(z.string().check(z.minLength(1)));
  const bound = draft ? WorkflowDraftNumberSchema : z.number();
  const score = z.strictObject({ kind: z.literal('score'), min: bound, max: bound });
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('yesno') }),
    z.strictObject({ kind: z.literal('choice'), choices: draft ? choices : choices.check(z.minLength(2)) }),
    draft ? score : score.check(z.refine(
      (mode) => Number.isFinite(mode.min) && Number.isFinite(mode.max) && mode.max > mode.min,
      actionInputRefinementMessage('Score decisionMode requires finite bounds with max > min', ['max']),
    )),
  ]);
}

/**
 * Optional typed tool-free decision mode for an Agent step.
 * When set, the coordinator executes the step with zero tools (`tools: []`),
 * passes structured `input` values in a delimited data block, and validates
 * the typed decision output (`yesno` | `choice` | `score`).
 */
export const WorkflowDecisionModeV1Schema = lazyZodSchema(() => createWorkflowDecisionModeSchema(false));
const WorkflowDraftDecisionModeV1Schema = lazyZodSchema(() => createWorkflowDecisionModeSchema(true));
export type WorkflowDecisionModeV1 = z.infer<typeof WorkflowDecisionModeV1Schema>;

/**
 * Derives the canonical structured JSON `ExecutionRunResultContractV1` for a
 * tool-free `decisionMode` step so both Session prompts and detached Execution
 * Run decoders advertise and validate the exact same decision schema (`yesno`
 * boolean, `choice` enum, or bounded `score`, either bare or `{ value, reason? }`).
 */
export function resolveWorkflowDecisionModeResultContractV1(
  mode: WorkflowDecisionModeV1,
  representation: 'reply' | 'stored' = 'reply',
): Extract<ExecutionRunResultContractV1, { kind: 'json' }> {
  const valueSchema = mode.kind === 'yesno'
    ? { type: 'boolean' as const }
    : mode.kind === 'choice'
      ? { type: 'string' as const, enum: [...mode.choices] }
      : { type: 'number' as const, minimum: mode.min, maximum: mode.max };
  const storedSchema = {
    type: 'object' as const,
    required: ['value'],
    additionalProperties: false as const,
    properties: {
      value: valueSchema,
      reason: { type: 'string' as const },
    },
  };
  return {
    kind: 'json',
    // The step decoder wraps bare replies. References always read the stored object.
    schema: representation === 'stored' ? storedSchema : { anyOf: [valueSchema, storedSchema] },
  };
}

/**
 * Resolves the effective `ExecutionRunResultContractV1` for a Workflow step.
 * When `decisionMode` is declared, its derived structured decision contract
 * governs both model prompting and detached result decoding.
 */
export function resolveWorkflowStepResultContractV1(
  step: Readonly<{ result: ExecutionRunResultContractV1; decisionMode?: WorkflowDecisionModeV1 }>,
): ExecutionRunResultContractV1 {
  return step.decisionMode !== undefined
    ? resolveWorkflowDecisionModeResultContractV1(step.decisionMode)
    : step.result;
}

/** A single workspace-root file declared before the Run is admitted. */
export const WorkflowStepReportFileV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.regex(/^(?!\.{1,2}$)[^\x00-\x1f\x7f/\\:]+$/u)),
  mimeType: z.string().check(z.regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/iu)),
}));


const workflowMetricReactionFields = {
  name: z.string().check(z.minLength(1)),
  notifyBlockId: WorkflowBlockIdSchema,
};
const WorkflowHomeMetricThresholdV1Schema = lazyZodSchema(() => z.pick(z.strictObject(workflowThresholdPolicyShape), {
  direction: true, threshold: true, severeThreshold: true,
}));
export type WorkflowHomeMetricThresholdV1 = z.infer<typeof WorkflowHomeMetricThresholdV1Schema>;

export const WORKFLOW_METRIC_CROSSING_INPUT_SOURCES_V1 = ['period', 'value', 'limit', 'view'] as const;
const WorkflowMetricCrossingInputsV1Schema = lazyZodSchema(() =>
  z.record(WorkflowInputNameSchema, z.enum(WORKFLOW_METRIC_CROSSING_INPUT_SOURCES_V1)));
export type WorkflowMetricCrossingInputsV1 = z.infer<typeof WorkflowMetricCrossingInputsV1Schema>;
const WorkflowMetricReactionV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...workflowMetricReactionFields, crossingInputs: z.optional(WorkflowMetricCrossingInputsV1Schema) }),
  z.strictObject({ name: workflowMetricReactionFields.name, homeThreshold: WorkflowHomeMetricThresholdV1Schema,
    crossingInputs: z.optional(WorkflowMetricCrossingInputsV1Schema) }),
]));
export type WorkflowMetricReactionV1 = z.infer<typeof WorkflowMetricReactionV1Schema>;

const workflowStepFields = lazyZodSchema(() => z.strictObject({
  kind: z.literal('step'),
  oneAtATime: z.optional(z.literal(true)),
  id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  document: zMini.extend(WorkflowStepComposerDocumentSchema, { text: z.string() }),
  /** Create or acquire the Session without admitting a turn. */
  inputMode: z.optional(z.literal('none')),
  /** Use the preceding Notify action's admitted metric crossing as structured prompt input. */
  metricReaction: z.optional(WorkflowMetricReactionV1Schema),
  promptArtifactId: z.optional(z.uuid()),
  /** Optional typed tool-free decision mode (`yesno` | `choice` | `score`). */
  decisionMode: z.optional(WorkflowDecisionModeV1Schema),
  /** Prepared round producer for a compiled Review verification leaf. */
  reviewVerification: z.optional(WorkflowAuthoredResultReferenceSchema),
  execution: z.optional(WorkflowStepSelectionV1Schema),
  input: z._default(z.array(WorkflowValueReferenceSchema), []),
  reportFile: z.optional(WorkflowStepReportFileV1Schema),
  /** Previous results carrying Artifact images, separate from the prompt text. */
  imageInputs: z.optional(z.array(WorkflowAuthoredResultReferenceSchema)),
  /** Publish this leaf as a reply to the exact producer's committed Discussion result. */
  discussionReplyTo: z.optional(WorkflowAuthoredProducerRefSchema),
  result: zMini._default(WorkflowResultContractSchema, { kind: 'text' }),
  timeoutMs: z.optional(z.number().check(z.int(), z.positive(), z.int())),
  pauseForReview: z.optional(z.boolean()),
  showProvisionalResult: z.optional(z.boolean()),
  onlyWhen: zMini.optional(WorkflowConditionSchema),
  runWhen: z.optional(WorkflowRunWhenV1Schema),
  ...canonicalFailureFields(),
  retry: z.optional(WorkflowRetryV1Schema),
}));

export const WorkflowStepSchema = lazyZodSchema(() => workflowStepFields.check(
  z.refine((step) => step.inputMode === 'none' || step.promptArtifactId !== undefined || step.document.text.length > 0,
    actionInputRefinementMessage('An Agent step needs a prompt or explicit inputless creation', ['document', 'text'])),
  z.refine((step) => step.promptArtifactId === undefined || (step.metricReaction !== undefined && step.inputMode !== 'none'),
    actionInputRefinementMessage('A saved prompt is a metric response with Agent input', ['promptArtifactId'])),
  z.refine((step) => !step.imageInputs?.length || step.inputMode !== 'none',
    actionInputRefinementMessage('Image inputs require a step with a prompt', ['imageInputs'])),
  z.refine((step) => step.decisionMode === undefined || isWorkflowDecisionPromptStatic(step.document.text),
    actionInputRefinementMessage('decisionMode prompts cannot use raw {{...}} template interpolation; pass dynamic data via structured input references', ['document', 'text'])),
  z.superRefine(refineWorkflowStepPublication),
  z.overwrite(omitEmptyWorkflowBlockName),
));
function refineWorkflowStepPublication(step: { showProvisionalResult?: boolean; pauseForReview?: boolean }, ctx: z.core.$RefinementCtx) {
  if (step.showProvisionalResult && step.pauseForReview) ctx.addIssue({
    code: 'custom', ...actionInputRefinementMessage('A provisional result cannot be combined with a review hold', ['showProvisionalResult']),
  });
}

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const WorkflowAgentLeafV1Schema = WorkflowStepSchema;
export type WorkflowAgentLeafV1 = WorkflowStep;
const workflowLeafFields = { id: WorkflowBlockIdSchema, name: WorkflowBlockNameV1Schema, execution: zMini.optional(WorkflowStepSelectionV1Schema), onlyWhen: zMini.optional(WorkflowConditionSchema), runWhen: zMini.optional(WorkflowRunWhenV1Schema) };
function refineWorkflowActionBindings(value: Readonly<{ actionId: string; input: Record<string, WorkflowActionFieldBindingV1>; canvasDiscussionPublication?: unknown; report?: { previousSampleInput?: string } }>, context: z.core.$RefinementCtx) {
  if (value.report?.previousSampleInput !== undefined && value.actionId !== ACTION_INVOKE_ACTION_ID_V1) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A previous sample requires a catalog reading Action', ['report', 'previousSampleInput']) });
  }
  if (value.report !== undefined && !isWorkflowReadingReportActionV1(value.actionId)) {
    const readOnly = value.input.requiredReadOnly;
    if (value.actionId !== ACTION_INVOKE_ACTION_ID_V1 || readOnly?.kind !== 'literal' || readOnly.value !== true) {
      context.addIssue({ code: 'custom', ...actionInputRefinementMessage('This step does not declare a Workflow reading source', ['report']) });
    }
  }
  if (value.canvasDiscussionPublication && value.actionId !== DISCUSSION_CREATE_ACTION_ID_V1) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Canvas publication requires the Discussion create Action', ['canvasDiscussionPublication']) });
  }
  for (const [field, binding] of Object.entries(value.input)) {
    if (!isWorkflowActionLiteralFieldV1(value.actionId, field)) continue;
    const literal = binding.kind === 'literal'
      || field === 'argv' && binding.kind === 'list' && binding.items.every(item => item.kind === 'literal');
    if (!literal && !readWorkflowShellCommandInputV1(value.actionId, field, binding)) {
      context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Use literal shell syntax or a whole declared string input for a command', ['input', field]) });
    }
  }
}
export const WorkflowActionLeafV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowLeafFields, kind: z.literal('action'),
  metricReaction: z.optional(WorkflowMetricReactionV1Schema),
  oneAtATime: z.optional(z.literal(true)),
  reviewVerification: z.optional(WorkflowAuthoredResultReferenceSchema),
  ...canonicalFailureFields(),
  retry: z.optional(WorkflowRetryV1Schema),
  actionId: z.string().check(z.minLength(1), z.refine((id) => !id.startsWith('workflow.run.')
    || isWorkflowRunReadingActionIdV1(id), 'Workflow composition uses a Workflow leaf')),
  input: z._default(z.record(z.string().check(z.minLength(1)), WorkflowActionFieldBindingV1Schema), {}),
  report: z.optional(WorkflowReadingReportDeclarationV1Schema),
  canvasDiscussionPublication: z.optional(z.strictObject({
    result: WorkflowAuthoredProducerRefSchema,
  })),
  timeoutMs: z.optional(z.number().check(z.int(), z.positive(), z.int())),
  pauseForReview: z.optional(z.boolean()),
}).check(z.refine((leaf) => leaf.metricReaction === undefined
  || (leaf.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID && 'homeThreshold' in leaf.metricReaction && leaf.metricReaction.crossingInputs === undefined)
  || leaf.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1
  || leaf.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
  actionInputRefinementMessage('This Action does not support the check response bindings', ['metricReaction'])),
z.superRefine(refineWorkflowActionBindings), z.overwrite((value) => {
  const input = omitWorkflowReadingReportInputV1(value.actionId, value.input);
  return omitEmptyWorkflowBlockName(input === value.input ? value : { ...value, input });
})));
export type WorkflowActionLeafV1 = z.infer<typeof WorkflowActionLeafV1Schema>;
export const WorkflowNestedLeafV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowLeafFields, kind: z.literal('workflow'),
  oneAtATime: z.optional(z.literal(true)), workflowRef: WorkflowDefinitionRefV1StringSchema,
  metricReaction: z.optional(WorkflowMetricReactionV1Schema),
  ...canonicalFailureFields(),
  input: z._default(z.record(WorkflowInputNameSchema, WorkflowValueReferenceSchema), {}),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
export type WorkflowNestedLeafV1 = z.infer<typeof WorkflowNestedLeafV1Schema>;
/** Store deadlines at the same precision used by the Home's clock and databases. */
export const WorkflowWaitEndsAtV1Schema = lazyZodSchema(() => z.iso.datetime({ precision: 3 }));
const workflowWaitFields = () => ({
  waitEndsAt: z.optional(WorkflowWaitEndsAtV1Schema),
  dateOnly: z.optional(z.literal(true)),
  waitKind: z.optional(z.string().check(z.trim(), z.minLength(1))),
  choices: z.optional(z.array(z.extend(InteractionTransientChoiceV1Schema, { requireNote: z.optional(z.boolean()) }))
    .check(z.minLength(1), z.refine(choices => new Set(choices.map(choice => choice.id)).size === choices.length, 'Wait choice ids must be unique'))),
  links: z.optional(z.array(z.strictObject({
    label: z.string().check(z.trim(), z.minLength(1)),
    intent: asProtocolZod(PluginUiOpenResourceIntentV1Schema),
  }))),
});
function isValidWorkflowDateOnlyWait(wait: { dateOnly?: true; waitEndsAt?: string; waitEndsAtFrom?: unknown; choices?: unknown; result?: unknown }): boolean {
  return wait.dateOnly !== true
    || ((wait.waitEndsAt !== undefined || wait.waitEndsAtFrom !== undefined) && wait.choices === undefined && wait.result === undefined);
}
export const WorkflowWaitMetadataV1Schema = lazyZodSchema(() => z.strictObject(workflowWaitFields())
  .check(z.refine(isValidWorkflowDateOnlyWait, 'A date-only Wait requires a date and cannot collect an answer')));
export type WorkflowWaitMetadataV1 = z.infer<typeof WorkflowWaitMetadataV1Schema>;
export const WorkflowWaitLeafV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowLeafFields, kind: z.literal('wait'), document: WorkflowStepComposerDocumentSchema,
  ...canonicalFailureFields(),
  ...workflowWaitFields(),
  waitEndsAtFrom: z.optional(WorkflowValueReferenceSchema),
  /** Facts shown for this human decision, captured before entering the hold. */
  input: z.optional(z.array(WorkflowValueReferenceSchema)),
  result: zMini.optional(WorkflowResultContractSchema),
}).check(z.overwrite(omitEmptyWorkflowBlockName),
  z.refine(wait => wait.waitEndsAt === undefined || wait.waitEndsAtFrom === undefined, 'A Wait has one source for its date'),
  z.refine(isValidWorkflowDateOnlyWait, 'A date-only Wait requires a date and cannot collect an answer')));
export type WorkflowWaitLeafV1 = z.infer<typeof WorkflowWaitLeafV1Schema>;

/** Whether a Wait asks for an answer. One that doesn't only asks to go on, so its no is stopping the Run, never a withdrawal. */
export function workflowWaitAsksForAnswerV1({ result, choices }: Readonly<{
  result?: unknown;
  choices?: WorkflowWaitLeafV1['choices'];
}>): boolean {
  return result !== undefined || choices !== undefined;
}

export function projectWorkflowWaitMetadataV1(leaf: WorkflowWaitLeafV1, waitEndsAt = leaf.waitEndsAt): WorkflowWaitMetadataV1 | undefined {
  const { waitKind, choices, links, dateOnly, waitEndsAtFrom } = leaf;
  if (waitEndsAtFrom !== undefined && waitEndsAt === undefined) return undefined;
  if (waitKind === undefined && choices === undefined && links === undefined && waitEndsAt === undefined) return undefined;
  return {
    ...(waitEndsAt === undefined ? {} : { waitEndsAt }),
    ...(dateOnly === undefined ? {} : { dateOnly }),
    ...(waitKind === undefined ? {} : { waitKind }),
    ...(choices === undefined ? {} : { choices }),
    ...(links === undefined ? {} : { links }),
  };
}
export const WorkflowFinishLeafV1Schema = lazyZodSchema(() => z.strictObject({
  id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  kind: z.literal('finish'),
  outcome: z._default(WorkflowSkippedReasonV1Schema, 'no_work'),
  summary: zMini.optional(WorkflowValueReferenceSchema),
  onlyWhen: zMini.optional(WorkflowConditionSchema),
  runWhen: z.optional(WorkflowRunWhenV1Schema),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
export type WorkflowFinishLeafV1 = z.infer<typeof WorkflowFinishLeafV1Schema>;

export const WorkflowCodeLeafV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowLeafFields,
  kind: z.literal('code'),
  oneAtATime: z.optional(z.literal(true)),
  ...canonicalFailureFields(),
  retry: z.optional(WorkflowRetryV1Schema),
  code: z.string().check(z.minLength(1)),
  timeoutMs: z.optional(z.number().check(z.int(), z.positive(), z.int())),
  input: z._default(z.array(WorkflowValueReferenceSchema), []),
  output: zMini.optional(WorkflowResultContractSchema),
  pauseForReview: z.optional(z.boolean()),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
export type WorkflowCodeLeafV1 = z.infer<typeof WorkflowCodeLeafV1Schema>;

export const WorkflowLeafV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  WorkflowAgentLeafV1Schema,
  WorkflowActionLeafV1Schema,
  WorkflowNestedLeafV1Schema,
  WorkflowWaitLeafV1Schema,
  WorkflowFinishLeafV1Schema,
  WorkflowCodeLeafV1Schema,
]));
export type WorkflowLeafV1 = z.infer<typeof WorkflowLeafV1Schema>;
function refineWorkflowEvaluatorRunWhen(value: Readonly<{ runWhen?: WorkflowRunWhenV1 }>, context: z.core.$RefinementCtx) {
  if (value.runWhen !== undefined && value.runWhen !== 'success') {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('An evaluator runs after a successful round body and can be skipped with Only run when', ['runWhen']) });
  }
}
export const WorkflowEvaluatorLeafV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [WorkflowAgentLeafV1Schema, WorkflowActionLeafV1Schema]).check(z.superRefine(refineWorkflowEvaluatorRunWhen)));
export type WorkflowEvaluatorLeafV1 = z.infer<typeof WorkflowEvaluatorLeafV1Schema>;

export const WORKFLOW_FAILURE_POLICIES = ['fail_stop', 'collect_outcomes'] as const;
export type WorkflowFailurePolicy = (typeof WORKFLOW_FAILURE_POLICIES)[number];

export const WORKFLOW_ITEM_EXECUTION_MODES = ['sequential', 'parallel'] as const;
export type WorkflowItemExecutionMode = (typeof WORKFLOW_ITEM_EXECUTION_MODES)[number];

export const WORKFLOW_EVALUATOR_HISTORY_MODES = ['none', 'latest', 'all'] as const;
export type WorkflowEvaluatorHistoryMode = (typeof WORKFLOW_EVALUATOR_HISTORY_MODES)[number];

/** One lane of a Side by side group; its optional authored name captions the lane (07: "lanes carry their authored names or 'Lane {n}'"). */
export type WorkflowParallelBranch = Readonly<{ id: string; name?: string; blocks: readonly WorkflowBlock[] }>;

const WorkflowMaxIterationsInputSchema = lazyZodSchema(() => z.strictObject({ kind: z.literal('input'), name: WorkflowInputNameSchema }));
export const WorkflowLoopLimitV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));
export const WorkflowMaxIterationsV1Schema = lazyZodSchema(() => z.union([
  WorkflowLoopLimitV1Schema, WorkflowMaxIterationsInputSchema,
]));
const WorkflowDraftMaxIterationsV1Schema = lazyZodSchema(() => z.union([
  WorkflowDraftNumberSchema, WorkflowMaxIterationsInputSchema,
]));
export type WorkflowMaxIterationsV1 = z.infer<typeof WorkflowMaxIterationsV1Schema>;

export type WorkflowRepetition =
  | Readonly<{ kind: 'count'; count: WorkflowValueReference }>
  | Readonly<{
    kind: 'items';
    items: WorkflowValueReference;
    execution: WorkflowItemExecutionMode;
    failurePolicy: WorkflowFailurePolicy;
    maxConcurrent?: number;
  }>
  | Readonly<{ kind: 'until'; maxIterations: WorkflowMaxIterationsV1; maxElapsedMs?: WorkflowMaxIterationsV1; stopWhen: WorkflowCondition }>
  | Readonly<{
    kind: 'evaluate';
    maxIterations: WorkflowMaxIterationsV1;
    evaluator: WorkflowEvaluatorLeafV1;
    history: WorkflowEvaluatorHistoryMode;
  }>;

export type WorkflowBlock =
  | WorkflowLeafV1
  | Readonly<{
    kind: 'group';
    id: string;
    name?: string;
    purpose?: 'setup';
    body: readonly WorkflowBlock[];
    always?: readonly WorkflowBlock[];
    onlyWhen?: WorkflowCondition;
    runWhen?: never;
  }>
  | Readonly<{
    kind: 'parallel';
    id: string;
    name?: string;
    branches: readonly WorkflowParallelBranch[];
    failurePolicy: WorkflowFailurePolicy;
    maxConcurrent?: number;
    onlyWhen?: WorkflowCondition;
    runWhen?: WorkflowRunWhenV1;
  }>
  | Readonly<{
    kind: 'loop';
    id: string;
    name?: string;
    body: readonly WorkflowBlock[];
    repetition: WorkflowRepetition;
    onlyWhen?: WorkflowCondition;
    runWhen?: WorkflowRunWhenV1;
  }>
  | Readonly<{
    kind: 'if';
    id: string;
    name?: string;
    when: WorkflowCondition;
    then: readonly WorkflowBlock[];
    otherwise: readonly WorkflowBlock[];
    runWhen?: WorkflowRunWhenV1;
  }>;

/** Whether a block kind can publish an invocation workspace descriptor. */
export function canWorkflowBlockProduceWorkspaceV1(block: Pick<WorkflowBlock, 'kind'> | undefined): boolean {
  return block?.kind === 'step' || block?.kind === 'action' || block?.kind === 'code' || block?.kind === 'workflow';
}

export const WorkflowEvaluateRepetitionFieldsSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('evaluate'),
  maxIterations: WorkflowMaxIterationsV1Schema,
  history: z.enum(WORKFLOW_EVALUATOR_HISTORY_MODES),
}));

const WorkflowMaxConcurrentSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.int()));

function createWorkflowRepetitionSchema(
  evaluator: z.ZodMiniType,
  maxIterations: z.ZodMiniType<WorkflowMaxIterationsV1> = WorkflowMaxIterationsV1Schema,
  stopWhen = WorkflowConditionSchema,
  maxConcurrent: z.ZodMiniType<number> = WorkflowMaxConcurrentSchema,
) {
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('count'), count: WorkflowValueReferenceSchema }),
    z.strictObject({
      kind: z.literal('items'),
      items: WorkflowValueReferenceSchema,
      execution: z.enum(WORKFLOW_ITEM_EXECUTION_MODES),
      failurePolicy: z.enum(WORKFLOW_FAILURE_POLICIES),
      maxConcurrent: z.optional(maxConcurrent),
    }),
    z.strictObject({
      kind: z.literal('until'),
      maxIterations,
      maxElapsedMs: z.optional(maxIterations),
      stopWhen,
    }),
    lazyZodSchema(() => z.extend(WorkflowEvaluateRepetitionFieldsSchema, { evaluator, maxIterations })),
  ]);
}
export const WorkflowRepetitionSchema = createWorkflowRepetitionSchema(WorkflowEvaluatorLeafV1Schema) as z.ZodMiniType<WorkflowRepetition>;

/** Insertion keeps canonical fields while allowing the edit owner to assign identities. */
export type WorkflowInsertBlockV1 =
  | { [TKind in WorkflowLeafV1['kind']]: Omit<Extract<WorkflowLeafV1, { kind: TKind }>, 'id'> & { id?: string } }[WorkflowLeafV1['kind']]
  | (Omit<Extract<WorkflowBlock, { kind: 'parallel' }>, 'id' | 'branches'> & {
    id?: string; branches: readonly { id?: string; blocks: readonly WorkflowInsertBlockV1[] }[];
  })
  | (Omit<Extract<WorkflowBlock, { kind: 'loop' }>, 'id' | 'body' | 'repetition'> & {
    id?: string; body: readonly WorkflowInsertBlockV1[];
    repetition: Exclude<WorkflowRepetition, { kind: 'evaluate' }>
      | (Omit<Extract<WorkflowRepetition, { kind: 'evaluate' }>, 'evaluator'> & {
        evaluator: (Omit<WorkflowStep, 'id'> | Omit<WorkflowActionLeafV1, 'id'>) & { id?: string };
      });
  })
  | (Omit<Extract<WorkflowBlock, { kind: 'if' }>, 'id' | 'then' | 'otherwise'> & {
    id?: string; then: readonly WorkflowInsertBlockV1[]; otherwise: readonly WorkflowInsertBlockV1[];
  })
  | (Omit<Extract<WorkflowBlock, { kind: 'group' }>, 'id' | 'body' | 'always'> & {
    id?: string; body: readonly WorkflowInsertBlockV1[]; always?: readonly WorkflowInsertBlockV1[];
  });

// Canonical non-recursive fields, also used by insertion's optional-id dialect.
export const WorkflowParallelBlockFieldsSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('parallel'), id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  failurePolicy: z.enum(WORKFLOW_FAILURE_POLICIES),
  maxConcurrent: z.optional(WorkflowMaxConcurrentSchema),
  onlyWhen: zMini.optional(WorkflowConditionSchema),
  runWhen: z.optional(WorkflowRunWhenV1Schema),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
export const WorkflowLoopBlockFieldsSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('loop'), id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  repetition: WorkflowRepetitionSchema,
  onlyWhen: zMini.optional(WorkflowConditionSchema),
  runWhen: z.optional(WorkflowRunWhenV1Schema),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
export const WorkflowIfBlockFieldsSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('if'), id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  when: WorkflowConditionSchema,
  runWhen: z.optional(WorkflowRunWhenV1Schema),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));
const WorkflowGroupFieldsSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('group'), id: WorkflowBlockIdSchema,
  name: WorkflowBlockNameV1Schema,
  purpose: z.optional(z.literal('setup')),
  onlyWhen: zMini.optional(WorkflowConditionSchema),
}).check(z.overwrite(omitEmptyWorkflowBlockName)));

const WorkflowParallelBranchFieldsSchema = lazyZodSchema(() => z.strictObject({ id: WorkflowBlockIdSchema, name: WorkflowBlockNameV1Schema }));
function isBlockRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Visits only block lists; conditions and JSON retain their own schema owners. */
export function workflowChildLists(value: WorkflowBlock): { blocks: readonly WorkflowBlock[]; path: (string | number)[] }[];
export function workflowChildLists(value: unknown, includeEvaluator: boolean): { blocks: unknown[]; path: (string | number)[] }[];
export function workflowChildLists(value: unknown, includeEvaluator = false): { blocks: readonly unknown[]; path: (string | number)[] }[] {
  if (!isBlockRecord(value)) return [];
  if (value.kind === 'parallel' && Array.isArray(value.branches)) {
    return value.branches.flatMap((branch, index) => isBlockRecord(branch) && Array.isArray(branch.blocks)
      ? [{ blocks: branch.blocks, path: ['branches', index, 'blocks'] }] : []);
  }
  const keys = value.kind === 'loop' ? ['body'] : value.kind === 'if' ? ['then', 'otherwise']
    : value.kind === 'group' ? ['body', 'always'] : [];
  const lists = keys.flatMap((key) => Array.isArray(value[key]) ? [{ blocks: value[key], path: [key] }] : []);
  if (includeEvaluator && value.kind === 'loop' && isBlockRecord(value.repetition) && value.repetition.kind === 'evaluate') {
    for (const list of workflowChildLists(value.repetition.evaluator, false)) {
      lists.push({ blocks: list.blocks, path: ['repetition', 'evaluator', ...list.path.map(String)] });
    }
  }
  if (isBlockRecord(value.onFailure) && Array.isArray(value.onFailure.steps)) {
    return [...lists, { blocks: value.onFailure.steps, path: ['onFailure', 'steps'] }];
  }
  return lists;
}

type WorkflowWalkOptions = Readonly<{ excludeFailureOnly?: boolean }>;

/** Authored depth-first order, including evaluators; stored projections need no full block admission. */
export function walkWorkflowBlocks(blocks: readonly WorkflowBlock[], order?: 'execution', options?: WorkflowWalkOptions): readonly WorkflowBlock[];
export function walkWorkflowBlocks(blocks: readonly unknown[], order?: 'execution', options?: WorkflowWalkOptions): readonly unknown[];
export function walkWorkflowBlocks(blocks: readonly unknown[], order?: 'execution', options?: WorkflowWalkOptions): readonly unknown[] {
  const collected: unknown[] = [];
  const pending = [...blocks].reverse();
  while (pending.length > 0) {
    const block = pending.pop();
    if (options?.excludeFailureOnly && isBlockRecord(block) && block.runWhen === 'failure') continue;
    collected.push(block);
    const repetition = isBlockRecord(block) && block.kind === 'loop' && isBlockRecord(block.repetition)
      && block.repetition.kind === 'evaluate' ? block.repetition : undefined;
    if (repetition && order === 'execution') pending.push(repetition.evaluator);
    const lists = workflowChildLists(block, false);
    for (let listIndex = lists.length - 1; listIndex >= 0; listIndex -= 1) {
      const { blocks: list, path } = lists[listIndex]!;
      if (options?.excludeFailureOnly && path[0] === 'onFailure') continue;
      for (let index = list.length - 1; index >= 0; index -= 1) pending.push(list[index]);
    }
    if (repetition && order !== 'execution') pending.push(repetition.evaluator);
  }
  return collected;
}

function workflowFieldsWithOptionalId<T extends z.core.$ZodShape>(schema: z.ZodMiniObject<T>) {
  // Rebuild the same strict field shape before changing id: Zod's partial()
  // rejects object overwrite checks. The variant retains the canonical fields.
  return z.extend(z.strictObject(schema.shape), { id: zMini.optional(WorkflowBlockIdSchema) });
}

function replaceWorkflowChildFields<T extends z.ZodMiniObject, Fields extends z.core.$ZodShape>(schema: T, fields: Fields) {
  // The field refinements inspect the unchanged leaf data. Preserve them while
  // replacing recursive children with the structural walk's own elements.
  const shape = { ...schema.shape, ...fields };
  return z.core.clone(schema, { ...schema._zod.def, shape }) as unknown as
    z.ZodMiniObject<Omit<T['shape'], keyof Fields> & Fields>;
}

/** One structural engine for canonical parsing, ingress and normalization. */
function createWorkflowBlockSchema<T extends WorkflowIngressBlock | WorkflowInsertBlockV1>(dialect: 'canonical' | 'ingress' | 'insert' | 'stored' | 'draft'): z.ZodMiniType<T> {
  const allowShorthand = dialect === 'ingress';
  const optionalIds = dialect === 'insert';
  const requiredBody = <TBlock extends z.ZodMiniType>(block: TBlock) => {
    const list = z.array(block);
    return dialect === 'draft' ? list : list.check(z.minLength(1));
  };
  const draftNumericFields = {
    timeoutMs: z.optional(WorkflowDraftNumberSchema),
    retry: z.optional(replaceWorkflowChildFields(WorkflowRetryV1Schema, { maxAttempts: WorkflowDraftNumberSchema })),
  };
  const step = dialect === 'draft' ? replaceWorkflowChildFields(workflowStepFields, {
    ...draftNumericFields, decisionMode: z.optional(WorkflowDraftDecisionModeV1Schema),
  }).check(z.superRefine(refineWorkflowStepPublication))
    : optionalIds ? workflowFieldsWithOptionalId(WorkflowStepSchema).check(z.superRefine(refineWorkflowStepPublication),
      z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowStepSchema;
  const action = dialect === 'draft' ? replaceWorkflowChildFields(WorkflowActionLeafV1Schema, draftNumericFields)
    : optionalIds ? workflowFieldsWithOptionalId(WorkflowActionLeafV1Schema).check(z.superRefine(refineWorkflowActionBindings), z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowActionLeafV1Schema;
  const workflow = optionalIds ? workflowFieldsWithOptionalId(WorkflowNestedLeafV1Schema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowNestedLeafV1Schema;
  const wait = dialect === 'draft' ? replaceWorkflowChildFields(WorkflowWaitLeafV1Schema, { document: workflowStepFields.shape.document })
    : optionalIds ? workflowFieldsWithOptionalId(WorkflowWaitLeafV1Schema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowWaitLeafV1Schema;
  const finish = optionalIds ? workflowFieldsWithOptionalId(WorkflowFinishLeafV1Schema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowFinishLeafV1Schema;
  const code = dialect === 'draft' ? replaceWorkflowChildFields(WorkflowCodeLeafV1Schema, { ...draftNumericFields, code: z.string() })
    : optionalIds ? workflowFieldsWithOptionalId(WorkflowCodeLeafV1Schema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowCodeLeafV1Schema;
  const maxConcurrent = dialect === 'draft' ? WorkflowDraftNumberSchema : WorkflowMaxConcurrentSchema;
  const parallel = dialect === 'draft' ? replaceWorkflowChildFields(WorkflowParallelBlockFieldsSchema, { maxConcurrent: z.optional(maxConcurrent) })
    : optionalIds ? workflowFieldsWithOptionalId(WorkflowParallelBlockFieldsSchema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowParallelBlockFieldsSchema;
  // A lane's blank name is omitted, exactly as a block's (one canonical spelling).
  const branch = (optionalIds ? lazyZodSchema(() => z.partial(WorkflowParallelBranchFieldsSchema, { id: true })) : WorkflowParallelBranchFieldsSchema).check(z.overwrite(omitEmptyWorkflowBlockName));
  const loop = optionalIds ? workflowFieldsWithOptionalId(WorkflowLoopBlockFieldsSchema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowLoopBlockFieldsSchema;
  const conditional = optionalIds ? workflowFieldsWithOptionalId(WorkflowIfBlockFieldsSchema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowIfBlockFieldsSchema;
  const group = optionalIds ? workflowFieldsWithOptionalId(WorkflowGroupFieldsSchema).check(z.overwrite(omitEmptyWorkflowBlockName)) : WorkflowGroupFieldsSchema;
  const maxIterations = dialect === 'draft' ? WorkflowDraftMaxIterationsV1Schema : WorkflowMaxIterationsV1Schema;
  const condition = dialect === 'draft' ? WorkflowDraftConditionSchema : WorkflowConditionSchema;
  const onlyWhen = z.optional(condition);
  const failureAndCondition = <TBlock extends z.ZodMiniType>(block: TBlock) => ({
    ...workflowOnFailureFields(block), onlyWhen,
  });
  const shallowFailure = failureAndCondition(z.unknown());
  const shallowStep = replaceWorkflowChildFields(step, shallowFailure);
  const shallowAction = replaceWorkflowChildFields(action, shallowFailure);
  const canonicalShallow = z.discriminatedUnion('kind', [
    shallowStep,
    shallowAction,
    replaceWorkflowChildFields(workflow, shallowFailure),
    replaceWorkflowChildFields(wait, shallowFailure),
    finish,
    replaceWorkflowChildFields(code, shallowFailure),
    z.safeExtend(parallel, { onlyWhen, branches: z.array(z.extend(branch, { blocks: requiredBody(z.unknown()) })).check(z.minLength(1)) }),
    replaceWorkflowChildFields(loop, { onlyWhen, body: requiredBody(z.unknown()),
      repetition: createWorkflowRepetitionSchema(z.discriminatedUnion('kind', [shallowStep, shallowAction])
        .check(z.superRefine(refineWorkflowEvaluatorRunWhen)), maxIterations, condition, maxConcurrent) }),
    z.safeExtend(conditional, { when: condition, then: requiredBody(z.unknown()), otherwise: z._default(z.array(z.unknown()), []) }),
    z.safeExtend(group, { onlyWhen, body: requiredBody(z.unknown()), always: z.optional(z.array(z.unknown())) }),
  ]);
  const shallow = dialect === 'stored' ? createStoredReadSchema(canonicalShallow) : canonicalShallow;
  const schema = z.pipe(z.unknown(), z.transform((value, context): T => {
    let output: unknown;
    let failed = false;
    const ancestors = new WeakSet<object>();
    type Task = { value: unknown; path: (string | number)[]; assign: (value: unknown) => void } | { finish: object };
    const pending: Task[] = [
      { value, path: [], assign: (parsed) => { output = parsed; } },
    ];
    while (pending.length > 0) {
      const task = pending.pop()!;
      if ('finish' in task) { ancestors.delete(task.finish); continue; }
      if (task.value !== null && typeof task.value === 'object') {
        if (ancestors.has(task.value)) {
          context.issues.push({ code: 'custom', ...actionInputRefinementMessage('Workflow blocks cannot contain cycles', task.path), input: context.value });
          failed = true;
          continue;
        }
        ancestors.add(task.value);
        pending.push({ finish: task.value });
      }
      // Admission uses the shared name rule before schema normalization; stored reads stay tolerant.
      if (dialect !== 'stored' && isBlockRecord(task.value) && (task.value.kind === 'step' || task.value.kind === 'wait')) {
        const invalidName = findInvalidWorkflowResultFieldName(task.value.result);
        if (invalidName !== null) {
          context.issues.push({ code: 'custom', ...actionInputRefinementMessage('Invalid result field name', [...task.path, 'result', 'schema', 'properties', invalidName]), input: context.value });
          failed = true;
          continue;
        }
      }
      const parsed = allowShorthand && typeof task.value === 'string'
        ? z.string().check(z.minLength(1)).safeParse(task.value)
        : shallow.safeParse(task.value);
      if (!parsed.success) {
        failed = true;
        const blockId = isBlockRecord(task.value) && typeof task.value.id === 'string' ? task.value.id : undefined;
        for (const issue of parsed.error.issues) {
          context.issues.push({
            ...issue, path: [...task.path, ...issue.path],
            input: 'input' in issue ? issue.input ?? context.value : context.value,
            ...(blockId === undefined ? {} : { params: { ...('params' in issue ? issue.params : undefined), workflowBlockId: blockId } }),
          } as zMini.core.$ZodRawIssue);
        }
      } else {
        task.assign(parsed.data);
      }
      // Even a malformed parent reports its malformed descendants, preserving
      // normalization's exact repair paths. Failed output is never returned.
      const lists = workflowChildLists(parsed.success ? parsed.data : task.value, true);
      for (let listIndex = lists.length - 1; listIndex >= 0; listIndex -= 1) {
        const list = lists[listIndex]!;
        for (let index = list.blocks.length - 1; index >= 0; index -= 1) {
          pending.push({ value: list.blocks[index], path: [...task.path, ...list.path, index],
            assign: parsed.success ? (child) => { list.blocks[index] = child; } : () => {}, });
        }
      }
    }
    // Every returned leaf/field/list has passed its canonical shallow schema.
    return failed ? z.NEVER : output as T;
  }));

  // Action/SDK exporters still need the recursive declaration graph. It is
  // derived from the same field owners and used only for JSON Schema projection,
  // never as a second runtime parser (the same bridge as internalProtocolZodAdapter).
  const projection = z.lazy(() => {
    const handler = failureAndCondition(schema);
    const projectedStep = replaceWorkflowChildFields(step, handler);
    const projectedAction = replaceWorkflowChildFields(action, handler);
    const shapes = [projectedStep, projectedAction, replaceWorkflowChildFields(workflow, handler), replaceWorkflowChildFields(wait, handler),
      finish, replaceWorkflowChildFields(code, handler),
      z.safeExtend(parallel, {
        onlyWhen, branches: z.array(z.extend(branch, { blocks: requiredBody(schema) })).check(z.minLength(1)),
      }),
      replaceWorkflowChildFields(loop, { onlyWhen, body: requiredBody(schema),
        repetition: createWorkflowRepetitionSchema(z.discriminatedUnion('kind', [projectedStep, projectedAction])
          .check(z.superRefine(refineWorkflowEvaluatorRunWhen)), maxIterations, condition, maxConcurrent) }),
      z.safeExtend(conditional, { when: condition, then: requiredBody(schema), otherwise: z._default(z.array(schema), []) }),
      z.safeExtend(group, { onlyWhen, body: requiredBody(schema), always: z.optional(z.array(schema)) }),
    ] as const;
    return allowShorthand ? z.union([z.string().check(z.minLength(1)), ...shapes]) : z.discriminatedUnion('kind', shapes);
  });
  schema._zod.processJSONSchema = (context, _json, params) => {
    // Recursive blocks reuse the same rich execution/field declarations. Ref
    // extraction keeps AJV's recursive stack frames proportional to blocks,
    // rather than duplicating every leaf's complete selection validator.
    context.reused = 'ref';
    z.core.process(projection, context, params);
    context.seen.get(schema)!.ref = projection;
  };
  return schema;
}

// Union construction inspects leaf shapes; keep all block dialects cold until
// cyclic composer/attachment imports have finished initializing.
export const WorkflowBlockSchema = defineStoredReadProjection(lazyZodSchema(() => createWorkflowBlockSchema<WorkflowBlock>('canonical')),
  () => createWorkflowBlockSchema<WorkflowBlock>('stored'));
/** Local editor snapshots can contain unfinished Agent prompts and empty required bodies. */
export const WorkflowDraftBlockSchema = lazyZodSchema(() => createWorkflowBlockSchema<WorkflowBlock>('draft'));
export const WorkflowInsertBlockV1Schema = lazyZodSchema(() => createWorkflowBlockSchema<WorkflowInsertBlockV1>('insert'));

export const WorkflowDefinitionPurposeV1Schema = lazyZodSchema(() => z.enum(['test', 'suite']));
export const WorkflowTestPathPatternsV1Schema = lazyZodSchema(
  (): z.ZodMiniType<readonly string[], readonly string[]> => z.array(z.string().check(z.minLength(1))),
);
export const WorkflowPullRequestPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.optional(z.boolean()),
  comment: z.optional(z.enum(['always', 'on_failure', 'off'])),
  pictures: z.optional(z.enum(['all', 'failed', 'none'])),
}));
/** What a finished test or suite posts on the pull request that started its Run. It posts until its author switches that off. */
export function readWorkflowPullRequestPolicyV1(policy: z.infer<typeof WorkflowPullRequestPolicyV1Schema> | undefined) {
  const status = policy?.status !== false;
  const comment = policy?.comment ?? 'on_failure';
  const pictures = policy?.pictures ?? 'none';
  return { status, comment, pictures, posts: status || comment !== 'off' } as const;
}
/** The report expectation from which this test was first saved. */
export const WorkflowSavedFromV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  expectationId: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
}));
export type WorkflowSavedFromV1 = z.infer<typeof WorkflowSavedFromV1Schema>;

const WorkflowTestFieldsSchema = lazyZodSchema(() => z.object({
  savedFrom: z.optional(WorkflowSavedFromV1Schema),
  pathPatterns: z.optional(WorkflowTestPathPatternsV1Schema),
  purpose: z.optional(WorkflowDefinitionPurposeV1Schema),
  pullRequests: z.optional(WorkflowPullRequestPolicyV1Schema),
  automaticLocatorRepair: z.optional(z.boolean()),
}));

export const WorkflowDefinitionBaseSchema = lazyZodSchema(() => z.strictObject({
  version: z.literal(1),
  ...WorkflowTestFieldsSchema.shape,
  starterOrigin: z.optional(WorkflowStarterOriginV1Schema),
  inputs: z._default(z.array(WorkflowInputDefinitionSchema), []),
  defaults: z._default(WorkflowDefaultsV1Schema, {}),
  roles: z.optional(z.array(WorkflowRoleV1Schema)),
  blocks: z.array(WorkflowBlockSchema).check(z.minLength(1)),
  onRunFailure: z.optional(z.array(WorkflowBlockSchema)),
  alwaysAtEnd: z.optional(z.array(WorkflowBlockSchema)),
  finalOutput: zMini.optional(WorkflowAuthoredResultReferenceSchema),
  /** Typed value reference compared and claimed atomically per Workflow revision to deduplicate unchanged observations. */
  observationFingerprint: zMini.optional(WorkflowValueReferenceSchema),
  homeViewCheck: z.optional(HomeViewCheckBindingV1Schema),
}));

export type WorkflowDefinitionV1 = Readonly<{
  version: 1;
  starterOrigin?: WorkflowStarterOriginV1;
  inputs: readonly WorkflowInputDefinition[];
  defaults: WorkflowDefaultsV1;
  roles?: readonly WorkflowRoleV1[];
  blocks: readonly WorkflowBlock[];
  onRunFailure?: readonly WorkflowBlock[];
  alwaysAtEnd?: readonly WorkflowBlock[];
  finalOutput?: z.infer<typeof WorkflowAuthoredResultReferenceSchema>;
  observationFingerprint?: WorkflowValueReference;
  homeViewCheck?: HomeViewCheckBindingV1;
} & z.infer<typeof WorkflowTestFieldsSchema>>;

/** Run programs and in-App duplicates do not carry the source test's Review link. */
export function omitWorkflowSavedFromV1(definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
  if (definition.savedFrom === undefined) return definition;
  const { savedFrom: _savedFrom, ...content } = definition;
  return content;
}

/** An update preserves the origin recorded at creation, including its absence. */
export function retainWorkflowSavedFromV1(savedFrom: WorkflowSavedFromV1 | undefined,
  definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
  if (savedFrom === undefined) return omitWorkflowSavedFromV1(definition);
  if (definition.savedFrom?.reviewId === savedFrom.reviewId
    && definition.savedFrom.expectationId === savedFrom.expectationId) return definition;
  return { ...definition, savedFrom };
}

/** Root and group handlers extend the owner's existing invocation slots. */
export function workflowDefinitionInvocationBlocksV1(definition: Readonly<{
  blocks: readonly WorkflowBlock[];
  onRunFailure?: readonly WorkflowBlock[];
  alwaysAtEnd?: readonly WorkflowBlock[];
}>): readonly WorkflowBlock[] {
  return definition.onRunFailure?.length || definition.alwaysAtEnd?.length
    ? [...definition.blocks, ...definition.onRunFailure ?? [], ...definition.alwaysAtEnd ?? []]
    : definition.blocks;
}

export function workflowGroupInvocationBlocksV1(group: Extract<WorkflowBlock, { kind: 'group' }>): readonly WorkflowBlock[] {
  return group.always?.length ? [...group.body, ...group.always] : group.body;
}

export function workflowRootHandlerStartV1(
  definition: Pick<WorkflowDefinitionV1, 'blocks' | 'onRunFailure'>,
  handler: 'onRunFailure' | 'alwaysAtEnd',
): number {
  return definition.blocks.length + (handler === 'alwaysAtEnd' ? definition.onRunFailure?.length ?? 0 : 0);
}

/** An end handler can start before earlier invocation slots have run. */
export function workflowProducerMayNotHaveRunV1(position: number | undefined, handlerStart: number | undefined): boolean {
  return position !== undefined && handlerStart !== undefined && position < handlerStart;
}

/**
 * Structural parse only. Semantic validation (ids, references, scopes, provable
 * bounds and effective Agent resolution) is the walker in
 * `validateWorkflowDefinition`, which reparses its normalized output through
 * this schema.
 */
// Author inputs carry the same canonical definition as parsed output. Keeping
// this at the schema owner also preserves nested Action DTO correspondence.
export const WorkflowDefinitionSchema = WorkflowDefinitionBaseSchema as unknown as z.ZodMiniType<WorkflowDefinitionV1, WorkflowDefinitionV1>;
/** Epoch-qualified public name; aliases the single executable owner above. */
export const WorkflowDefinitionV1Schema = WorkflowDefinitionSchema;

/**
 * Exact authored block input: canonical structured blocks plus the one
 * prompt-only shorthand normalization accepts at any block-list position.
 * Normalization expands every shorthand before canonical validation and
 * persistence, while the shared generic keeps structured ingress blocks
 * identical to executable blocks.
 */
export type WorkflowIngressBlock =
  | string
  | WorkflowLeafV1
  | (Omit<Extract<WorkflowBlock, { kind: 'parallel' }>, 'branches'> & Readonly<{
    branches: readonly (Omit<WorkflowParallelBranch, 'blocks'> & Readonly<{
      blocks: readonly WorkflowIngressBlock[];
    }>)[];
  }>)
  | (Omit<Extract<WorkflowBlock, { kind: 'loop' }>, 'body'> & Readonly<{
    body: readonly WorkflowIngressBlock[];
  }>)
  | (Omit<Extract<WorkflowBlock, { kind: 'if' }>, 'then' | 'otherwise'> & Readonly<{
    then: readonly WorkflowIngressBlock[];
    otherwise: readonly WorkflowIngressBlock[];
  }>)
  | (Omit<Extract<WorkflowBlock, { kind: 'group' }>, 'body' | 'always'> & Readonly<{
    body: readonly WorkflowIngressBlock[];
    always?: readonly WorkflowIngressBlock[];
  }>);

export const WorkflowIngressBlockSchema = lazyZodSchema(() => createWorkflowBlockSchema<WorkflowIngressBlock>('ingress'));

export const WorkflowIngressSchema = lazyZodSchema(() => z.strictObject({
  version: z.optional(z.literal(1)),
  ...WorkflowTestFieldsSchema.shape,
  starterOrigin: z.optional(WorkflowStarterOriginV1Schema),
  inputs: z.optional(z.array(WorkflowInputDefinitionSchema)),
  // The normalization owner treats null defaults as omitted authoring input.
  defaults: z.optional(z.nullable(WorkflowDefaultsV1Schema)),
  roles: z.optional(z.array(WorkflowRoleV1Schema)),
  blocks: z.array(WorkflowIngressBlockSchema).check(z.minLength(1)),
  onRunFailure: z.optional(z.array(WorkflowIngressBlockSchema)),
  alwaysAtEnd: z.optional(z.array(WorkflowIngressBlockSchema)),
  finalOutput: zMini.optional(WorkflowAuthoredResultReferenceSchema),
  observationFingerprint: zMini.optional(WorkflowValueReferenceSchema),
  homeViewCheck: z.optional(HomeViewCheckBindingV1Schema),
}));
export type WorkflowIngressV1 = z.infer<typeof WorkflowIngressSchema>;
/** Epoch-neutral alias consumed by the workflow Action request schemas. */
export type WorkflowIngress = WorkflowIngressV1;

/**
 * Host-only ingress context. A trusted Action adapter supplies the calling
 * Session's canonical current Agent and machine; the normalizer consults them
 * only when neither the step nor the workflow default supplies a value, and
 * never persists them as caller-authored JSON. This is not wire content and
 * cannot be caller-forged.
 */
export const WorkflowIngressContextV1Schema = lazyZodSchema(() => z.strictObject({
  agentTarget: zMini.optional(SessionAuthoringSelectionFieldsV1.agentTarget),
  machineId: z.optional(z.string().check(z.minLength(1))),
  directory: z.optional(z.string().check(z.minLength(1))),
}));
export type WorkflowIngressContextV1 = z.infer<typeof WorkflowIngressContextV1Schema>;

export {
  WORKFLOW_VALIDATION_ISSUE_CODES,
  WorkflowValidationIssueV1Schema,
  type WorkflowValidationIssue,
  type WorkflowValidationIssueCode,
} from './workflowValidationIssueV1.js';

export type WorkflowTargetValidationState = 'not_requested' | 'checked' | 'unavailable';

export type WorkflowValidationResult = Readonly<{
  valid: boolean;
  normalizedDefinition?: WorkflowDefinitionV1;
  issues: readonly WorkflowValidationIssue[];
  targetValidation: WorkflowTargetValidationState;
}>;

export type { JsonValue };
