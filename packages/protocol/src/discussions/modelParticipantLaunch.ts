import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { normalizeSessionCreationLaunchIdentityV1 } from '../sessions/creation/sessionCreationCorrespondenceV1.js';
import { DiscussionIdSchema } from './references.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { readAuthoredSessionModelSelection } from '../teams/credentials/sessionBindingIntentV1.js';
import type { SessionSpawnNewInputV2 } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { SessionSpawnNewSelectionV2Schema } from '../sessions/creation/sessionSpawnNewSelectionV2.js';

export const DiscussionModelParticipantLaunchV1Schema = lazyZodSchema(() => SessionSpawnNewSelectionV2Schema);
export type DiscussionModelParticipantLaunchV1 = z.infer<typeof DiscussionModelParticipantLaunchV1Schema>;

export const DiscussionModelParticipantDisplayV1Schema = lazyZodSchema(() => z.strictObject({
  agentIdentity: asProtocolZod(PluginContributionIdentityV1Schema),
  modelId: z.optional(z.string()),
  name: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type DiscussionModelParticipantDisplayV1 = z.infer<typeof DiscussionModelParticipantDisplayV1Schema>;

/** A saved Crew row is opened by Session Start, using the inviter's Account. */
export const DiscussionCrewParticipantLaunchV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('crew_member'),
  crewId: DiscussionIdSchema,
  crewRowId: DiscussionIdSchema,
  display: z.strictObject({
    ...DiscussionModelParticipantDisplayV1Schema.shape,
    name: z.string().check(z.trim(), z.minLength(1)),
  }),
}));
export type DiscussionCrewParticipantLaunchV1 = z.infer<typeof DiscussionCrewParticipantLaunchV1Schema>;

export const DiscussionReservedParticipantLaunchV1Schema = lazyZodSchema(() => z.union([
  DiscussionModelParticipantLaunchV1Schema, DiscussionCrewParticipantLaunchV1Schema,
]));
export type DiscussionReservedParticipantLaunchV1 = z.infer<typeof DiscussionReservedParticipantLaunchV1Schema>;

export function isDiscussionCrewParticipantLaunch(
  launch: unknown,
): launch is DiscussionCrewParticipantLaunchV1 {
  return typeof launch === 'object' && launch !== null && 'kind' in launch && launch.kind === 'crew_member';
}

/** The shared roster names the executable contribution and selected model. */
export function projectDiscussionModelParticipantDisplayV1(launch: DiscussionReservedParticipantLaunchV1): DiscussionModelParticipantDisplayV1 {
  if (isDiscussionCrewParticipantLaunch(launch)) return launch.display;
  const modelId = readAuthoredSessionModelSelection(launch)?.ref.modelId ?? launch.configuration?.model.value ?? undefined;
  return { agentIdentity: launch.agentTarget.identity, ...(modelId === undefined ? {} : { modelId }) };
}

/** The current Home scopes identity. Local Home aliases and display titles can vary at birth. */
export function modelParticipantLaunchesEqual(stored: unknown, launch: DiscussionReservedParticipantLaunchV1): boolean {
  const parsed = DiscussionReservedParticipantLaunchV1Schema.safeParse(stored);
  if (!parsed.success) return false;
  if (isDiscussionCrewParticipantLaunch(launch)) {
    return isDiscussionCrewParticipantLaunch(parsed.data)
      && parsed.data.crewId === launch.crewId && parsed.data.crewRowId === launch.crewRowId;
  }
  if (isDiscussionCrewParticipantLaunch(parsed.data)) return false;
  const identity = ({ title: _displayTitle, ...value }: DiscussionModelParticipantLaunchV1) => createCanonicalJsonSigningInput({ ...value,
    executionTarget: { ...value.executionTarget, serverId: null },
    ...normalizeSessionCreationLaunchIdentityV1(value) });
  return identity(parsed.data) === identity(launch);
}

/** Project the actual admitted ordinary input; no consumer copies selection keys. */
export function projectDiscussionModelParticipantLaunchV1(input: SessionSpawnNewInputV2): DiscussionModelParticipantLaunchV1 {
  return DiscussionModelParticipantLaunchV1Schema.parse(Object.fromEntries(Object.entries(input)
    .filter(([key]) => Object.hasOwn(DiscussionModelParticipantLaunchV1Schema.shape, key))));
}
