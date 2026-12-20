import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { normalizeSessionCreationSelectionIdentityV1 } from '../sessions/creation/sessionCreationCorrespondenceV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { SessionSpawnNewInputV2 } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { SessionSpawnNewSelectionV2Schema } from '../sessions/creation/sessionSpawnNewSelectionV2.js';

export const DiscussionModelParticipantLaunchV1Schema = lazyZodSchema(() => SessionSpawnNewSelectionV2Schema);
export type DiscussionModelParticipantLaunchV1 = z.infer<typeof DiscussionModelParticipantLaunchV1Schema>;

/** The current Home scopes identity. Local Home aliases and display titles can vary at birth. */
export function modelParticipantLaunchesEqual(stored: unknown, launch: DiscussionModelParticipantLaunchV1): boolean {
  const parsed = DiscussionModelParticipantLaunchV1Schema.safeParse(stored);
  const identity = ({ title: _displayTitle, ...value }: DiscussionModelParticipantLaunchV1) => createCanonicalJsonSigningInput({ ...value,
    executionTarget: { ...value.executionTarget, serverId: null },
    // The ordinary Start projector supplies an empty override when every setting is inherited.
    codingPromptBehaviorOverrides: value.codingPromptBehaviorOverrides ?? {},
    ...normalizeSessionCreationSelectionIdentityV1(value) });
  return parsed.success && identity(parsed.data) === identity(launch);
}

/** Project the actual admitted ordinary input; no consumer copies selection keys. */
export function projectDiscussionModelParticipantLaunchV1(input: SessionSpawnNewInputV2): DiscussionModelParticipantLaunchV1 {
  return DiscussionModelParticipantLaunchV1Schema.parse(Object.fromEntries(Object.entries(input)
    .filter(([key]) => Object.hasOwn(DiscussionModelParticipantLaunchV1Schema.shape, key))));
}
