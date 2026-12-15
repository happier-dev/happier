import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../bots/templates/botTemplateActionIdsV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { AiLaunchProfileSourceV1 } from './read.js';

export const ProfileRowRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

/**
 * Which saved version of a launch Profile a start was shown: its private row and, for a published
 * Profile, its document. Only a built-in Profile has neither (an unconverted catalog is never read
 * for a start), and it is identified by its fixed edit time. Never carries Profile content.
 */
export const LaunchProfileRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  record: z.optional(ProfileRowRevisionV1Schema),
  artifact: z.optional(ArtifactRevisionV1Schema),
  updatedAt: z.optional(z.number().check(z.nonnegative())),
}));
export type LaunchProfileRevisionV1 = z.infer<typeof LaunchProfileRevisionV1Schema>;

export function readLaunchProfileRevisionV1(
  profile: Pick<AiLaunchProfileSourceV1, 'profileRecordRevision' | 'revision'> & Readonly<{ updatedAt: number }>,
): LaunchProfileRevisionV1 {
  if (profile.profileRecordRevision === undefined && profile.revision === undefined) return { updatedAt: profile.updatedAt };
  return {
    ...(profile.profileRecordRevision === undefined ? {} : { record: profile.profileRecordRevision }),
    ...(profile.revision === undefined ? {} : { artifact: profile.revision }),
  };
}

/** The Profile an approval request showed; its start runs only that saved version. */
export const ApprovedLaunchProfileV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.string().check(z.minLength(1)),
  revision: LaunchProfileRevisionV1Schema,
}));
export type ApprovedLaunchProfileV1 = z.infer<typeof ApprovedLaunchProfileV1Schema>;

function readField(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

/** The launch Profile named by an Action that starts one Session from its own input. */
export function readStartLaunchProfileIdV1(actionId: string, input: unknown): string | undefined {
  const start = actionId === 'session.spawn_new' ? input
    : actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 ? readField(input, 'creation')
      : actionId === 'discussion.invite' ? readField(readField(input, 'participant'), 'launch') : undefined;
  const profileId = readField(start, 'profileId');
  return typeof profileId === 'string' ? profileId : undefined;
}
