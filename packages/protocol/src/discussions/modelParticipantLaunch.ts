import { z } from '../zodRuntimePolicy.js';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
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

const DiscussionParticipantNameV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const DiscussionModelParticipantDisplayV1Schema = lazyZodSchema(() => z.strictObject({
  agentIdentity: asProtocolZod(PluginContributionIdentityV1Schema),
  modelId: z.optional(z.string()),
  name: z.optional(DiscussionParticipantNameV1Schema),
}));
export type DiscussionModelParticipantDisplayV1 = z.infer<typeof DiscussionModelParticipantDisplayV1Schema>;

/** A saved Crew row is opened by Session Start, using the inviter's Account. */
export const DiscussionCrewParticipantLaunchV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('crew_member'),
  crewId: DiscussionIdSchema,
  crewRowId: DiscussionIdSchema,
  display: z.strictObject({
    ...DiscussionModelParticipantDisplayV1Schema.shape,
    name: DiscussionParticipantNameV1Schema,
  }),
}));
export type DiscussionCrewParticipantLaunchV1 = z.infer<typeof DiscussionCrewParticipantLaunchV1Schema>;

export const DiscussionReservedParticipantLaunchV1Schema = lazyZodSchema(() => z.union([
  DiscussionModelParticipantLaunchV1Schema, DiscussionCrewParticipantLaunchV1Schema,
]));
export type DiscussionReservedParticipantLaunchV1 = z.infer<typeof DiscussionReservedParticipantLaunchV1Schema>;

const DiscussionParticipantLaunchDigestV1Schema = lazyZodSchema(() =>
  z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)));

const DiscussionParticipantNameEnvelopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: DiscussionParticipantNameV1Schema }),
  z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) }),
]));

/** The Home stores a launch this Account sealed and a name this Discussion can read. */
export const DiscussionSealedParticipantLaunchV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('sealed'),
  agentIdentity: DiscussionModelParticipantDisplayV1Schema.shape.agentIdentity,
  modelId: DiscussionModelParticipantDisplayV1Schema.shape.modelId,
  launch: z.string().check(z.minLength(1)),
  name: z.optional(DiscussionParticipantNameEnvelopeV1Schema),
  tag: DiscussionParticipantLaunchDigestV1Schema,
  crewInvitation: z.optional(z.literal(true)),
}));
export type DiscussionSealedParticipantLaunchV1 = z.infer<typeof DiscussionSealedParticipantLaunchV1Schema>;

export const DiscussionStoredParticipantLaunchV1Schema = lazyZodSchema(() => z.union([
  DiscussionReservedParticipantLaunchV1Schema, DiscussionSealedParticipantLaunchV1Schema,
]));
export type DiscussionStoredParticipantLaunchV1 = z.infer<typeof DiscussionStoredParticipantLaunchV1Schema>;

export const DiscussionParticipantLaunchPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema,
  participantSlotId: DiscussionIdSchema,
  launch: DiscussionReservedParticipantLaunchV1Schema,
  salt: DiscussionParticipantLaunchDigestV1Schema,
}));
export const DiscussionParticipantNamePayloadV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema,
  participantSlotId: DiscussionIdSchema,
  name: DiscussionParticipantNameV1Schema,
}));

/** Private sideband for the Account client and its encrypted Machine RPC. */
export const DiscussionParticipantLaunchReservationV1Schema = lazyZodSchema(() => z.strictObject({
  launch: DiscussionReservedParticipantLaunchV1Schema,
  reserved: DiscussionSealedParticipantLaunchV1Schema,
  salt: DiscussionParticipantLaunchDigestV1Schema,
}));
export type DiscussionParticipantLaunchReservationV1 = z.infer<typeof DiscussionParticipantLaunchReservationV1Schema>;

export function isDiscussionSealedParticipantLaunch(launch: unknown): launch is DiscussionSealedParticipantLaunchV1 {
  return typeof launch === 'object' && launch !== null && 'kind' in launch && launch.kind === 'sealed';
}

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

export function createDiscussionParticipantLaunchSaltV1(): string {
  return encodeBase64(tweetnacl.randomBytes(32), 'base64url');
}

export function discussionParticipantLaunchTagV1(launch: DiscussionReservedParticipantLaunchV1, salt: string): string {
  const identity = isDiscussionCrewParticipantLaunch(launch) ? launch : {
    ...launch,
    executionTarget: { ...launch.executionTarget, serverId: null },
    ...normalizeSessionCreationLaunchIdentityV1(launch),
  };
  return computeCanonicalDomainSeparatedDigest('happier.discussion.participant-launch.v1', [
    decodeBase64(DiscussionParticipantLaunchDigestV1Schema.parse(salt), 'base64url'),
    createCanonicalJsonSigningInput(identity),
  ]);
}

export function matchesDiscussionParticipantLaunchReservationV1(
  reservation: DiscussionParticipantLaunchReservationV1,
  actualLaunch: DiscussionReservedParticipantLaunchV1,
): boolean {
  const { agentIdentity, modelId } = projectDiscussionModelParticipantDisplayV1(actualLaunch);
  return reservation.reserved.tag === discussionParticipantLaunchTagV1(actualLaunch, reservation.salt)
    && buildQualifiedPluginContributionKey(reservation.reserved.agentIdentity) === buildQualifiedPluginContributionKey(agentIdentity)
    && reservation.reserved.modelId === modelId
    && (reservation.reserved.crewInvitation === true) === isDiscussionCrewParticipantLaunch(actualLaunch);
}

/** The current Home scopes identity. Local Home aliases and display titles can vary at birth. */
export function modelParticipantLaunchesEqual(stored: unknown, launch: DiscussionStoredParticipantLaunchV1): boolean {
  const parsed = DiscussionStoredParticipantLaunchV1Schema.safeParse(stored);
  if (!parsed.success) return false;
  if (isDiscussionSealedParticipantLaunch(launch)) {
    return isDiscussionSealedParticipantLaunch(parsed.data)
      && parsed.data.tag === launch.tag
      && buildQualifiedPluginContributionKey(parsed.data.agentIdentity) === buildQualifiedPluginContributionKey(launch.agentIdentity)
      && parsed.data.modelId === launch.modelId;
  }
  if (isDiscussionSealedParticipantLaunch(parsed.data)) return false;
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
