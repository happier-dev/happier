import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { LaunchProfileRevisionV1Schema } from '../../profiles/launchProfileRevisionV1.js';
import { StrictJsonValueSchema, type JsonValue } from '../../json/strictJsonValue.js';
import {
  HelperQuietReportDecisionV1Schema, LeveledSettingDecisionSourceV1Schema, MANAGED_DEFAULT_SOURCES_V1,
  SessionMessageCollectDecisionV1Schema,
} from '../../teams/managedDefaults.js';

/** Values and sources admitted when a Session was created. */
export type SessionStartSettingsV1 = Record<string, {
  value: JsonValue;
  source: z.infer<typeof LeveledSettingDecisionSourceV1Schema>;
  fixed?: true;
}>;
export const SessionStartSettingsV1Schema: z.ZodMiniType<SessionStartSettingsV1> = lazyZodSchema(() =>
  z.record(z.string().check(z.minLength(1)), z.strictObject({
    value: StrictJsonValueSchema,
    source: LeveledSettingDecisionSourceV1Schema,
    fixed: z.optional(z.literal(true)),
  })));

/** Private Session settings that have already been selected at admission. */
export const AdmittedSessionBirthSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
  quietReport: z.optional(HelperQuietReportDecisionV1Schema),
  sessionMessageCollect: z.optional(z.nullable(SessionMessageCollectDecisionV1Schema)),
}));
export type AdmittedSessionBirthSettingsV1 = z.infer<typeof AdmittedSessionBirthSettingsV1Schema>;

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
