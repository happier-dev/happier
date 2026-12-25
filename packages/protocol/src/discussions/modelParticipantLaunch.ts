import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { normalizeSessionCreationLaunchIdentityV1 } from '../sessions/creation/sessionCreationCorrespondenceV1.js';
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
}));
export type DiscussionModelParticipantDisplayV1 = z.infer<typeof DiscussionModelParticipantDisplayV1Schema>;

/** The shared roster names the executable contribution and selected model. */
export function projectDiscussionModelParticipantDisplayV1(launch: DiscussionModelParticipantLaunchV1): DiscussionModelParticipantDisplayV1 {
  const modelId = readAuthoredSessionModelSelection(launch)?.ref.modelId ?? launch.configuration?.model.value ?? undefined;
  return { agentIdentity: launch.agentTarget.identity, ...(modelId === undefined ? {} : { modelId }) };
}

/** The current Home scopes identity. Local Home aliases and display titles can vary at birth. */
export function modelParticipantLaunchesEqual(stored: unknown, launch: DiscussionModelParticipantLaunchV1): boolean {
  const parsed = DiscussionModelParticipantLaunchV1Schema.safeParse(stored);
  const identity = ({ title: _displayTitle, ...value }: DiscussionModelParticipantLaunchV1) => createCanonicalJsonSigningInput({ ...value,
    executionTarget: { ...value.executionTarget, serverId: null },
    ...normalizeSessionCreationLaunchIdentityV1(value) });
  return parsed.success && identity(parsed.data) === identity(launch);
}

/** Project the actual admitted ordinary input; no consumer copies selection keys. */
export function projectDiscussionModelParticipantLaunchV1(input: SessionSpawnNewInputV2): DiscussionModelParticipantLaunchV1 {
  return DiscussionModelParticipantLaunchV1Schema.parse(Object.fromEntries(Object.entries(input)
    .filter(([key]) => Object.hasOwn(DiscussionModelParticipantLaunchV1Schema.shape, key))));
}
