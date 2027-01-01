import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { LaunchProfileRevisionV1Schema } from '../../profiles/launchProfileRevisionSchemaV1.js';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { projectPluginLeveledSettingDescriptorV1 } from '../../plugins/contributions/ui/settingsDescriptors.js';
import { buildQualifiedPluginContributionKey, PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../../plugins/contributionIdentity.js';
import { createLeveledSettingStartErrorV1, isLeveledSettingIdV1, PluginLeveledSettingDecisionV1Schema, readLeveledSettingStartValueV1,
  resolveLeveledSettingV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';

import { StrictJsonValueSchema, type JsonValue } from '../../json/strictJsonValue.js';
import {
  HelperQuietReportDecisionV1Schema, LeveledSettingDecisionSourceV1Schema, MANAGED_DEFAULT_SOURCES_V1,
  SessionMessageCollectDecisionV1Schema, UsageLimitRecoveryPreferenceDecisionV1Schema,
} from '../../teams/managedDefaults.js';

/** Values and sources admitted when a Session was created. */
export type SessionStartSettingsV1 = Record<string, SessionStartSettingV1>;
/** Named, so that larger schemas refer to one entry instead of writing it out. */
export type SessionStartSettingV1 = {
  value: JsonValue;
  source: z.infer<typeof LeveledSettingDecisionSourceV1Schema>;
  fixed?: true;
  usageLimitRecoveryDecision?: z.infer<typeof UsageLimitRecoveryPreferenceDecisionV1Schema>;
  agent?: {
    identity: PluginContributionIdentityV1;
    fieldId: string;
    decision: z.infer<typeof PluginLeveledSettingDecisionV1Schema>;
  };
};
export const SessionStartSettingV1Schema = lazyZodSchema(() => z.strictObject({
  value: StrictJsonValueSchema,
  source: LeveledSettingDecisionSourceV1Schema,
  fixed: z.optional(z.literal(true)),
  usageLimitRecoveryDecision: z.optional(UsageLimitRecoveryPreferenceDecisionV1Schema),
  agent: z.optional(z.strictObject({
    identity: asProtocolZod(PluginContributionIdentityV1Schema),
    fieldId: z.string(),
    decision: PluginLeveledSettingDecisionV1Schema,
  })),
}));

export const SessionStartSettingsV1Schema: z.ZodMiniType<SessionStartSettingsV1> = lazyZodSchema(() =>
  z.record(z.string().check(z.minLength(1)), SessionStartSettingV1Schema));

/** Private Session settings that have already been selected at admission. */
export const AdmittedSessionBirthSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
  quietReport: z.optional(HelperQuietReportDecisionV1Schema),
  sessionMessageCollect: z.optional(z.nullable(SessionMessageCollectDecisionV1Schema)),
}));
export type AdmittedSessionBirthSettingsV1 = z.infer<typeof AdmittedSessionBirthSettingsV1Schema>;

/** Owner metadata for the selected Agent's leveled Account settings at birth. */
export const AdmittedAgentAccountSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agent: asProtocolZod(PluginContributionIdentityV1Schema),
  decisions: z.record(z.string(), z.strictObject({
    decision: PluginLeveledSettingDecisionV1Schema,
    value: StrictJsonValueSchema,
  })),
}));
export type AdmittedAgentAccountSettingsV1 = z.infer<typeof AdmittedAgentAccountSettingsV1Schema>;

/** Record each eligible Agent's choices alongside the other admitted start settings. */
export function retainAgentAccountStartSettingsV1(
  startSettings: SessionStartSettingsV1 | undefined,
  admitted: AdmittedAgentAccountSettingsV1 | readonly AdmittedAgentAccountSettingsV1[] | undefined,
): SessionStartSettingsV1 | undefined {
  if (!admitted) return startSettings;
  const agents: readonly AdmittedAgentAccountSettingsV1[] = 'agent' in admitted ? [admitted] : admitted;
  if (agents.length === 0) return startSettings;
  const settings = { ...startSettings };
  for (const { agent, decisions } of agents) {
    for (const [fieldId, { decision, value }] of Object.entries(decisions)) {
      const key = JSON.stringify([agent.pluginId, agent.localId, fieldId]);
      settings[key] = { value, source: decision.source, ...(decision.lock ? { fixed: true } : {}),
        agent: { identity: agent, fieldId, decision } };
    }
  }
  return settings;
}

/** Recover one Agent's decisions from the retained start record. */
export function readAgentAccountStartSettingsV1(
  work: unknown,
  selectedAgent?: PluginContributionIdentityV1,
): AdmittedAgentAccountSettingsV1 | undefined {
  if (typeof work !== 'object' || work === null || !('sessionStartSettingsV1' in work)) return undefined;
  const parsed = SessionStartSettingsV1Schema.safeParse(work.sessionStartSettingsV1);
  if (!parsed.success) return undefined;
  const choices = Object.values(parsed.data).flatMap(({ agent, value }) =>
    agent ? [{ ...agent, value }] : []);
  const identity = selectedAgent ?? choices[0]?.identity;
  if (!identity) return undefined;
  const key = buildQualifiedPluginContributionKey(identity);
  const matching = choices.filter(choice => buildQualifiedPluginContributionKey(choice.identity) === key);
  // A marker from before target retention can recover an unambiguous record.
  if (!matching.length || (!selectedAgent && matching.length !== choices.length)) return undefined;
  return { v: 1, agent: identity, decisions: Object.fromEntries(matching.map(({ fieldId, decision, value }) =>
    [fieldId, { decision, value }])) };
}

export type ReadAgentAccountSettingChoicesV1 = () => Promise<Readonly<{
  choices?: Readonly<Record<string, JsonValue>>;
  failure?: ActionExecuteFailure;
}>>;

/** Settle the selected declaration's fields before handing the start to its runtime. */
export async function resolveAdmittedAgentAccountSettingsV1(input: Readonly<{
  agent: PluginContributionIdentityV1;
  fields: readonly (Parameters<typeof projectPluginLeveledSettingDescriptorV1>[0] & Readonly<{ id: string; qualifiedId: string }>)[];
  managed: ManagedSessionDefaultsContext;
  nearer?: readonly LeveledSettingNearerLayerV1[];
  compile: Parameters<typeof projectPluginLeveledSettingDescriptorV1>[1];
  readMember?: ReadAgentAccountSettingChoicesV1;
  admissionFailure?: ActionExecuteFailure;
}>): Promise<AdmittedAgentAccountSettingsV1 | undefined> {
  const { fields, managed, nearer, readMember } = input;
  const decisions = (await Promise.all(fields.map(async field => {
    const descriptor = projectPluginLeveledSettingDescriptorV1(field, input.compile);
    if (!descriptor || descriptor.scope !== 'agent') return [];
    const choice = { ...managed, memberDefaults: null, id: field.qualifiedId, descriptor, nearer };
    const decision = input.admissionFailure
      ? { status: 'unavailable' as const, source: 'member' as const, groupConflict: false, lock: null, failure: input.admissionFailure }
      : readMember ? await resolveLeveledSettingV1({ ...choice, readMember }) : resolveLeveledSettingV1(choice);
    const admitted = readLeveledSettingStartValueV1(decision, descriptor.defaultValue);
    if (!admitted.ok) throw createLeveledSettingStartErrorV1(admitted.issue, field.qualifiedId);
    const retained = decision.status === 'unavailable'
      ? { ...decision, failure: ActionExecuteFailureSchema.parse(decision.failure) }
      : decision;
    return [[field.id, { decision: retained, value: admitted.value ?? null }] as const];
  }))).flat();
  return decisions.length ? { v: 1, agent: input.agent, decisions: Object.fromEntries(decisions) } : undefined;
}

type LeveledChoices = NonNullable<LeveledSettingNearerLayerV1['settings']>;

function retainBundledChoices(choices: LeveledChoices | undefined): LeveledChoices | undefined {
    return choices && Object.fromEntries(Object.entries(choices).filter(([id]) => isLeveledSettingIdV1(id)));
}

function retainBundledDefaults<T extends Readonly<{ settings?: LeveledChoices }> | null | undefined>(defaults: T): T;
function retainBundledDefaults(defaults: Readonly<{ settings?: LeveledChoices }> | null | undefined) {
    return defaults?.settings ? { ...defaults, settings: retainBundledChoices(defaults.settings) } : defaults;
}

/** Preserve existing built-in start choices while leaving raw contributed cells with the requester. */
export function projectBorrowedAgentAccountSettingsContext(context: ManagedSessionDefaultsContext): ManagedSessionDefaultsContext {
    const { teamDefaults, policyDefaults } = context;
    return {
        ...context,
        memberDefaults: retainBundledDefaults(context.memberDefaults),
        personalProjectDefaults: retainBundledDefaults(context.personalProjectDefaults),
        projectDefaults: retainBundledDefaults(context.projectDefaults),
        homeDefaults: retainBundledDefaults(context.homeDefaults),
        teamDefaults: teamDefaults && {
            team: { ...retainBundledDefaults(teamDefaults.team), fixedSettings: retainBundledChoices(teamDefaults.team.fixedSettings) },
            groups: Object.fromEntries(Object.entries(teamDefaults.groups).map(([id, group]) => [id, retainBundledDefaults(group)])),
        },
        policyDefaults: policyDefaults && { ...policyDefaults, values: retainBundledDefaults(policyDefaults.values) },
    };
}

const StartSourceV1Schema = lazyZodSchema(() => z.enum([...MANAGED_DEFAULT_SOURCES_V1, 'composer', 'row', 'account']));

/** Sources of the birth choices in the Session's creation correspondence. */
export const SessionStartProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.optional(z.string()),
  profileRevision: z.optional(LaunchProfileRevisionV1Schema),
  target: StartSourceV1Schema,
  model: z.optional(StartSourceV1Schema),
  permission: z.optional(StartSourceV1Schema),
  approval: z.optional(StartSourceV1Schema),
  placement: z.optional(StartSourceV1Schema),
  directory: z.optional(StartSourceV1Schema),
  configuration: z.optional(StartSourceV1Schema),
  base: z.optional(z.enum(['composer', 'predecessor', 'project'])),
}));
export type SessionStartProvenanceV1 = z.infer<typeof SessionStartProvenanceV1Schema>;

export function projectSessionStartProvenanceForMachineVersionV1(
  provenance: SessionStartProvenanceV1,
  protocolVersion: 1 | 2 | undefined,
): SessionStartProvenanceV1 | undefined {
  if (protocolVersion === undefined) return undefined;
  const { base: _base, ...machineProvenance } = provenance;
  if (protocolVersion === 2) return machineProvenance;
  const { profileRevision: _revision, ...original } = machineProvenance;
  return original;
}

/** Where the composer got the already selected values it is submitting. */
export type SessionStartComposerSourcesV1 = Readonly<Pick<SessionStartProvenanceV1, 'target'>
  & Required<Pick<SessionStartProvenanceV1, 'model' | 'permission' | 'directory'>>>;
