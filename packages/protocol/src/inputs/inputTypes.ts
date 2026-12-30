import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey,
  type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { HostedWorkerSecretConsentV1Schema } from '../account/settings/savedSecretResourceContentSchemaV1.js';

export const HostInputTypeReferenceV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ hostType: z.literal('usageQuery'), field: z.optional(z.enum(['period', 'session'])) }),
  z.strictObject({ hostType: z.literal('machine'), field: z.optional(z.literal('machineId')) }),
  z.strictObject({ hostType: z.enum(['session', 'workspace', 'agentParticipant', 'savedSecretReference', 'homeId', 'savedHealthSourceId']) }),
  /** A pin of one of the person's saved secrets they let their Home read for exactly this consent; its field reads its own choices. */
  z.strictObject({ hostType: z.literal('hostedWorkerSecret'), consent: HostedWorkerSecretConsentV1Schema }),
]));
export type HostInputTypeReferenceV1 = z.infer<typeof HostInputTypeReferenceV1Schema>;
export const InputTypeReferenceV1Schema = lazyZodSchema(() => z.union([HostInputTypeReferenceV1Schema, asProtocolZod(PluginContributionIdentityV1Schema)]));
export type InputTypeReferenceV1 = z.infer<typeof InputTypeReferenceV1Schema>;

/** Exact Session operands use ids; scoped Session input types retain their qualified addresses. */
export const SESSION_ID_INPUT_OPTIONS_SOURCE_ID = 'sessions.ids';
/** What the Session sources call a Session with neither a title nor a folder; the App says it in the person's language. */
export const UNTITLED_SESSION_OPTION_LABEL = 'Untitled session';
/** The host option source a widget, Workflow or Action field names to pick one Environment whose telemetry is on. */
export const DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1 = 'deployments.environments.telemetry' as const;
export const REVIEW_REPOSITORY_TRANSCRIPT_ENGINES_OPTIONS_SOURCE_ID_V1 = 'review.engines.repository_transcript' as const;
/** Existing execution Runs by id, read from each Machine's own Run list (the Runs screen's read). */
export const EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID = 'execution.runs.ids';
export const EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID = 'execution.backends.enabled';

/** A type selects its declared Resource; it is never an executable callback id. */
export function inputTypeOptionsSourceId(type: InputTypeReferenceV1): string {
  if ('hostType' in type) {
    if (type.hostType === 'session') return 'sessions';
    return `host-input:${type.hostType}${'field' in type && type.field ? `:${type.field}` : ''}`;
  }
  return `plugin-input:${buildQualifiedPluginContributionKey(type)}`;
}

/** These host inventories belong to the form's Home, even when the Action runs on a Machine. */
export function accountInputTypeOptionsSourceId(type: InputTypeReferenceV1 | undefined): string | undefined {
  if (type && 'hostType' in type && (type.hostType === 'homeId' || type.hostType === 'savedHealthSourceId'
    || (type.hostType === 'machine' && type.field === 'machineId'))) {
    return inputTypeOptionsSourceId(type);
  }
  return undefined;
}

export function parseInputTypeOptionsSourceId(value: string): InputTypeReferenceV1 | null {
  if (value === 'host-input:usageQuery') return { hostType: 'usageQuery' };
  if (value === 'host-input:usageQuery:period') return { hostType: 'usageQuery', field: 'period' };
  if (value === 'host-input:usageQuery:session') return { hostType: 'usageQuery', field: 'session' };
  if (value === 'host-input:workspace') return { hostType: 'workspace' };
  if (value === 'host-input:machine') return { hostType: 'machine' };
  if (value === 'host-input:machine:machineId') return { hostType: 'machine', field: 'machineId' };
  if (value === 'host-input:agentParticipant') return { hostType: 'agentParticipant' };
  if (value === 'host-input:savedSecretReference') return { hostType: 'savedSecretReference' };
  if (value === 'host-input:homeId') return { hostType: 'homeId' };
  if (value === 'host-input:savedHealthSourceId') return { hostType: 'savedHealthSourceId' };
  return value.startsWith('plugin-input:')
    ? parseQualifiedPluginContributionKey(value.slice('plugin-input:'.length)) : null;
}
