import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1 } from '../actionIds.js';
import { ScmDiffSummaryModelSelectorSchema } from '../../scm/diffSummary.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readRegistryAgentCliLocatorV1 } from './registries.js';
import { AgentsAcpBackendsInstallFromRegistryInputV1Schema, AgentsAcpBackendsInstallFromRegistryOutputV1Schema } from '../../acp/catalog/registry/registryInstallActionV1.js';
import { AgentsAcpBackendsDeleteInputV1Schema, AgentsAcpBackendsDeleteOutputV1Schema, AgentsAcpBackendsGetInputV1Schema, AgentsAcpBackendsGetOutputV1Schema, AgentsAcpBackendsUpsertInputV1Schema, AgentsAcpBackendsUpsertOutputV1Schema } from '../../acp/catalog/catalogMutationsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { AGENT_SIGN_IN_STATUS_RPC_METHOD, MachinesAgentsSignInStartInputSchema, MachinesAgentsSignInStartOutputSchema, MachinesAgentsSignInStatusInputSchema, AgentSignInStatusResponseSchema, MachinesAgentsSignInCancelInputSchema, MachinesAgentsSignInRestartInputSchema, MachinesAgentsSignInCancelOutputSchema } from '../../daemon/agentSignIn.js';
import { MachinesAgentsListInputSchema, MachinesAgentsListOutputSchema } from '../../capabilities/machineAgentInventory.js';
import { AgentAcquireJobIntentSchema, MachinesAgentsInstallInputSchema, DaemonAgentInstallStartRequestSchema, DaemonAgentInstallStartResponseSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallReadResponseSchema, DaemonAgentInstallCancelRequestSchema, DaemonAgentInstallCancelResponseSchema } from '../../daemon/agentInstallJobs.js';
import { DaemonAgentInstallListResponseSchema } from '../../daemon/agentInstallJobs.js';
import { AcpBackendApprovalInputSchema, projectAcpBackendApprovalInput } from './acpBackendApproval.js';
import { AgentsBackendsListOutputSchema } from '../agentBackendInventory.js';
import { BackendTargetKeySchema } from '../../backends/targets/backendTargetRef.js';
import { BackendTargetKeyV2Schema } from '../../backends/targets/backendTargetRefV2.js';
import { AgentExecutionTargetV1Schema } from '../../agents/executionTargetV1.js';
import { ConnectedServiceBindingsV2IngressSchema } from '../../connect/connectedServiceBindings.js';
import { AgentModelsProbeObservationSchema, AgentSessionModesProbeObservationSchema, AgentConfigOptionsProbeObservationSchema } from '../../capabilities/agentProbeObservation.js';
import { AgentModelSearchRankSchema } from '../../models/descriptor.js';
import { ProbedCatalogOptionValueSchema } from '../../capabilities/probedCatalogOption.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { ScmDiffSummaryModelCatalogObservationV1Schema } from '../settings/scmDiffSummarySettings.js';
import { LlmTaskRunnerChoiceV1Schema } from '../../llm/tasks/llmTaskRunnerConfigV1.js';
import { LLM_TASK_IDS_V1, LlmTaskIdV1Schema, LlmTaskRunnerResolutionWireV1Schema } from '../../llm/tasks/llmTaskRunnerSelection.js';
import { SessionMcpSelectionV1Schema } from '../../mcp/servers/sessionSelectionV1.js';
import { RuntimeDescriptorV1Schema } from '../../sessions/metadata/runtimeDescriptorV1.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { validateAgentIdAndBackendTargetKeySelection } from './session/messages.js';
import type { PreNormalizedActionSpec } from './definition.js';

const refuseUnsupportedInstallPreview = z.refine<Readonly<{
  dryRun?: boolean;
  command?: string;
  fromRegistry?: unknown;
  registryItem?: string;
}>>(input => input.dryRun !== true || (input.command !== undefined && input.fromRegistry === undefined && input.registryItem === undefined), {
  path: ['dryRun'],
  error: '--dry-run is available for command Agents. Choose --install first-use to add a registry Agent without downloading it.',
});

export const MachineAgentInstallCliInputSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(z.string().check(z.minLength(1))), agentId: z.string().check(z.minLength(1)), definitionId: z.optional(z.string().check(z.minLength(1))),
  intent: z.optional(AgentAcquireJobIntentSchema), consent: z.optional(DaemonAgentInstallStartRequestSchema.shape.consent),
  force: z.optional(z.boolean()), yes: z.optional(z.boolean()), allowVendorRecipe: z.optional(z.boolean()), dryRun: z.optional(z.boolean()),
  version: z.optional(z.string().check(z.minLength(1))),
}).check(refuseUnsupportedInstallPreview));

/**
 * `machineId` scopes the answer to the installed/external Agents one machine's
 * daemon projection admits. The executor forwards it to the host inventory
 * owner, so it is part of this canonical contract rather than passthrough
 * residue: an input the schema does not name is a contract the schema lies
 * about.
 */
export const AgentsBackendsListInputSchema = lazyZodSchema(() => z.looseObject({
  includeDisabled: z.optional(z.boolean()),
  limit: z.optional(z.number().check(z.int(), z.minimum(1))),
  machineId: z.optional(z.string().check(z.minLength(1))),
  /** List only Agents declaring the fresh Session open operation. */
  sessionCreateOnly: z.optional(z.boolean()),
  /** Qualify native Cloud readiness for the selected executable on this Machine. */
  cloudTargetKey: z.optional(BackendTargetKeyV2Schema),
}).check(z.superRefine((input, ctx) => {
  if (input.cloudTargetKey && !input.machineId) {
    ctx.addIssue({ code: 'custom', path: ['machineId'], message: 'Cloud readiness requires a controller Machine' });
  }
})));

export const AgentInventoryProbeInputSchema = lazyZodSchema(() => z.strictObject({
  cwd: z.optional(z.string().check(z.trim(), z.minLength(1))),
  modelId: z.optional(NonBlankOpaqueIdentifierSchema),
  timeoutMs: z.optional(z.number().check(z.positive())),
  transportTimeoutMs: z.optional(z.number().check(z.positive())),
  bypassCache: z.optional(z.boolean()),
  includeConfiguredDefaultModel: z.optional(z.boolean()),
  profileId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  runtimeDescriptorV1: z.optional(RuntimeDescriptorV1Schema),
  connectedServices: z.optional(ConnectedServiceBindingsV2IngressSchema),
  configOptionOverrides: z.optional(z.record(NonBlankOpaqueIdentifierSchema, ProbedCatalogOptionValueSchema)),
}));
export type AgentInventoryProbeInput = z.output<typeof AgentInventoryProbeInputSchema>;

/** Limit the displayed models while retaining the complete native observation. */
export function projectAgentModelInventoryLimit<T>(result: T, limit?: number | null): T {
  if (limit == null || !Number.isSafeInteger(limit) || limit < 1
    || !result || typeof result !== 'object' || !('items' in result)
    || !Array.isArray(result.items) || result.items.length <= limit) return result;
  return { ...result, items: result.items.slice(0, limit), hasMore: true, totalCount: result.items.length };
}

const AgentsModelsListOutputSchema = lazyZodSchema(() => {
  const model = {
    label: z.string(),
    description: z.optional(z.string()),
    searchRank: z.optional(AgentModelSearchRankSchema),
  };
  const items = z.array(z.union([
    z.looseObject({ id: z.string(), ...model }),
    z.looseObject({ modelId: z.string(), ...model }),
  ]));
  return z.union([
    z.looseObject({
      items,
      hasMore: z.optional(z.boolean()),
      totalCount: z.optional(z.number().check(z.int(), z.nonnegative())),
      agentId: z.optional(z.string()),
      machineId: z.optional(z.string()),
      source: z.optional(z.string()),
      supportsFreeform: z.optional(z.boolean()),
      probeObservation: z.optional(AgentModelsProbeObservationSchema),
      llmTaskRunner: z.optional(z.never()),
      scmDiffSummaryCatalog: z.optional(z.never()),
    }),
    z.looseObject({ items, llmTaskRunner: LlmTaskRunnerResolutionWireV1Schema, scmDiffSummaryCatalog: z.optional(z.never()) }),
    z.looseObject({ items, scmDiffSummaryCatalog: ScmDiffSummaryModelCatalogObservationV1Schema, llmTaskRunner: z.optional(z.never()) }),
  ]).check(z.superRefine((value, ctx) => {
    if (!StrictJsonValueSchema.safeParse(value).success) ctx.addIssue({ code: 'custom', message: 'Expected JSON model inventory' });
  }));
});

export function inventoryOutputWithProbeObservation(observationSchema: z.ZodMiniType) {
  return lazyZodSchema(() => StrictJsonValueSchema.check(z.superRefine((value, ctx) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'probeObservation')) return;
    const rawObservation: unknown = Reflect.get(value, 'probeObservation');
    const observation = observationSchema.safeParse(rawObservation);
    if (!observation.success) for (const issue of observation.error.issues) {
      ctx.addIssue({ ...issue, path: ['probeObservation', ...issue.path] });
    }
  })));
}

// Refinement requirements are not inferred by JSON Schema conversion. Keep
// their discovery guidance on the schema consumed by every Action surface.
const AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE =
  'Supply agentId or backendTargetKey from agents.backends.list for the selected Agent. machineId alone does not select an Agent.';

export const HomeCloudModelsListSelectionSchema = lazyZodSchema(() => z.strictObject({
  agentTarget: AgentExecutionTargetV1Schema,
  connectedServices: ConnectedServiceBindingsV2IngressSchema,
}));
export type HomeCloudModelsListSelection = z.output<typeof HomeCloudModelsListSelectionSchema>;

export const AgentsModelsListInputSchema = lazyZodSchema(() => z.strictObject({
  homeCloud: z.optional(HomeCloudModelsListSelectionSchema),
  purpose: z.optional(z.enum(['scm_diff_summary', 'llm_task_runner'])),
  /** `llm_task_runner`: the background task whose runner to resolve on the machine. */
  task: z.optional(LlmTaskIdV1Schema),
  /** `llm_task_runner`: the person's stored choice; omitted means Auto. */
  choice: z.optional(LlmTaskRunnerChoiceV1Schema),
  /** `llm_task_runner`: the Session's own Agent, preferred for tasks that read Session text. */
  sessionAgentTargetKey: z.optional(BackendTargetKeyV2Schema),
  discoveryTargetKey: z.optional(BackendTargetKeyV2Schema),
  modelSelector: z.optional(ScmDiffSummaryModelSelectorSchema),
  agentId: z.optional(z.string().check(z.minLength(1))),
  backendTargetKey: z.optional(z.union([BackendTargetKeySchema, BackendTargetKeyV2Schema])),
  machineId: z.optional(z.string().check(z.minLength(1))),
  // Home routing is bound by the authenticated host, never authored inventory input.
  serverId: z.optional(z.never()),
  limit: z.optional(z.number().check(z.int(), z.minimum(1))),
  probe: z.optional(AgentInventoryProbeInputSchema),
}).check(z.superRefine((value, ctx) => {
  if (value.homeCloud) {
    if (Object.entries(value).some(([key, field]) => key !== 'homeCloud' && key !== 'limit' && field !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'A Home catalog takes only a Home selection and a limit', path: ['homeCloud'] });
    }
    return;
  }
  if (value.purpose === 'llm_task_runner') {
    if (!value.machineId || !value.task || value.agentId || value.backendTargetKey || value.probe || value.limit !== undefined
      || value.discoveryTargetKey || value.modelSelector) {
      ctx.addIssue({ code: 'custom', message: 'Task runner resolution requires only a task and an exact machine target', path: ['task'] });
    }
    return;
  }
  if (value.task || value.choice || value.sessionAgentTargetKey) ctx.addIssue({ code: 'custom', message: 'Task runner purpose is required', path: ['purpose'] });
  if (value.purpose === 'scm_diff_summary') {
    if (!value.machineId || value.agentId || value.backendTargetKey || value.probe || value.limit !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Summary catalog requires only an exact machine target', path: ['machineId'] });
    }
    return;
  }
  if (value.discoveryTargetKey || value.modelSelector) ctx.addIssue({ code: 'custom', message: 'Summary catalog purpose is required', path: ['purpose'] });
  if (!value.agentId && !value.backendTargetKey) {
    ctx.addIssue({
      code: "custom",
      message: 'agentId or backendTargetKey is required',
      path: ['agentId'],
    });
  }
  validateAgentIdAndBackendTargetKeySelection(value, ctx);
}), z.meta({ description: `For an Agent model catalog, omit purpose. ${AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE} The scm_diff_summary and llm_task_runner purposes instead require machineId and their purpose-specific fields, without an Agent selector.` })));

export const AgentSpawnOptionsListInputBaseSchema = lazyZodSchema(() => z.object({
  agentId: z.optional(z.string().check(z.minLength(1))),
  backendTargetKey: z.optional(z.union([BackendTargetKeySchema, BackendTargetKeyV2Schema])),
  machineId: z.optional(z.string().check(z.minLength(1))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(200))),
}));

export const AgentSpawnOptionsListInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AgentSpawnOptionsListInputBaseSchema, {
  serverId: z.optional(z.never()),
  probe: z.optional(AgentInventoryProbeInputSchema),
})).check(z.superRefine((value, ctx) => {
  if (!value.agentId && !value.backendTargetKey) {
    ctx.addIssue({
      code: "custom",
      message: 'agentId or backendTargetKey is required',
      path: ['agentId'],
    });
  }
  validateAgentIdAndBackendTargetKeySelection(value, ctx);
}), z.meta({ description: AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE })));

/**
 * `sessions.spawn.profiles.list` is the one spawn-option source whose agent
 * scope is a FILTER, not a requirement.
 *
 * Models, config options and session modes cannot be enumerated without knowing
 * whose they are, so the shared schema demands an agent. A Launch Profile is the
 * other way round: `LaunchProfileListItemV1.supportedAgentIds` rides every row,
 * so an unscoped list loses no information, and a caller that selects a profile
 * FIRST — a Triage action does exactly that, and the profile then supplies the
 * agent — has no agent to scope by. Requiring one made that read fail input
 * validation, which the caller could only observe as "the catalog did not
 * answer": the selector stayed empty and every profile-configured press refused
 * forever.
 *
 * A contradictory pair is still refused, because half an agent scope is not a
 * weaker filter.
 */
export const SpawnProfilesListInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(AgentSpawnOptionsListInputBaseSchema).check(z.superRefine((value, ctx) => {
    validateAgentIdAndBackendTargetKeySelection(value, ctx);
  })));

export const AgentsConfigOptionsListInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AgentSpawnOptionsListInputBaseSchema, {
  modelId: z.optional(z.string().check(z.minLength(1))),
  serverId: z.optional(z.never()),
  probe: z.optional(AgentInventoryProbeInputSchema),
})).check(z.superRefine((value, ctx) => {
  if (!value.agentId && !value.backendTargetKey) {
    ctx.addIssue({
      code: "custom",
      message: 'agentId or backendTargetKey is required',
      path: ['agentId'],
    });
  }
  validateAgentIdAndBackendTargetKeySelection(value, ctx);
}), z.meta({ description: AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE })));

export const SpawnConnectedServicesListInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(AgentSpawnOptionsListInputBaseSchema, {
  includeUnavailable: z.optional(z.boolean()),
  includeDefaults: z.optional(z.boolean()),
  serverId: z.optional(z.never()),
})).check(z.superRefine((value, ctx) => {
  if (!value.agentId && !value.backendTargetKey) {
    ctx.addIssue({
      code: "custom",
      message: 'agentId or backendTargetKey is required',
      path: ['agentId'],
    });
  }
  validateAgentIdAndBackendTargetKeySelection(value, ctx);
}), z.meta({ description: AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE })));

export const SpawnMcpServersPreviewInputSchema = lazyZodSchema(() => z.looseObject({
  agentId: z.optional(z.string().check(z.minLength(1))),
  backendTargetKey: z.optional(z.union([BackendTargetKeySchema, BackendTargetKeyV2Schema])),
  machineId: z.optional(z.string().check(z.minLength(1))),
  directory: z.optional(z.string().check(z.minLength(1))),
  path: z.optional(z.string().check(z.minLength(1))),
  selection: z.optional(SessionMcpSelectionV1Schema),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(200))),
}).check(z.superRefine((value, ctx) => {
  if (!value.agentId && !value.backendTargetKey) {
    ctx.addIssue({
      code: "custom",
      message: 'agentId or backendTargetKey is required',
      path: ['agentId'],
    });
  }
  validateAgentIdAndBackendTargetKeySelection(value, ctx);
}), z.meta({ description: AGENT_SPAWN_OPTIONS_TARGET_GUIDANCE })));

const configuredSignInContentDemand: NonNullable<PreNormalizedActionSpec['requesterAccountContentDemandForInput']> =
  input => typeof readRecord(input).definitionId === 'string';

function createAgentCatalogActionSpecs() {
  return Object.freeze([
  {
    id: 'machines.agents.signIn.start', executionPlacement: 'machine', approval: {result: 'none'}, approvalPolicy: { uiConfirmation: 'direct' },
    originalExecution: { machineAdmission: 'requester_manage' },
    approvalPresentation: { retainInputOnSettlement: true },
    title: 'Sign in to an agent',
    description: 'Connect an accepted account, or open the agent native login on the selected machine.',
    sideEffectClass: 'write', changesAccount: true, safety: 'danger', placements: [],
    bindings: { mcpToolName: 'machines_agents_sign_in_start', voiceClientToolName: 'machines_agents_sign_in_start' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: MachinesAgentsSignInStartInputSchema,
    requesterAccountContentDemandForInput: configuredSignInContentDemand,
    outputSchema: MachinesAgentsSignInStartOutputSchema,
    inputHints: { description: 'Connect a supported Account or open the Agent’s own sign-in on the selected Machine.', title: 'Sign in to an agent', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'agentId', title: 'Agent id', widget: 'text' },
      { path: 'definitionId', title: 'Custom ACP definition id', widget: 'text' },
      { path: 'method', title: 'Method (connected or native)', widget: 'text' },
      { path: 'serviceId', title: 'Connected service id', widget: 'text' },
      { path: 'launchId', title: 'Native launch (primary or device_code)', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.signIn.status', executionPlacement: 'machine', approval: {result: 'none'},
    originalExecution: { requesterCredentials: 'none' },
    title: 'Check agent sign-in', sideEffectClass: 'read', safety: 'safe', placements: [],
    bindings: { rpcMethod: AGENT_SIGN_IN_STATUS_RPC_METHOD, mcpToolName: 'machines_agents_sign_in_status', voiceClientToolName: 'machines_agents_sign_in_status' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: MachinesAgentsSignInStatusInputSchema, outputSchema: AgentSignInStatusResponseSchema,
    requesterAccountContentDemandForInput: configuredSignInContentDemand,
    inputHints: { description: 'See whether an agent is signed in on a machine, or still waiting for you to finish.', title: 'Check agent sign-in', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'agentId', title: 'Agent id', widget: 'text' },
      { path: 'definitionId', title: 'Custom ACP definition id', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.signIn.cancel', executionPlacement: 'machine', approval: {result: 'none'}, approvalPolicy: { uiConfirmation: 'direct' },
    originalExecution: { machineAdmission: 'requester_manage' },
    approvalPresentation: { retainInputOnSettlement: true },
    title: 'Cancel agent sign-in', sideEffectClass: 'write', changesAccount: true, safety: 'danger', placements: [],
    bindings: { mcpToolName: 'machines_agents_sign_in_cancel', voiceClientToolName: 'machines_agents_sign_in_cancel' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: MachinesAgentsSignInCancelInputSchema, outputSchema: MachinesAgentsSignInCancelOutputSchema,
    inputHints: { description: 'Stop an agent sign-in that is still waiting.', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text', required: true },
      { path: 'agentId', title: 'Agent id', widget: 'text', required: true },
      { path: 'definitionId', title: 'Custom ACP definition id', widget: 'text' },
      { path: 'terminalId', title: 'Native sign-in terminal id', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.signIn.restart', executionPlacement: 'machine', approval: {result: 'none'}, approvalPolicy: { uiConfirmation: 'direct' },
    originalExecution: { machineAdmission: 'requester_manage' },
    approvalPresentation: { retainInputOnSettlement: true },
    title: 'Restart agent sign-in', sideEffectClass: 'write', changesAccount: true, safety: 'danger', placements: [],
    bindings: { mcpToolName: 'machines_agents_sign_in_restart', voiceClientToolName: 'machines_agents_sign_in_restart' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: MachinesAgentsSignInRestartInputSchema, outputSchema: MachinesAgentsSignInStartOutputSchema,
    requesterAccountContentDemandForInput: configuredSignInContentDemand,
    inputHints: { description: 'Start an agent sign-in over when it stalled or expired.', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text', required: true },
      { path: 'agentId', title: 'Agent id', widget: 'text', required: true },
      { path: 'definitionId', title: 'Custom ACP definition id', widget: 'text' },
      { path: 'terminalId', title: 'Native sign-in terminal id', widget: 'text', required: true },
      { path: 'launchId', title: 'Native launch (primary or device_code; primary when omitted)', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.install', executionPlacement: 'machine', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'policy' },
    confirmVerb: { key: 'common.install', fallback: 'Install' },
    title: 'Install or update an agent',
    // The review reads by the Agent it installs and says install or update in words; the raw intent and the vendor
    // consent the sentence already states stay under Technical details.
    approvalPresentation: {
      summary: (input: unknown) => {
        const record = input && typeof input === 'object' ? input as Readonly<Record<string, unknown>> : {};
        return record.intent === 'update'
          ? 'Update this agent on this machine. Runs the agent vendor installer when required.'
          : 'Install this agent on this machine. Runs the agent vendor installer when required.';
      },
      referenceForField: (path: string, value: unknown) => path === 'agentId' && typeof value === 'string' && value.trim()
        ? { kind: 'agent' as const, id: value.trim() } : undefined,
      technicalInputPaths: ['intent', 'consent'],
      retainInputOnSettlement: true,
    },
    sideEffectClass: 'danger', changesAccount: true,
    description: 'Start a daemon-owned agent install or update job.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'machines_agents_install', sdkMethod: 'machines.agents.install.start', rpcMethod: RPC_METHODS.DAEMON_AGENTS_INSTALL_START },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: MachinesAgentsInstallInputSchema,
    outputSchema: DaemonAgentInstallStartResponseSchema,
    cli: { acceptsServerId: true, inputSchema: MachineAgentInstallCliInputSchema,
      flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      bindInput: (raw, context) => {
        const { yes, allowVendorRecipe, dryRun: _dryRun, version: _version, ...input } = readRecord(raw);
        return { ...input, intent: context.commandPath?.[1] === 'update' ? 'update' : input.intent ?? 'install',
          ...(yes || allowVendorRecipe ? { consent: { vendorRecipe: true } } : {}) };
      },
      commands: [
        { path: ['agents', 'install'], positionals: ['agentId'], visibility: 'canonical' },
        { path: ['agents', 'update'], positionals: ['agentId'], visibility: 'alias' },
        { path: ['install', 'provider'], positionals: ['agentId'], visibility: 'alias' },
      ] },
    inputHints: {
      description: 'Start installing or updating the chosen Agent on the selected Machine.',
      title: 'Install or update an agent',
      fields: [
        { path: 'machineId', title: 'Machine', widget: 'text' },
        { path: 'agentId', title: 'Agent', widget: 'text' },
        { path: 'definitionId', title: 'Custom agent', widget: 'text' },
        { path: 'intent', title: 'Intent', widget: 'text' },
        { path: 'force', title: 'Reinstall an installed agent', widget: 'boolean' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.uninstall', approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'policy' },
    approvalPresentation: { retainInputOnSettlement: true },
    confirmVerb: { key: 'settingsPlugins.uninstall', fallback: 'Uninstall' },
    title: 'Remove an agent from a machine',
    sideEffectClass: 'danger', changesAccount: true, description: 'Remove a Happier-managed agent installation through the daemon job owner.',
    safety: 'danger', executionPlacement: 'machine', placements: [],
    bindings: { mcpToolName: 'machines_agents_uninstall', rpcMethod: RPC_METHODS.DAEMON_AGENTS_INSTALL_START },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: lazyZodSchema(() => z.strictObject({ machineId: z.string().check(z.minLength(1)), agentId: z.string().check(z.minLength(1)),
      definitionId: z.optional(z.string().check(z.minLength(1))) })),
    outputSchema: DaemonAgentInstallStartResponseSchema,
    cli: { acceptsServerId: true, inputSchema: lazyZodSchema(() => z.strictObject({ machineId: z.optional(z.string().check(z.minLength(1))),
      agentId: z.string().check(z.minLength(1)), definitionId: z.optional(z.string().check(z.minLength(1))) })),
      flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      commands: [{ path: ['agents', 'remove'], positionals: ['agentId'], visibility: 'canonical' }] },
    inputHints: { description: 'Remove the chosen Happier-managed Agent from the selected Machine.', title: 'Remove an agent from a machine', fields: [
      { path: 'machineId', title: 'Machine', widget: 'text', required: true },
      { path: 'agentId', title: 'Agent', widget: 'text', required: true },
      { path: 'definitionId', title: 'Custom agent', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1,
    title: 'List agent install jobs',
    description: 'Find the requesting Account’s agent install jobs on the selected machine, including job IDs, progress, and outcomes.',
    safety: 'safe', sideEffectClass: 'read', executionPlacement: 'machine', placements: [],
    approval: { result: 'required' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'machines_agents_install_list', rpcMethod: RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST },
    inputSchema: lazyZodSchema(() => z.strictObject({ machineId: NonBlankOpaqueIdentifierSchema })),
    outputSchema: DaemonAgentInstallListResponseSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['agents', 'install', 'list'], visibility: 'canonical' }] },
    inputHints: { description: 'See your recent Agent installations on the selected Machine and whether they succeeded.', fields: [{ path: 'machineId', title: 'Machine id', widget: 'text', required: true }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.install.status', executionPlacement: 'machine', approval: {result: 'required'},
    originalExecution: { requesterCredentials: 'none', daemonIngressSurfaces: ['ui'] },
    title: 'Read an agent install job',
    description: 'Read the daemon-owned current steps, byte progress, and outcome alongside events after the cursor. Omitting the cursor reads events from the start.',
    sideEffectClass: 'read',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'machines_agents_install_status', rpcMethod: RPC_METHODS.DAEMON_AGENTS_INSTALL_READ },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: lazyZodSchema(() => z.extend(DaemonAgentInstallReadRequestSchema, {
      machineId: z.string().check(z.minLength(1)), cursor: z.optional(DaemonAgentInstallReadRequestSchema.shape.cursor),
    })),
    outputSchema: DaemonAgentInstallReadResponseSchema,
    cli: { acceptsServerId: true, inputSchema: lazyZodSchema(() => z.strictObject({ machineId: z.optional(z.string().check(z.minLength(1))),
      jobId: z.string().check(z.minLength(1)), cursor: z.optional(z.number().check(z.int(), z.nonnegative())) })),
      flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      commands: [{ path: ['agents', 'install', 'status'], positionals: ['jobId'], visibility: 'canonical' }] },
    inputHints: { description: 'See the current steps, progress and outcome of an Agent installation.', title: 'Read an agent install job', fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'jobId', title: 'Job id', widget: 'text' },
      { path: 'cursor', title: 'Event cursor', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.install.cancel', executionPlacement: 'machine', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' },
    approvalPresentation: { retainInputOnSettlement: true },
    originalExecution: { requesterCredentials: 'none', daemonIngressSurfaces: ['ui'] },
    title: 'Cancel agent install',
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'machines_agents_install_cancel', rpcMethod: RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: lazyZodSchema(() => z.extend(DaemonAgentInstallCancelRequestSchema, { machineId: z.string().check(z.minLength(1)) })),
    outputSchema: DaemonAgentInstallCancelResponseSchema,
    cli: { acceptsServerId: true, inputSchema: lazyZodSchema(() => z.strictObject({ machineId: z.optional(z.string().check(z.minLength(1))),
      jobId: z.string().check(z.minLength(1)) })), flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      commands: [{ path: ['agents', 'install', 'cancel'], positionals: ['jobId'], visibility: 'canonical' }] },
    inputHints: { description: 'Stop installing an agent on a machine.', title: 'Cancel agent install', fields: [
      { path: 'machineId', title: 'Machine', widget: 'text' },
      { path: 'jobId', title: 'Install job', widget: 'text' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'agents.models.list', executionPlacement: 'machine', executionPlacements: ['machine', 'account'],
    executionPlacementForInput: input => 'homeCloud' in readRecord(input) ? 'account' : 'machine',
    approval: {result: 'required'},
    originalExecution: { machineAdmission: 'requester_use' },
    title: 'List agent models',
    sideEffectClass: 'read',
    description: `List available models for an agent backend. With purpose "llm_task_runner" and a task (${LLM_TASK_IDS_V1.join(', ')}), report which Agent and model that background task runs on the machine: the stored choice when one is set, otherwise what Auto picks among the ready Agents, or why nothing is ready. Omit serverId; the authenticated host binds the Home.`,
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listAgentModels', mcpToolName: 'agents_models_list' },
    examples: {
      voice: { argsExample: '{"agentId":"claude","backendTargetKey":"backend:plugin-review-bot","machineId":"{{machineId}}","limit":10}' },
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
      description: 'See the models available for an Agent or the Agent and model a background task would use.',
      title: 'List agent models',
      fields: [
        { path: 'agentId', title: 'Runtime agent id', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key', widget: 'text' },
        { path: 'machineId', title: 'Machine id (optional)', widget: 'text' },
        { path: 'limit', title: 'Max results', widget: 'text' },
        { path: 'purpose', title: 'Purpose (optional)', widget: 'text' },
        { path: 'task', title: 'Background task (with purpose llm_task_runner)', widget: 'text' },
      ],
    },
    inputSchema: AgentsModelsListInputSchema,
    outputSchema: AgentsModelsListOutputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'agents.config_options.list', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    originalExecution: { machineAdmission: 'requester_use' },
    title: 'List agent config options',
    sideEffectClass: 'read',
    description: 'List configurable option definitions for an agent backend without exposing current values. Supply modelId to include that model’s declared options and allowed values alongside session-wide options. Omit serverId; the authenticated host binds the Home.',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listAgentConfigOptions', mcpToolName: 'agents_config_options_list' },
    examples: {
      voice: { argsExample: '{"agentId":"claude","backendTargetKey":"agent:happier.agent.claude/claude","machineId":"{{machineId}}","limit":10}' },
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
      description: 'See an Agent’s available settings and allowed values without reading the current settings.',
      title: 'List agent config options',
      fields: [
        { path: 'agentId', title: 'Runtime agent id', description: 'For an external Agent, retain the runtime agentId returned by backend inventory alongside its qualified backendTargetKey.', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key', widget: 'text' },
        { path: 'modelId', title: 'Model id', widget: 'text' },
        { path: 'machineId', title: 'Machine id (optional)', widget: 'text' },
        { path: 'limit', title: 'Max results', widget: 'text' },
      ],
    },
    inputSchema: AgentsConfigOptionsListInputSchema,
    outputSchema: lazyZodSchema(() => inventoryOutputWithProbeObservation(AgentConfigOptionsProbeObservationSchema)),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'agents.session_modes.list', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'List agent Session modes',
    sideEffectClass: 'read',
    description: 'List session modes available for an agent backend. Omit serverId; the authenticated host binds the Home.',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listAgentSessionModes', mcpToolName: 'agents_session_modes_list' },
    examples: {
      voice: { argsExample: '{"agentId":"codex","backendTargetKey":"agent:happier.agent.codex/codex","machineId":"{{machineId}}","limit":10}' },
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
      description: 'See which Session modes the chosen Agent supports.',
      title: 'List agent session modes',
      fields: [
        { path: 'agentId', title: 'Runtime agent id', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key', widget: 'text' },
        { path: 'machineId', title: 'Machine id (optional)', widget: 'text' },
        { path: 'limit', title: 'Max results', widget: 'text' },
      ],
    },
    inputSchema: AgentSpawnOptionsListInputSchema,
    outputSchema: lazyZodSchema(() => inventoryOutputWithProbeObservation(AgentSessionModesProbeObservationSchema)),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.spawn.profiles.list', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'List spawn profiles',
    sideEffectClass: 'read',
    description: 'List Agent preset references available for new sessions without exposing secret bindings.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'listSpawnProfiles', mcpToolName: 'sessions_spawn_profiles_list' },
    examples: {
      voice: { argsExample: '{"agentId":"codex","backendTargetKey":"agent:happier.agent.codex/codex","limit":10}' },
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
      description: 'See available presets for new Sessions without revealing their secrets.',
      title: 'List spawn profiles',
      fields: [
        { path: 'agentId', title: 'Runtime agent id (optional filter)', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key (optional filter)', widget: 'text' },
        { path: 'limit', title: 'Max results', widget: 'text' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SpawnProfilesListInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.spawn.connected_services.list', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'List spawn connected services',
    sideEffectClass: 'read',
    description: 'List connected-service references available for new sessions without exposing credentials. Omit serverId; the authenticated host binds the Home. Account defaults are included unless you pass includeDefaults: false.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'listSpawnConnectedServices', mcpToolName: 'sessions_spawn_connected_services_list' },
    examples: {
      voice: { argsExample: '{"agentId":"codex","backendTargetKey":"agent:happier.agent.codex/codex","includeUnavailable":false}' },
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
      description: 'List connected-service references available for new sessions without exposing credentials. Omit serverId; the authenticated host binds the Home.',
      title: 'List spawn connected services',
      fields: [
        { path: 'agentId', title: 'Runtime agent id', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key', widget: 'text' },
        { path: 'machineId', title: 'Machine id (optional)', widget: 'text' },
        { path: 'includeUnavailable', title: 'Include unavailable', widget: 'boolean' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SpawnConnectedServicesListInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.spawn.mcp_servers.preview', returnsContent: 'none', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'Preview spawn MCP servers',
    sideEffectClass: 'read',
    description: 'Preview MCP servers that would be available to a new session.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'previewSpawnMcpServers', mcpToolName: 'sessions_spawn_mcp_servers_preview' },
    examples: {
      voice: { argsExample: '{"agentId":"codex","machineId":"{{machineId}}","directory":"{{path}}"}' },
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
      description: 'Preview MCP servers that would be available to a new session.',
      title: 'Preview spawn MCP servers',
      fields: [
        { path: 'agentId', title: 'Runtime agent id', widget: 'text' },
        { path: 'backendTargetKey', title: 'Backend target key', widget: 'text' },
        { path: 'machineId', title: 'Machine id', widget: 'text' },
        { path: 'directory', title: 'Directory', widget: 'text' },
        { path: 'path', title: 'Path', widget: 'text' },
        { path: 'selection', title: 'Selection', widget: 'json' },
        { path: 'limit', title: 'Max results', widget: 'text' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SpawnMcpServersPreviewInputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const AGENT_CATALOG_ACTION_SPECS: ReturnType<typeof createAgentCatalogActionSpecs> = lazyActionSpecArray(createAgentCatalogActionSpecs);


function createAgentInventoryActionSpecs() {
  return Object.freeze([
  {
    id: 'agents.backends.list', executionPlacement: 'machine', approval: {result: 'required'},
    title: 'List agent backends',
    sideEffectClass: 'read',
    description: 'List available Agent backends for spawning sessions.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'listAgentBackends', mcpToolName: 'agents_backends_list' },
    examples: {
      voice: { argsExample: '{"includeDisabled":false,"limit":10,"machineId":"{{machineId}}"}' },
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
      description: 'See which Agents are available to start new Sessions.',
      title: 'List agent backends',
      fields: [
        { path: 'includeDisabled', title: 'Include disabled', widget: 'boolean' },
        { path: 'limit', title: 'Max results', widget: 'text' },
        { path: 'machineId', title: 'Machine id (optional)', widget: 'text' },
      ],
    },
    outputSchema: AgentsBackendsListOutputSchema,
    inputSchema: AgentsBackendsListInputSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['agents', 'backends', 'list'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.agents.list', executionPlacement: 'machine', approval: {result: 'required'},
    originalExecution: { requesterCredentials: 'none', machineAdmission: 'requester_use' },
    title: 'List agents on a machine',
    sideEffectClass: 'read',
    description: 'Read daemon-owned Agent installation, sign-in, platform and update facts for a machine.',
    safety: 'safe',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.CAPABILITIES_DETECT, mcpToolName: 'machines_agents_list', voiceClientToolName: 'machines_agents_list' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    cli: { acceptsServerId: true, commands: [{ path: ['machines', 'agents', 'list'], visibility: 'canonical' }] },
    inputHints: {
      description: 'See the Agents installed on a Machine, their sign-in state and available updates.',
      title: 'List agents on a machine',
      fields: [
        { path: 'machineId', title: 'Machine id', widget: 'text' },
        { path: 'serverId', title: 'Home id (optional)', widget: 'text' },
        { path: 'agentId', title: 'Agent id (optional)', widget: 'text' },
        { path: 'refresh', title: 'Refresh inventory', widget: 'boolean' },
        { path: 'sessionSource', title: 'Where Sessions run', widget: 'select', options: [{ value: 'cloud', label: 'In the Agent’s cloud' }] },
      ],
    },
    inputSchema: MachinesAgentsListInputSchema,
    outputSchema: MachinesAgentsListOutputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const AGENT_INVENTORY_ACTION_SPECS: ReturnType<typeof createAgentInventoryActionSpecs> = lazyActionSpecArray(createAgentInventoryActionSpecs);


function createAcpBackendActionSpecs() {
  return Object.freeze([
  {
    id: 'agents.acp.backends.installFromRegistry',
    approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'policy' },
    title: 'Install registry ACP agent',
    description: 'Add or update a pinned registry agent and optionally install it on the selected machines.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', requiredAuthority: 'account_automation',
    placements: [], bindings: { mcpToolName: 'agents_acp_backends_install_from_registry' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: AgentsAcpBackendsInstallFromRegistryInputV1Schema,
    outputSchema: AgentsAcpBackendsInstallFromRegistryOutputV1Schema,
    inputHints: { description: 'Add or update a registry Agent and optionally install it on selected Machines.', title: 'Install registry ACP agent', fields: [
      { path: 'fromRegistry.sourceId', title: 'Registry source', widget: 'text', required: true },
      { path: 'fromRegistry.itemId', title: 'Agent id', widget: 'text', required: true },
      { path: 'fromRegistry.version', title: 'Version', widget: 'text', required: true },
      { path: 'installOn', title: 'Install on machines', widget: 'text_list', listSeparator: 'comma' },
    ] },
    approvalPresentation: {
      referenceForField: (path, value) => path === 'installOn' && typeof value === 'string' ? { kind: 'machine', id: value } : undefined,
    },
    cli: { acceptsServerId: true,
      inputSchema: lazyZodSchema(() => z.strictObject({ registryItem: z.optional(z.string().check(z.minLength(1))), version: z.optional(z.string().check(z.minLength(1))),
        install: z.optional(z.enum(['now', 'first-use'])), machine: z.optional(z.array(z.string().check(z.minLength(1)))),
        fromRegistry: z.optional(AgentsAcpBackendsInstallFromRegistryInputV1Schema.shape.fromRegistry),
        installOn: AgentsAcpBackendsInstallFromRegistryInputV1Schema.shape.installOn,
        command: z.optional(z.string().check(z.minLength(1))), name: z.optional(z.string().check(z.minLength(1))), title: z.optional(z.string().check(z.minLength(1))),
        args: z.optional(z.array(z.string())), dryRun: z.optional(z.boolean()) }).check(refuseUnsupportedInstallPreview)),
      bindInput: raw => {
        const input = readRecord(raw);
        const locator = typeof input.registryItem === 'string' ? input.registryItem : '';
        return { fromRegistry: input.fromRegistry ?? { ...readRegistryAgentCliLocatorV1(locator), version: input.version },
          ...(input.install === 'first-use' ? {} : input.installOn || input.machine ? { installOn: input.installOn ?? input.machine } : {}) };
      },
      commands: [{ path: ['agents', 'acp', 'backends', 'install-from-registry'], visibility: 'canonical' },
        { path: ['agents', 'add'], positionals: ['registryItem'], visibility: 'alias' }] },
    projectObservationInput: input => {
      const parsed = AgentsAcpBackendsInstallFromRegistryInputV1Schema.safeParse(input);
      return parsed.success ? { fromRegistry: parsed.data.fromRegistry,
        ...(parsed.data.installOn === undefined ? {} : { installOn: parsed.data.installOn }) } : undefined;
    },
  } satisfies PreNormalizedActionSpec,
  {
    // The saved agent definition can carry literal environment values.
    id: 'agents.acp.backends.get', returnsContent: 'environment_values', executionPlacement: 'account', approval: {result: 'required'},
    title: 'Read custom ACP agent',
    description: 'Read one full Account-private configured ACP agent definition and its catalog revision.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { mcpToolName: 'agents_acp_backends_get' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: AgentsAcpBackendsGetInputV1Schema,
    outputSchema: AgentsAcpBackendsGetOutputV1Schema,
    cli: { acceptsServerId: true, commands: [{ path: ['agents', 'acp', 'backends', 'get'], positionals: ['backendId'], visibility: 'canonical' }] },
    projectObservationOutput: output => {
      const parsed = AgentsAcpBackendsGetOutputV1Schema.safeParse(output);
      return parsed.success ? { backendId: parsed.data.backend.id, revision: parsed.data.revision } : undefined;
    },
    inputHints: { description: 'Read the private catalog entry for a custom Agent that uses the Agent Client Protocol.', title: 'Read custom ACP agent', fields: [
      { path: 'backendId', title: 'Id', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'agents.acp.backends.upsert', executionPlacement: 'account', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' },
    sideEffectClass: 'write', changesAccount: true,
    title: 'Save custom ACP agent',
    description: 'Add or replace one custom ACP agent (a command that speaks the Agent Client Protocol) in the Account agent catalog. Names must be unique; an existing id is replaced.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'agents_acp_backends_upsert' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    outputSchema: AgentsAcpBackendsUpsertOutputV1Schema,
    sessionAllowedOutcome(result) {
      if (!result.ok || !result.allowedInSession) return undefined;
      const answer = readRecord(result.result);
      if (answer.dryRun === true) return undefined;
      return readRecord(answer.cleanup).status === 'cleanup-pending' ? 'partly' : 'done';
    },
    inputSchema: AgentsAcpBackendsUpsertInputV1Schema,
    approvalPresentation: { summary: () => null, projectInput: projectAcpBackendApprovalInput,
      inputSchema: AcpBackendApprovalInputSchema, retainInputOnSettlement: true },
    cli: { acceptsServerId: true, commands: [{ path: ['agents', 'acp', 'backends', 'upsert'], visibility: 'canonical' }] },
    inputHints: {
      description: 'Add a custom Agent Client Protocol command to your Account catalog, or replace its existing entry.',
      title: 'Save custom ACP agent',
      fields: [
        { path: 'backend.id', title: 'Id', widget: 'text', required: true },
        { path: 'backend.name', title: 'Name', widget: 'text', required: true },
        { path: 'backend.title', title: 'Agent', widget: 'text', required: true },
        { path: 'backend.launch', title: 'Launch', widget: 'json', required: true },
        { path: 'backend.description', title: 'Description', widget: 'textarea' },
        { path: 'backend.env', title: 'Environment variables', widget: 'json' },
        { path: 'backend.auth', title: 'Sign-in', widget: 'json' },
        { path: 'backend.runtime', title: 'Runtime behavior', widget: 'json' },
        { path: 'backend.defaultMode', title: 'Default mode', widget: 'text' },
        { path: 'backend.defaultModel', title: 'Default model', widget: 'text' },
        { path: 'backend.capabilities', title: 'Capabilities', widget: 'json' },
        { path: 'backend.origin', title: 'Source', widget: 'json' },
        { path: 'backend.compatibility', title: 'Compatibility', widget: 'json' },
        { path: 'backend.createdAt', title: 'Created at', widget: 'text' },
        { path: 'backend.updatedAt', title: 'Updated at', widget: 'text' },
        { path: 'dryRun', title: 'Preview only', widget: 'boolean' },
        { path: 'expectedRevision', title: 'Reviewed revision', widget: 'text' },
        { path: 'sourceSettingsVersion', title: 'Reviewed settings version', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'agents.acp.backends.delete', executionPlacement: 'account', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'policy' },
    approvalPresentation: { retainInputOnSettlement: true },
    sideEffectClass: 'write', changesAccount: true,
    title: 'Delete custom ACP agent',
    description: 'Remove one custom ACP agent from the Account agent catalog.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'agents_acp_backends_delete' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    outputSchema: AgentsAcpBackendsDeleteOutputV1Schema,
    inputSchema: AgentsAcpBackendsDeleteInputV1Schema,
    cli: { acceptsServerId: true, commands: [{ path: ['agents', 'delete'], positionals: ['backendId'], visibility: 'canonical' },
      { path: ['agents', 'acp', 'backends', 'delete'], positionals: ['backendId'], visibility: 'alias' }] },
    inputHints: {
      description: 'Remove the selected custom Agent from your Account catalog.',
      title: 'Delete custom ACP agent',
      fields: [
        { path: 'backendId', title: 'Agent', widget: 'text', required: true },
      ],
    },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const ACP_BACKEND_ACTION_SPECS: ReturnType<typeof createAcpBackendActionSpecs> = lazyActionSpecArray(createAcpBackendActionSpecs);

