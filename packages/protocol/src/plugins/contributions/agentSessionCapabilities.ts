import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';

/** Declared Session-mode behavior, shared by bundled and contributed Agents. */
export const AgentSessionModeDescriptorSchema = lazyZodSchema(() => z.strictObject({
  source: z.enum(['none', 'acp', 'provider-native']),
  semantics: z.enum(['none', 'policy-presets', 'agent-modes']),
  runtimeSwitch: z.enum(['none', 'metadata-gating', 'acp-setSessionMode', 'provider-native']),
  /**
   * Native modes that change what kind of turn runs (for example `plan`), declared when every other
   * advertised mode is an approval level owned by the permission mapping. Mode then offers Build
   * (the mapped permission mode) plus these; without it, Mode lists every advertised mode.
   */
  agentModeIds: z.optional(z.readonly(z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1)))),
  /**
   * Native modes that also approve actions, with the strictest permission mode in which each one counts.
   * Under a stricter permission mode the Mode isn't offered, and a saved one gives way to the permission mapping.
   */
  modePermissionModes: z.optional(z.readonly(z.record(z.string().check(z.trim(), z.minLength(1)), z.enum(['safe-yolo', 'yolo'])))),
  /** Exact native Session mode ID whose Happier Actions use the Plan ceiling. */
  planModeId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type AgentSessionModeDescriptor = Readonly<z.infer<typeof AgentSessionModeDescriptorSchema>>;

/** Agent-owned facts consumed by the shared request-completion comparator. */
export const AgentStateRequestCoverageOptionsSchema = lazyZodSchema(() => z.readonly(z.strictObject({
  equivalentSources: z.optional(z.readonly(z.array(z.string()))),
  equivalentCompletedStatuses: z.optional(z.readonly(z.array(z.string()))),
  equivalentCompletedReasons: z.optional(z.readonly(z.array(z.string()))),
  equivalentCompletionWindowMs: z.optional(z.number()),
})));
export type AgentStateRequestCoverageOptions = z.infer<typeof AgentStateRequestCoverageOptionsSchema>;

/**
 * The one declared Agent Session capability set.
 *
 * It lives in this focused contribution module rather than inside the aggregate
 * V2 manifest so a small runtime contract — such as the Execution Run
 * interaction projection — can consume it without importing the whole plugin
 * contribution catalog. `v2.ts` re-exports this exact schema; there is no second
 * capability vocabulary.
 */
const PluginAgentGoalSetCapabilityV2Schema = lazyZodSchema(() => z.strictObject({
  fields: z.array(z.enum(['objective', 'status', 'tokenBudget'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')),
  writableStatuses: z.optional(z.array(z.enum(['active', 'paused', 'complete'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.'))),
}));
const PluginAgentGoalControlModeV2Schema = lazyZodSchema(() => z.strictObject({
  get: z.optional(z.literal(true)), clear: z.optional(z.literal(true)), set: z.optional(PluginAgentGoalSetCapabilityV2Schema),
}).check(z.refine((value) => value.get || value.clear || value.set, 'At least one goal control capability is required.')));
const activity = <T extends z.ZodMiniType>(schema: T) => z.strictObject({ active: z.optional(schema), inactive: z.optional(schema) }).check(z.refine((value) => value.active !== undefined || value.inactive !== undefined, 'At least one activity capability is required.'));
const PluginAgentGoalsV2Schema = lazyZodSchema(() => z.strictObject({
  active: z.optional(PluginAgentGoalControlModeV2Schema),
  inactive: z.optional(PluginAgentGoalControlModeV2Schema),
  source: z.string().check(z.trim(), z.minLength(1)),
}).check(z.refine((value) => value.active !== undefined || value.inactive !== undefined, 'At least one activity capability is required.')));

export const PluginAgentSessionCompactionCapabilityV2Schema = lazyZodSchema(() => z.strictObject({
  events: z.literal(true),
  manual: z.optional(z.literal(true)),
  idle: z.optional(z.discriminatedUnion('mode', [
    z.strictObject({
      mode: z.literal('host'),
      defaultEnabled: z.boolean(),
      defaultMinContextTokens: z.optional(z.number().check(z.int(), z.gte(0))),
    }),
    z.strictObject({
      mode: z.literal('native'),
      defaultEnabled: z.boolean(),
      defaultMinContextTokens: z.optional(z.number().check(z.int(), z.gte(0))),
      nativeHonorsMinimum: z.optional(z.literal(true)),
    }).check(z.refine((value) => value.defaultMinContextTokens === undefined || value.nativeHonorsMinimum === true,
      'A native minimum default requires nativeHonorsMinimum.')),
  ])),
}));
export type PluginAgentSessionCompactionCapabilityV2 = z.infer<typeof PluginAgentSessionCompactionCapabilityV2Schema>;
export type AgentSessionCompactionCapability = PluginAgentSessionCompactionCapabilityV2;
export type AgentSessionCompactionIdleCapability = NonNullable<AgentSessionCompactionCapability['idle']>;

export const PluginAgentSessionCapabilitiesV2Schema = lazyZodSchema(() => z.strictObject({
  open: z.array(z.enum(['create', 'resume', 'fork'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')),
  delivery: z.array(z.enum(['newTurn', 'steer', 'followUp'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')),
  cancel: z.boolean(), configuration: z.optional(z.boolean()),
  /** Delivers AgentSessionOpenRequest.functionTools when creating a native Session. */
  functionTools: z.optional(z.literal(true)),
  /** Native filesystem enforcement of configuration.workspaceWrites='deny'. Absence is unsupported. */
  workspaceWrites: z.optional(z.literal('deny')),
  /**
   * The Agent can run on a remote workspace's controller while its files, shell and builds stay in the workspace
   * (`in_place` placement with `agent: 'controller'`). The host honors it only with the Agent's
   * `sessionStartup.resolveControllerWorkspaceToolPolicy`. Absence is unsupported.
   */
  controllerWorkspace: z.optional(z.literal(true)),
  /**
   * The Agent needs the computer that starts it and can't run in a sandbox or a server folder. Absence lets the
   * Agent's CLI declaration, or the program found on that computer, decide.
   */
  sessionTarget: z.optional(z.literal('unsupported')),
  /** Native fork keeps the source workspace and cannot open in a separate allocation. */
  forkWorkspace: z.optional(z.literal('source')),
  compaction: z.optional(PluginAgentSessionCompactionCapabilityV2Schema),
  /** Observed survival when this Agent's Session stops. An omitted kind is unknown. */
  stopScope: z.optional(z.strictObject({
    smallHelpers: z.optional(z.enum(['ends', 'continues'])),
    backgroundCommands: z.optional(z.enum(['ends', 'continues'])),
  })),
  conversationRollback: z.optional(z.literal(true)),
  goals: z.optional(PluginAgentGoalsV2Schema),
  /** Publishes token usage to Happier's Session accounting. Omission is undeclared. */
  usageReporting: z.optional(z.literal(true)),
  catalog: z.optional(activity(z.array(z.enum(['vendorPlugins', 'skills'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')))),
  usageLimitRecovery: z.optional(activity(z.array(z.enum(['checkNow', 'consumeResetCredit'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')))),
  continuationVerification: z.optional(z.strictObject({ intents: z.array(z.enum(['resume', 'fork'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')), requirement: z.enum(['required', 'advisory']) })),
  workStateSources: z.optional(z.array(z.strictObject({ id: asProtocolZod(PluginContributionLocalIdSchema), itemKinds: z.array(z.enum(['goal', 'task', 'todo'])).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')) })).check(z.maxLength(32), z.refine((values) => new Set(values.map((value) => value.id)).size === values.length, 'Work-state source ids must be unique.'))),
  runtimeActivitySnapshots: z.optional(z.literal(true)),
  /** Native tool the lead can use to forward a teammate or Broadcast message. */
  agentTeamMessageTool: z.optional(z.string().check(z.trim(), z.minLength(1))),
  startupInstructions: z.optional(z.strictObject({
    versions: z.tuple([z.literal(1)]),
    /** Omission means native resume cannot be used to apply changed instructions. */
    revisionChanges: z.optional(z.literal('resume')),
  })),
  /** Additive host context for Session-primary Agents executing without a Happier Session. */
  executionRunContext: z.optional(z.strictObject({
    versions: z.tuple([z.literal(1)]),
  })),
}));
export type PluginAgentSessionCapabilitiesV2 = z.infer<typeof PluginAgentSessionCapabilitiesV2Schema>;

/** Declares native function delivery for a freshly created Agent Session. */
export function supportsAgentNativeFunctionTools(capabilities: Readonly<{
  sessions?: Readonly<{ open?: readonly string[] | null; functionTools?: boolean }> | null;
}> | null | undefined): boolean {
  return capabilities?.sessions?.functionTools === true
    && capabilities.sessions.open?.includes('create') === true;
}

/** Whether this Agent can run on a remote workspace's controller (the composer offers "From <controller>"). */
export function supportsAgentControllerWorkspace(
  capabilities: Readonly<{ controllerWorkspace?: true }> | null | undefined,
): boolean {
  return capabilities?.controllerWorkspace === true;
}

/** Whether the selected native execution surface can enforce workspace-write denial. */
export function supportsAgentWorkspaceWriteDenial(
  capabilities: Readonly<{ workspaceWrites?: 'deny' }> | null | undefined,
): boolean {
  return capabilities?.workspaceWrites === 'deny';
}

/**
 * Whether a background Run of this Agent can be kept from changing files. Such a Run uses the Session bridge when the
 * Agent has a Session runtime. An Agent that declares nothing is let through; the computer decides when it opens.
 */
export function canKeepBackgroundRunFromWritingV1(
  capabilities: Readonly<{ sessions?: Readonly<{ workspaceWrites?: 'deny' }> | null; executionRuns?: Readonly<{ workspaceWrites?: 'deny' }> | null }> | null | undefined,
): boolean {
  const run = capabilities?.sessions ?? capabilities?.executionRuns;
  return !run || supportsAgentWorkspaceWriteDenial(run);
}
