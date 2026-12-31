import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import { isDiscussionInviteActionIdV1 } from '../discussions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isDiscussionCrewParticipantLaunch } from '../discussions/modelParticipantLaunch.js';
import { SessionSpawnNewInputV2BaseSchema, type SessionSpawnNewInputV2 } from '../sessions/creation/sessionSpawnNewInputV2.js';
import type { SessionSpawnNewSelectionV2 } from '../sessions/creation/sessionSpawnNewSelectionV2.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../bots/templates/botTemplateActionIdsV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { isBuiltInAiLaunchProfileV1, type AiLaunchProfile } from './read.js';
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

/** A restricted launch projection can carry the Preset ID without its source revision. */
export function readOpenedLaunchProfileRevisionV1(profile: AiLaunchProfile): LaunchProfileRevisionV1 | undefined {
  if (profile.profileRecordRevision === undefined && profile.revision === undefined && !isBuiltInAiLaunchProfileV1(profile)) return;
  return readLaunchProfileRevisionV1(profile);
}

// The resolved start contributes these fields. The participant slot already owns
// the authored directory and Home target and identifies the Session at birth.
const DiscussionResolvedProfileStartV1Schema = lazyZodSchema(() => z.strictObject(z.pick(SessionSpawnNewInputV2BaseSchema, {
  agentTarget: true,
  modelSelection: true,
  configuration: true,
  permissionMode: true,
  approvalProfileId: true,
  capabilitySelection: true,
  transcriptStorage: true,
  sessionPlacement: true,
  initialToolCalls: true,
  codingPromptBehaviorOverrides: true,
  connectedServices: true,
  teamCredentialBindings: true,
  roleId: true,
}).shape));

const DiscussionProfileSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  start: DiscussionResolvedProfileStartV1Schema,
}));
type DiscussionProfileSelectionV1 = z.infer<typeof DiscussionProfileSelectionV1Schema>;

export function projectDiscussionProfileSelectionV1(input: SessionSpawnNewInputV2): DiscussionProfileSelectionV1 {
  const shape = DiscussionResolvedProfileStartV1Schema.shape;
  return { start: DiscussionResolvedProfileStartV1Schema.parse(Object.fromEntries(
    Object.entries(input).filter(([key, value]) => value !== undefined && Object.hasOwn(shape, key)),
  )) };
}

export function applyDiscussionProfileSelectionV1(launch: Partial<SessionSpawnNewSelectionV2>, selection: DiscussionProfileSelectionV1) {
  const { start } = selection;
  const shape = DiscussionResolvedProfileStartV1Schema.shape;
  // Absence is part of the accepted start. Remove every authored field the
  // resolver owns before installing that result.
  return { ...Object.fromEntries(Object.entries(launch).filter(([key]) => !Object.hasOwn(shape, key))), ...start };
}

export const ApprovedLaunchProfileReceiptV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.string().check(z.minLength(1)),
  revision: LaunchProfileRevisionV1Schema,
}));

/** The Profile an approval request showed; its start runs only that saved version. */
export const ApprovedLaunchProfileV1Schema = lazyZodSchema(() => z.strictObject({
  ...ApprovedLaunchProfileReceiptV1Schema.shape,
  /** A nested start's derived choices were admitted by its parent before approval. */
  nested: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('copy') }),
    z.strictObject({ kind: z.literal('discussion'), selection: DiscussionProfileSelectionV1Schema }),
  ])),
}));
export type ApprovedLaunchProfileV1 = z.infer<typeof ApprovedLaunchProfileV1Schema>;

export function projectApprovedLaunchProfileReceiptV1({ profileId, revision }: ApprovedLaunchProfileV1):
  z.infer<typeof ApprovedLaunchProfileReceiptV1Schema> {
  return { profileId, revision };
}

type SessionStartOperandV1 = Readonly<{
  input: Readonly<Record<string, unknown>>;
  withInput(input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>;
}>;

// Invited Roles, Presets and Crew members all begin with permission to read and answer.
export const DISCUSSION_INVITED_SESSION_PERMISSION_MODE_V1 = 'read-only';

/** The one Session launch operand authored by this Action. */
export function readSessionStartOperandV1(actionId: string, input: unknown): SessionStartOperandV1 | undefined {
  const action = readRecord(input);
  if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) return { input: action, withInput: selection => selection };
  if (actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) {
    return { input: readRecord(action.creation), withInput: creation => ({ ...action, creation }) };
  }
  if (isDiscussionInviteActionIdV1(actionId)) {
    const participant = readRecord(action.participant);
    if (participant.kind === 'model') {
      const launch = readRecord(participant.launch);
      if (isDiscussionCrewParticipantLaunch(launch)) return undefined;
      return { input: launch, withInput: launch => ({ ...action, participant: { ...participant, launch } }) };
    }
    if (participant.kind === 'agent') {
      const choice = readRecord(participant.choice);
      return {
        input: { ...readRecord(participant.placement), permissionMode: DISCUSSION_INVITED_SESSION_PERMISSION_MODE_V1,
          ...(choice.kind === 'preset' ? { profileId: choice.presetId } : { roleId: choice.roleId }) },
        withInput: launch => ({ ...action, participant: { kind: 'model', participantSlotId: participant.participantSlotId, launch } }),
      };
    }
  }
  return undefined;
}

export function readNestedSessionStartKindV1(actionId: string): NonNullable<ApprovedLaunchProfileV1['nested']>['kind'] | undefined {
  if (actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) return 'copy';
  if (isDiscussionInviteActionIdV1(actionId)) return 'discussion';
  return undefined;
}

export function readStartLaunchProfileIdV1(actionId: string, input: unknown): string | undefined {
  const profileId = readSessionStartOperandV1(actionId, input)?.input.profileId;
  return typeof profileId === 'string' ? profileId : undefined;
}
