import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { SessionTargetV1Schema, withSessionTargetFanoutResultV1 } from '../sessionTargetV1.js';
import { CapabilityApplyTimingV1Schema } from '../../reach/capabilityApplyTimingV1.js';
import { SessionCapabilityNoticeV1Schema } from '../../sessions/messages/sessionCapabilityNoticeV1.js';
import { SESSION_CAPABILITY_KINDS_V1, SessionCapabilitySelectionAuthoringV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { DetectedMcpPreviewEntryV1Schema, ManagedMcpPreviewEntryV1Schema } from '../../mcp/servers/previewV1.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { SessionSkillPlanV1Schema } from '../../prompts/library/skills/resolveSessionSkillPlanV1.js';
import { ActionRefusalDiagnosticV1Schema } from '../actionRefusalDiagnostic.js';
import { SessionDirectoryPathIntentV1Schema } from '../../sessions/creation/sessionDirectoryIntentV1.js';
import { SessionInPlaceWorkspaceSelectionV1Schema } from '../../sessions/creation/sessionPlacementSelectionV1.js';
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 } from '../sessionCapabilitiesActionIdsV1.js';
import { EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 } from '../../ephemeralRunner/runnerMcpMaterial.js';
import { AgentExecutionTargetV1Schema } from '../../agents/executionTargetV1.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';

const identity = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const CapabilityItemStateV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['mcp_server', 'skill']), id: identity, name: identity, title: z.optional(identity),
  selected: z.boolean(), selectable: z.boolean(),
  // Older preview producers did not retain the rule baseline beneath Session overrides.
  reachEnabled: z.optional(z.boolean()),
  reason: z.enum(['rule_on', 'rule_off', 'no_rule', 'session_added', 'session_removed', 'managed_off', 'not_portable', 'agent_unsupported']),
  decidedBy: z.nullable(z.strictObject({ ruleId: identity, target: z.enum(['allMachines', 'machine', 'project', 'workspace']), agentQualified: z.boolean() })),
  sessionOverride: z.nullable(z.enum(['added', 'removed'])),
}));
export const CapabilityMcpPreviewItemV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapabilityItemStateV1Schema, {
  kind: z.literal('mcp_server'), source: z.enum(['catalog', 'plugin']),
  preview: z.optional(ManagedMcpPreviewEntryV1Schema),
})));
export const CapabilitySkillPreviewItemV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapabilityItemStateV1Schema, {
  kind: z.literal('skill'), state: z.optional(z.enum(['delivered', 'masked_by_native', 'off', 'excluded', 'name_conflict', 'unavailable'])),
})));
export const CapabilityApplyTimingPairV1Schema = lazyZodSchema(() => z.strictObject({
  mcp: CapabilityApplyTimingV1Schema, skills: CapabilityApplyTimingV1Schema,
}));
const skillsOutput = lazyZodSchema(() => z.strictObject({ items: z.array(CapabilitySkillPreviewItemV1Schema), plan: SessionSkillPlanV1Schema }));
export const SpawnCapabilitiesPreviewInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: identity, directory: z.optional(SessionDirectoryPathIntentV1Schema), agentId: identity, projectKey: z.optional(identity), profileId: z.optional(identity),
  sessionPlacement: z.optional(SessionInPlaceWorkspaceSelectionV1Schema),
  capabilitySelection: z.optional(SessionCapabilitySelectionAuthoringV1Schema),
  outgoingAction: z.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
  startAgentTarget: z.optional(AgentExecutionTargetV1Schema),
}));
export type SpawnCapabilitiesPreviewInputV1 = z.infer<typeof SpawnCapabilitiesPreviewInputV1Schema>;

export const SpawnStartDecisionV1Schema = lazyZodSchema(() => z.strictObject({
  agentId: identity, mode: identity, outgoingAllowed: z.optional(z.boolean()),
}));
export type SpawnStartDecisionV1 = z.infer<typeof SpawnStartDecisionV1Schema>;

export function resolveSpawnCapabilitiesPreviewPlacementV1(input: Pick<SpawnCapabilitiesPreviewInputV1, 'machineId'>): 'account' | 'machine' {
  return input.machineId === EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 ? 'account' : 'machine';
}
export const SpawnCapabilitiesPreviewSuccessV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), machinePlatform: z.nullable(z.enum(['win32', 'posix'])),
  mcp: z.strictObject({ strictMode: z.boolean(), items: z.array(CapabilityMcpPreviewItemV1Schema), detected: z.array(DetectedMcpPreviewEntryV1Schema) }),
  skills: skillsOutput, applyTiming: CapabilityApplyTimingPairV1Schema,
  startDecision: z.optional(SpawnStartDecisionV1Schema),
}));
export const SpawnCapabilitiesPreviewOutputV1Schema = lazyZodSchema(() => z.union([
  SpawnCapabilitiesPreviewSuccessV1Schema,
  z.strictObject({ ok: z.literal(false), reason: z.enum(['machine_unreachable', 'invalid_input']) }),
]));
export type SpawnCapabilitiesPreviewOutputV1 = z.infer<typeof SpawnCapabilitiesPreviewOutputV1Schema>;
export const SessionCapabilitiesGetInputV1Schema = lazyZodSchema(() => z.strictObject({ sessionId: identity }));
export type SessionCapabilitiesGetInputV1 = z.infer<typeof SessionCapabilitiesGetInputV1Schema>;
export const SessionCapabilitiesGetOutputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), mcp: z.strictObject({ items: z.array(CapabilityMcpPreviewItemV1Schema),
    // Why servers of this Session's own start can't start on another person's computer.
    notice: z.optional(SessionCapabilityNoticeV1Schema) }), skills: skillsOutput,
    // That computer names only the start's servers. An empty `skills` then doesn't mean the Session has none.
    skillsUnavailable: z.optional(z.literal(true)),
    pendingApply: z.strictObject({ mcp: z.boolean(), skills: z.boolean(), reason: z.optional(z.string()), restartBy: z.optional(z.enum(['user', 'terminal'])) }),
    applyTiming: CapabilityApplyTimingPairV1Schema,
  }),
  z.strictObject({ ok: z.literal(false), code: z.enum(['not_found', 'session_unavailable', 'preview_timeout']) }),
]));
export type SessionCapabilitiesGetOutputV1 = z.infer<typeof SessionCapabilitiesGetOutputV1Schema>;
export const SessionCapabilitiesSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: identity, kind: z.enum(SESSION_CAPABILITY_KINDS_V1), id: identity,
  state: z.enum(['on', 'off', 'inherit']), reason: z.optional(z.string()),
}));
export type SessionCapabilitiesSetInputV1 = z.infer<typeof SessionCapabilitiesSetInputV1Schema>;
export const SessionCapabilitiesSetOutputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), state: z.enum(['on', 'off', 'inherit']), previous: z.enum(['on', 'off', 'inherit']),
    applyTiming: z.union([CapabilityApplyTimingV1Schema._zod.def.options[0], CapabilityApplyTimingV1Schema._zod.def.options[1],
      CapabilityApplyTimingV1Schema._zod.def.options[3], CapabilityApplyTimingV1Schema._zod.def.options[4]]),
  }),
  z.strictObject({ ok: z.literal(false), code: z.enum(['applies_to_new_sessions_only', 'not_found', 'session_unavailable', 'conflict']),
    diagnostic: z.optional(ActionRefusalDiagnosticV1Schema) }),
]));
export type SessionCapabilitiesSetOutputV1 = z.infer<typeof SessionCapabilitiesSetOutputV1Schema>;

const sessionCliInput = lazyZodSchema(() => z.strictObject({ sessionId: identity, kind: z.enum(['skill', 'mcp_server', 'native_skill']), id: identity,
  reason: z.optional(z.string()) }));
const common = { placements: [], requiredAuthority: 'account_automation',
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false }, approval: { result: 'required' },
} as const;
function createSessionCapabilitiesActionSpecsV1() {
  return [
  { ...common, id: SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1, title: 'Preview Session capabilities', safety: 'safe', sideEffectClass: 'read',
    description: 'Preview session capabilities for the selected Machine or Temporary Computer. Preview a Temporary Computer from a signed-in Happier app, CLI, or Session with access to the Account. If preview returns machine_unreachable, ask the person to reconnect the selected Machine before trying again. If it returns invalid_input, ask the person to correct the Machine, Agent or directory selection before trying again.',
    executionPlacement: 'machine', executionPlacements: ['machine', 'account'], surfaces: { ...common.surfaces, voice: true },
    executionPlacementForInput: input => resolveSpawnCapabilitiesPreviewPlacementV1(SpawnCapabilitiesPreviewInputV1Schema.parse(input)),
    bindings: { mcpToolName: 'sessions_spawn_capabilities_preview', rpcMethod: 'sessions.spawn.capabilities.preview',
      voiceClientToolName: 'previewSpawnCapabilities' },
    examples: { voice: { argsExample: '{"machineId":"{{machineId}}","agentId":"codex","directory":"{{path}}"}' } },
    inputSchema: SpawnCapabilitiesPreviewInputV1Schema, outputSchema: SpawnCapabilitiesPreviewOutputV1Schema,
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'reason' }],
    inputHints: { description: 'See which features will be available for the proposed new Session.', fields: [{ path: 'machineId', title: 'Machine', widget: 'text', required: true },
      { path: 'agentId', title: 'Agent', widget: 'text', required: true }, { path: 'directory', title: 'Directory', widget: 'text' }] },
    cli: { commands: [{ path: ['session', 'preview'], visibility: 'canonical' }],
      flagAliases: [{ path: 'directory', aliases: ['--dir'] }, { path: 'machineId', aliases: ['--machine'] },
        { path: 'agentId', aliases: ['--agent'] }, { path: 'projectKey', aliases: ['--project'] }] },
  },
  { ...common, id: 'session.capabilities.get', title: 'List Session capabilities', safety: 'safe', sideEffectClass: 'read', executionPlacement: 'account',
    contextualDefaults: { sessionId: 'current_session' },
    bindings: { mcpToolName: 'session_capabilities_get', rpcMethod: 'session.capabilities.get' },
    inputSchema: SessionCapabilitiesGetInputV1Schema, outputSchema: SessionCapabilitiesGetOutputV1Schema,
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
    inputHints: { description: 'See the skills and MCP servers available in a session.',
      fields: [{ path: 'sessionId', title: 'Session', widget: 'text', required: true }] },
    cli: { commands: [{ path: ['session', 'capabilities'], positionals: ['sessionId'], visibility: 'canonical' },
      { path: ['session', 'capabilities', 'list'], positionalsBeforeLastSegment: ['sessionId'], visibility: 'canonical' }] },
  },
  { ...common, id: 'session.capabilities.set', title: 'Change Session capabilities', safety: 'danger', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account',
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    contextualDefaults: { sessionId: 'current_session' },
    approval: { result: 'required', flow: 'deferred' },
    approvalPolicy: { uiConfirmation: 'direct' },
    approvalPresentation: { retainInputOnSettlement: true },
    bindings: { mcpToolName: 'session_capabilities_set', rpcMethod: 'session.capabilities.set' },
    inputSchema: lazyZodSchema(() => z.extend(SessionCapabilitiesSetInputV1Schema, { sessionId: SessionTargetV1Schema })),
    outputSchema: lazyZodSchema(() => withSessionTargetFanoutResultV1(SessionCapabilitiesSetOutputV1Schema)),
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
    inputHints: { description: 'Turn a skill or MCP server on or off for selected sessions, or use the defaults.',
      fields: [{ path: 'sessionId', title: 'Session', widget: 'text', required: true },
      { path: 'kind', title: 'Capability', widget: 'select', required: true, options: [
        { value: 'skill', label: 'Library skill' }, { value: 'mcp_server', label: 'MCP server' }, { value: 'native_skill', label: 'Native skill' },
      ] }, { path: 'id', title: 'Item', widget: 'text', required: true },
      { path: 'state', title: 'Change', widget: 'select', required: true, options: [
        { value: 'on', label: 'Turn on' }, { value: 'off', label: 'Turn off' }, { value: 'inherit', label: 'Use defaults' },
      ] }, { path: 'reason', title: 'Reason', widget: 'textarea' }] },
    cli: { commands: (['add', 'remove', 'reset'] as const).map(leaf => ({ path: ['session', 'capabilities', leaf],
      positionalsBeforeLastSegment: ['sessionId'], positionals: ['kind', 'id'], visibility: 'canonical' as const })), inputSchema: sessionCliInput,
      bindInput: (raw, context) => { const input = readRecord(raw), leaf = context.commandPath?.at(-1);
        return { ...input, state: leaf === 'add' ? 'on' : leaf === 'remove' ? 'off' : 'inherit' }; },
    },
  },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const SESSION_CAPABILITIES_ACTION_SPECS_V1: ReturnType<typeof createSessionCapabilitiesActionSpecsV1> = lazyActionSpecArray(createSessionCapabilitiesActionSpecsV1);
