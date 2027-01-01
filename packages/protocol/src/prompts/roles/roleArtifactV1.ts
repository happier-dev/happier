import { ROLE_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/sessionInitialTriggerV1.js';
import { RoleInstructionsV1Schema } from './roleInstructionsV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { ExecutionRunIntentSchema, type ExecutionRunIntent } from '../../execution/runs/runPrimitives.js';
import { ProviderAgentTargetKeySchema, ProviderConnectionIdSchema, ProviderModelIdSchema } from '../../providers/ids.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import type { ProviderBoundModelRef } from '../../providers/selection/v1.js';
import type { WorkflowStepExecutionSelection } from '../../workflows/workflowV1.js';
import { projectSessionModelSelectionV2ToV1, readSessionModelSelectionProviderConnectionId } from '../../providers/selection/projection.js';
import type { SessionModelRefV2, SessionModelSelection } from '../../providers/selection/schemas.js';
import type { AcpConfigOptionOverridesV1 } from '../../sessions/metadata/metadataOverridesV1.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortSelection } from '../../providers/catalog/reasoningEffort.js';
import { RoleWorkspaceWritesV1Schema } from './roleWorkspaceWritesV1.js';

/** Role V1 is an executable declaration: every object boundary is closed. */
export const RoleEngineV1Schema = lazyZodSchema(() => z.strictObject({
  agentTargetKey: ProviderAgentTargetKeySchema,
  modelId: z.optional(ProviderModelIdSchema),
  /** The Provider connection serving `modelId`; absent for the Agent's native models (and every 0.2 role). */
  providerConnectionId: z.optional(ProviderConnectionIdSchema),
  effort: z.optional(z.string().check(z.minLength(1))),
}));
export type RoleEngineV1 = z.infer<typeof RoleEngineV1Schema>;

/** A model ref's fields on a role engine: the model and, when a Provider connection serves it, that connection. */
export function roleEngineModelFieldsV1(ref: ProviderBoundModelRef | SessionModelRefV2 | null | undefined): Pick<RoleEngineV1, 'modelId' | 'providerConnectionId'> {
  return { ...(ref?.modelId ? { modelId: ref.modelId } : {}), ...(ref && 'providerConnectionId' in ref && ref.providerConnectionId ? { providerConnectionId: ref.providerConnectionId } : {}) };
}

/**
 * The one model ref a role engine runs: its own Provider connection, else the
 * connection the same Agent already runs on (the parent's or baseline's), else
 * the Agent's native model. No model of its own is no ref.
 */
export function readRoleEngineModelRefV1(
  engine: Pick<RoleEngineV1, 'agentTargetKey' | 'modelId' | 'providerConnectionId'>,
  inherited?: ProviderBoundModelRef | null,
): ProviderBoundModelRef | undefined {
  if (!engine.modelId) return undefined;
  const providerConnectionId = engine.providerConnectionId
    ?? (inherited?.agentTargetKey === engine.agentTargetKey ? inherited.providerConnectionId : null);
  return providerConnectionId
    ? { agentTargetKey: engine.agentTargetKey, providerConnectionId, modelId: engine.modelId }
    : { agentTargetKey: engine.agentTargetKey, providerConnectionId: null, modelId: engine.modelId };
}

/** Preserve a matching Session source; another model on the same Agent stays on the Provider that source names. */
export function readRoleEngineSessionModelSelectionV1(
  engine: Pick<RoleEngineV1, 'agentTargetKey' | 'modelId' | 'providerConnectionId'>,
  inherited?: ProviderBoundModelRef | SessionModelSelection | null,
): SessionModelSelection | undefined {
  const selection: SessionModelSelection | undefined = inherited
    ? 'ref' in inherited ? inherited : { v: 1, updatedAt: 0, ref: inherited } : undefined;
  if (engine.modelId && selection && selection.ref.agentTargetKey === engine.agentTargetKey
    && selection.ref.modelId === engine.modelId && (engine.providerConnectionId === undefined
      || engine.providerConnectionId === readSessionModelSelectionProviderConnectionId(selection))) return selection;
  if (engine.modelId && engine.providerConnectionId === undefined && selection?.v === 2
    && selection.ref.source === 'connected_account' && selection.ref.agentTargetKey === engine.agentTargetKey) {
    return { ...selection, ref: { ...selection.ref, modelId: engine.modelId } };
  }
  const legacy = selection?.v === 2 ? projectSessionModelSelectionV2ToV1(selection) : selection;
  const ref = readRoleEngineModelRefV1(engine, legacy?.ref);
  return ref ? { v: 1, updatedAt: 0, ref } : undefined;
}

/** The engine fields of a Session-authoring selection: what the shared engine picker reads and writes. */
export type RoleEngineSessionSelectionV1 = Readonly<Pick<WorkflowStepExecutionSelection,
  'modelSelection' | 'sessionConfigOptionOverrides' | 'teamCredentialBindings'> & {
  agentTarget?: AgentExecutionTargetV1;
}>;

/** A role's `effort` as the Agent's `reasoning_effort` option override, and back. */
export function roleEffortToSessionConfigOptionOverridesV1(effort: string | undefined): AcpConfigOptionOverridesV1 | null {
  return effort ? { v: 1, updatedAt: 0, overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: effort, updatedAt: 0 } } } : null;
}
export function readRoleEffortFromSessionConfigOptionOverridesV1(overrides: AcpConfigOptionOverridesV1 | null | undefined): string | undefined {
  return readProviderReasoningEffortSelection(overrides?.overrides);
}

/**
 * A stored role engine as the shared picker's selection. A role's `effort` is
 * the Agent's `reasoning_effort` option (the id admission stamps back); a
 * retained `backend:` key reads as its canonical Agent target.
 */
export function roleEngineToSessionSelectionV1(engine: RoleEngineV1 | undefined): RoleEngineSessionSelectionV1 {
  if (!engine) return {};
  let agentTargetKey: string;
  try {
    agentTargetKey = buildBackendTargetKeyV2(readBackendTargetRefV2(engine.agentTargetKey));
  } catch {
    return {};
  }
  const target = parseBackendTargetKeyV2(agentTargetKey);
  if (target.kind !== 'agent') return {};
  const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: target.identity,
    ...(target.definitionId === undefined ? {} : { definitionId: target.definitionId }) };
  return {
    agentTarget,
    modelSelection: engine.modelId ? { v: 1, updatedAt: 0, ref: readRoleEngineModelRefV1({ ...engine, agentTargetKey, modelId: engine.modelId })! } : null,
    sessionConfigOptionOverrides: roleEffortToSessionConfigOptionOverridesV1(engine.effort),
  };
}

/** The canonical role engine a picker selection writes; no Agent is no engine of its own. */
export function sessionSelectionToRoleEngineV1(selection: RoleEngineSessionSelectionV1): RoleEngineV1 | undefined {
  if (!selection.agentTarget) return undefined;
  const effort = readRoleEffortFromSessionConfigOptionOverridesV1(selection.sessionConfigOptionOverrides);
  return {
    agentTargetKey: buildBackendTargetKeyV2(selection.agentTarget),
    ...roleEngineModelFieldsV1(selection.modelSelection?.ref),
    ...(effort ? { effort } : {}),
  };
}

export const RoleRunsAsV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session') }),
  z.strictObject({ kind: z.literal('background_run'), intent: ExecutionRunIntentSchema }),
]));
export type RoleRunsAsV1 = z.infer<typeof RoleRunsAsV1Schema>;

export function readRoleStartKindRefusalV1(
  role: Readonly<{ roleId: string; runsAs: RoleRunsAsV1 }>,
  kind: RoleRunsAsV1['kind'],
  requiredIntent?: ExecutionRunIntent,
) {
  if (role.runsAs.kind === kind
    && (role.runsAs.kind !== 'background_run' || requiredIntent === undefined || role.runsAs.intent === requiredIntent)) return undefined;
  return { code: 'role_runs_as_mismatch' as const, roleId: role.roleId };
}

/** All role editors use the task profile when a session role becomes a background run. */
export const DEFAULT_ROLE_BACKGROUND_INTENT_V1 = 'task' as const;

export function resolveRoleRunsAsKindV1(kind: RoleRunsAsV1['kind'], current?: RoleRunsAsV1): RoleRunsAsV1 {
  return kind === 'session' ? { kind: 'session' } : {
    kind: 'background_run',
    intent: current?.kind === 'background_run' ? current.intent : DEFAULT_ROLE_BACKGROUND_INTENT_V1,
  };
}

export const RoleArtifactV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.minLength(1)),
  instructions: RoleInstructionsV1Schema,
  automations: z.optional(z.array(SessionInitialTriggerV1Schema)),
  engine: z.optional(RoleEngineV1Schema),
  runsAs: RoleRunsAsV1Schema,
  workspaceWrites: RoleWorkspaceWritesV1Schema,
  secondOpinion: z.enum(['off', 'encouraged']),
  canDelegateToOtherRoles: z.optional(z.boolean()),
  enabled: z.boolean(),
}));
export type RoleArtifactV1 = z.infer<typeof RoleArtifactV1Schema>;

/** Published Role documents and retained Role Artifacts use the same stored codec. */
export function readStoredRoleBodyV1(body: unknown): RoleArtifactV1 | null {
  if (typeof body !== 'string') return null;
  let content: unknown;
  try { content = JSON.parse(body); } catch { return null; }
  const role = createStoredReadSchema(RoleArtifactV1Schema).safeParse(content);
  return role.success ? role.data : null;
}

/** Ordinary Role writers and restores share one body-derived header projection. */
export function buildRoleArtifactHeaderV1(role: RoleArtifactV1): Readonly<Record<string, unknown>> {
  return { kind: ROLE_ARTIFACT_KIND_V1, name: role.name };
}
