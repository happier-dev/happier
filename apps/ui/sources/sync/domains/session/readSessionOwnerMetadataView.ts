import { type Metadata } from '@happier-dev/session-core/state';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { SessionOwnerMetadataV1Schema, type SessionOwnerMetadataEnvelopeV1, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readRestrictedSpawnConnectedServiceSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

export type SessionOwnerMetadataAuthority = Readonly<{
  accountMode?: AccountEncryptionCurrentnessResponse['mode'];
  credentials: AuthCredentials;
  accountCurrentness?: AccountEncryptionIdentity;
}>;

/** In-memory provenance travels with the Session/list projection, never with wire or warm-cache data. */
export const SESSION_OWNER_METADATA_PROJECTION = Symbol('sessionOwnerMetadataProjection');
export type SessionOwnerMetadataProjection = Readonly<{
  kind: 'owner';
  ownerMetadataEnvelope: SessionOwnerMetadataEnvelopeV1;
  ownerMetadata: SessionOwnerMetadataV1;
  /** Present only after shared content and this owner view were admitted together. */
  ownerMetadataView?: Metadata;
  sharedMetadataSignature?: string;
  composerOptionsInput?: ComposerOptionsInputV1;
  admittedMetadataVersion?: number;
  accountEncryptionIdentity?: AccountEncryptionIdentity;
  isCurrentAuthority?: (input: SessionOwnerMetadataAuthority) => boolean;
  canReuse?: (input: SessionOwnerMetadataAuthority & Readonly<{
    ownerMetadataEnvelope: unknown;
  }>) => boolean;
}>;

/** What this person's own device sealed about an encrypted Session: the computer it runs on, the accounts it was lent and the secrets it was sent. */
export function readAccountSealedSessionStart({ sessionId, start }: Readonly<{
  sessionId: string;
  start?: SessionOwnerMetadataProjection | null;
}>) {
  if (start?.ownerMetadataEnvelope.t !== 'encrypted' || start.ownerMetadata.sessionId !== sessionId) return null;
  const named = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: start.ownerMetadata.connectedServices?.connectedServices });
  const machineId = start.ownerMetadata.workspace?.machineId;
  const { scopedInstallation, sentSecrets } = start.ownerMetadata;
  const onGuestComputer = !!machineId && (scopedInstallation?.machineId === machineId || sentSecrets?.machineId === machineId);
  return { named: [...(named ?? []).map(({ credential }) => credential), ...start.ownerMetadata.sentSecrets?.connectedAccounts ?? []],
    machineId, sentSecrets, onGuestComputer };
}

type SessionOwnerMetadataViewInput = Readonly<{
  metadataLayoutVersion?: number;
  metadata?: unknown;
  ownerMetadataView?: unknown;
}>;

/**
 * Whether this device can currently read a session's owner metadata view, and
 * — when it cannot — why.
 *
 * The two unreadable causes have opposite lifetimes and opposite remedies.
 * `not_projected` is transient: the layout is understood, but the owner
 * projection for this session has not landed or has not been decrypted yet, so
 * the very same read can succeed moments later. `unsupported_layout_version` is
 * durable: the server wrote a layout this build does not know, and only a newer
 * client can read it. A caller that sees only a bare `null` cannot tell them
 * apart, and treating the transient gap as the durable fault turns a normal
 * hydration race into a permanent refusal.
 */
export type SessionOwnerMetadataViewRead =
  | Readonly<{ kind: 'available'; metadata: Metadata }>
  | Readonly<{ kind: 'not_projected' }>
  | Readonly<{ kind: 'unsupported_layout_version' }>;

const NOT_PROJECTED: SessionOwnerMetadataViewRead = Object.freeze({ kind: 'not_projected' as const });
const UNSUPPORTED_LAYOUT_VERSION: SessionOwnerMetadataViewRead = Object.freeze({
  kind: 'unsupported_layout_version' as const,
});
const ownerViewPreferencesReadSchema = createStoredReadSchema(
  SessionOwnerMetadataV1Schema.shape.work._zod.def.innerType.shape.viewPreferences,
);
const ownerStartProvenanceReadSchema = createStoredReadSchema(
  SessionOwnerMetadataV1Schema.shape.work._zod.def.innerType.shape.sessionStartProvenanceV1,
);

const ownerStartSettingsReadSchema = createStoredReadSchema(
  SessionOwnerMetadataV1Schema.shape.work._zod.def.innerType.shape.sessionStartSettingsV1,
);
const ownerStartProjectContextReadSchema = createStoredReadSchema(
  SessionOwnerMetadataV1Schema.shape.work._zod.def.innerType.shape.sessionStartProjectContextV1,
);

function readMetadataView(value: unknown): SessionOwnerMetadataViewRead {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.freeze({ kind: 'available' as const, metadata: value as Metadata })
    : NOT_PROJECTED;
}

/** Sole owner of session metadata-layout knowledge for owner-view reads. */
export function resolveSessionOwnerMetadataViewRead(
  session: SessionOwnerMetadataViewInput,
): SessionOwnerMetadataViewRead {
  const metadataLayoutVersion = readSessionMetadataLayoutVersion(session.metadataLayoutVersion);
  if (metadataLayoutVersion === 0) {
    // An explicit null is producer-owned unavailability, including scoped frame reads.
    if (session.ownerMetadataView === null) return NOT_PROJECTED;
    return readMetadataView(session.metadata);
  }
  if (metadataLayoutVersion !== 1) {
    return UNSUPPORTED_LAYOUT_VERSION;
  }
  return readMetadataView(session.ownerMetadataView);
}

export function readSessionOwnerMetadataView(
  session: SessionOwnerMetadataViewInput,
): Metadata | null {
  const read = resolveSessionOwnerMetadataViewRead(session);
  return read.kind === 'available' ? read.metadata : null;
}

function readOwnerWorkField(metadata: unknown, key: keyof NonNullable<SessionOwnerMetadataV1['work']>): unknown {
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const work: unknown = Reflect.get(metadata, 'work');
  if (work === null || typeof work !== 'object' || Array.isArray(work)) return undefined;
  return Reflect.get(work, key);
}

/** Read only the canonical preference leaf; retained plugin work remains untouched. */
export function readSessionOwnerMetadataViewPreferences(
  metadata: unknown,
): NonNullable<NonNullable<SessionOwnerMetadataV1['work']>['viewPreferences']> | null {
  const parsed = ownerViewPreferencesReadSchema.safeParse(readOwnerWorkField(metadata, 'viewPreferences'));
  return parsed.success ? parsed.data ?? null : null;
}

export function readSessionOwnerMetadataStartProvenance(metadata: unknown) {
  const parsed = ownerStartProvenanceReadSchema.safeParse(readOwnerWorkField(metadata, 'sessionStartProvenanceV1'));
  return parsed.success ? parsed.data ?? null : null;
}

export function readSessionStartProjectContext(metadata: unknown) {
  return readSessionCreationCorrespondence(metadata)?.recipe.projectContext
    ?? ownerStartProjectContextReadSchema.safeParse(readOwnerWorkField(metadata, 'sessionStartProjectContextV1')).data;
}

export function readSessionOwnerMetadataStartSettings(metadata: unknown) {
  const parsed = ownerStartSettingsReadSchema.safeParse(readOwnerWorkField(metadata, 'sessionStartSettingsV1'));
  return parsed.success ? parsed.data ?? null : null;
}
