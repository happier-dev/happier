import { ExternalSessionStorageStateV1Schema, type ExternalSessionStorageStateV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { createHash } from 'node:crypto';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionOrganizationPlacementV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AdmittedSessionOwnerRead } from '@/daemon/agentIsolation/agentIsolationAccountCustody';
import type { SessionCreationOutcome } from '@/api/types';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import * as z from 'zod/mini';
import { SessionTeamCredentialBindingIntentV1Schema, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ExecutionRunIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionOwnerMetadataEnvelopeV1Schema, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionWorkDepthV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreateOriginV1';
import { HeldDiscussionV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { SessionManagerV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SessionAwarenessOriginV1Schema } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type { SessionManagerV1, SessionAwarenessOriginV1, SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1 } from '@happier-dev/protocol';

const CommittedLaunchTupleSchema = lazyZodSchema(() => z.strictObject({
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponseSchema,
  ownerReadAuthority: z.optional(z.strictObject({
    serverHttpBaseUrl: z.string(),
    tokenHash: z.string(),
  })),
  rawSession: z.strictObject({
    id: V2SessionRecordSchema.shape.id,
    metadata: V2SessionRecordSchema.shape.metadata,
    metadataLayoutVersion: V2SessionRecordSchema.shape.metadataLayoutVersion,
    metadataVersion: V2SessionRecordSchema.shape.metadataVersion,
    ownerMetadata: V2SessionRecordSchema.shape.ownerMetadata,
    agentState: V2SessionRecordSchema.shape.agentState,
    agentStateVersion: V2SessionRecordSchema.shape.agentStateVersion,
    encryptionMode: V2SessionRecordSchema.shape.encryptionMode,
    dataEncryptionKey: V2SessionRecordSchema.shape.dataEncryptionKey,
    displayProjectionV1: V2SessionRecordSchema.shape.displayProjectionV1,
    effectiveAccess: V2SessionRecordSchema.shape.effectiveAccess,
    share: V2SessionRecordSchema.shape.share,
  }),
}));

export type CommittedLaunchTuple = z.infer<typeof CommittedLaunchTupleSchema>;

export const RestrictedSessionSocketProofSchema = lazyZodSchema(() => z.object({
  [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: z.string().check(z.minLength(1)),
  [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: z.string().check(z.minLength(1)),
  // The signed start or reopen's own Action: Home admits the proof only when it names that exact Action.
  [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: z.string().check(z.minLength(1)),
  [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: z.string().check(z.minLength(1)),
}));
export type RestrictedSessionSocketProof = z.infer<typeof RestrictedSessionSocketProofSchema>;

const RestrictedSessionRuntimeSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)),
  machineId: z.string().check(z.minLength(1)),
  accountId: z.string().check(z.minLength(1)),
  serverId: z.string().check(z.minLength(1)),
  serverIdentityId: z.string().check(z.minLength(1)),
  serverUrl: z.string().check(z.minLength(1)),
  /**
   * The Home admits this Session's connection only from its Machine, so the process holds that one bearer
   * and opens no sign-in file for it. It comes without keys, and only the Session connection uses it.
   * It ends within a day: an open Session names the computer's sign-in with it and asks its daemon for the current one.
   */
  machineBearer: z.string().check(z.minLength(1)),
  proof: RestrictedSessionSocketProofSchema,
  /** The same start, signed for reading this one Session: its queue, shared facts and end. */
  detailProof: RestrictedSessionSocketProofSchema,
  /** The one Discussion this Session answers in. It never reaches the Agent, a log or the environment. */
  discussion: z.optional(HeldDiscussionV1Schema),
}));
export type RestrictedSessionRuntime = z.infer<typeof RestrictedSessionRuntimeSchema>;

/** Hold the launch proof outside the Session record consumed by runtime features. */
const restrictedSessionRuntimes = new WeakMap<object, RestrictedSessionRuntime>();
export function bindRestrictedSessionRuntime<T extends object>(session: T, runtime: RestrictedSessionRuntime | undefined): T {
  if (runtime) restrictedSessionRuntimes.set(session, runtime);
  return session;
}
export function readRestrictedSessionRuntime(session: object): RestrictedSessionRuntime | undefined {
  return restrictedSessionRuntimes.get(session);
}

/** The runtime a scoped Start hands its Session: the requester is the principal and the Machine's bearer the only token. */
export function buildRestrictedSessionRuntime(input: Readonly<{
  sessionId: string;
  binding: Readonly<{ machineId: string; accountId: string; serverIdentityId: string }>;
  projection: Readonly<{ serverId: string; serverHttpBaseUrl: string }>;
  machineBearer: string;
  proof: RestrictedSessionRuntime['proof'];
  detailProof: RestrictedSessionRuntime['detailProof'];
  discussion?: RestrictedSessionRuntime['discussion'];
}>): RestrictedSessionRuntime {
  return { sessionId: input.sessionId, machineId: input.binding.machineId, accountId: input.binding.accountId,
    serverId: input.projection.serverId, serverIdentityId: input.binding.serverIdentityId,
    serverUrl: input.projection.serverHttpBaseUrl, machineBearer: input.machineBearer,
    proof: input.proof, detailProof: input.detailProof, ...(input.discussion ? { discussion: input.discussion } : {}) };
}

/** What a Session client runs as: a scoped Start's requester on the Machine's bearer, else the installed sign-in. */
export function readRestrictedSessionLaunchPrincipal(
  session: object,
  installedToken: string,
): Readonly<{ token: string; runtimePrincipalAccountId?: string }> {
  const runtime = restrictedSessionRuntimes.get(session);
  return runtime ? { token: runtime.machineBearer, runtimePrincipalAccountId: runtime.accountId } : { token: installedToken };
}

/** Match the create request's exact bearer without putting it in the attach file. */
export function hashCommittedLaunchBearer(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A fresh Session's create reply can satisfy its initial exact owner check. */
export function readCommittedLaunchOwnerProof(
  tuple: CommittedLaunchTuple | undefined,
  input: { token: string; serverHttpBaseUrl: string; sessionId: string },
): AdmittedSessionOwnerRead | undefined {
  const authority = tuple?.ownerReadAuthority;
  if (!tuple || !authority || tuple.rawSession.id !== input.sessionId
    || authority.tokenHash !== hashCommittedLaunchBearer(input.token)
    || normalizeServerHttpBaseUrl(authority.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(input.serverHttpBaseUrl)) {
    return undefined;
  }
  const { id, effectiveAccess, share, metadataLayoutVersion } = tuple.rawSession;
  return { token: input.token, serverHttpBaseUrl: input.serverHttpBaseUrl,
    session: { id, effectiveAccess, share, metadataLayoutVersion } };
}

type AttachSnapshotPayload = Readonly<{
  sessionCreationOutcome?: SessionCreationOutcome;
  committedLaunchTuple?: CommittedLaunchTuple;
  projectKey?: string | null;
  currentStorageState?: ExternalSessionStorageStateV1;
  externalLinkedRuntimeBound?: true;
  acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentV1 | null;
  manager?: SessionManagerV1;
  origin?: SessionAwarenessOriginV1;
  workDepth?: number;
  metadata: Readonly<Record<string, unknown>>;
  metadataVersion: number;
  agentState: Readonly<Record<string, unknown>> | null;
  agentStateVersion: number;
  pendingExecutionRunIds?: readonly string[];
  metadataLayoutVersion?: typeof SESSION_METADATA_LAYOUT_VERSION_V1;
  ownerMetadata?: SessionOwnerMetadataV1;
  ownerMetadataEnvelope?: SessionOwnerMetadataEnvelopeV1;
}>;

type AttachPayloadV2Plain = Readonly<{
  v: 2;
  encryptionMode: 'plain';
  restrictedSessionRuntime?: RestrictedSessionRuntime;
  lastObservedMessageSeq?: number;
  initialTranscriptAfterSeq?: number;
  snapshot?: AttachSnapshotPayload;
}>;

type AttachPayloadV2E2ee = Readonly<{
  v: 2;
  encryptionMode: 'e2ee';
  restrictedSessionRuntime?: RestrictedSessionRuntime;
  encryptionKeyBase64: string;
  encryptionVariant: 'legacy' | 'dataKey';
  lastObservedMessageSeq?: number;
  initialTranscriptAfterSeq?: number;
  snapshot?: AttachSnapshotPayload;
}>;

type LegacyAttachPayload = Readonly<{
  encryptionKeyBase64: string;
  encryptionVariant: 'legacy' | 'dataKey';
  v?: undefined;
  encryptionMode?: undefined;
}>;

export type SessionAttachFilePayload =
  | AttachPayloadV2Plain
  | AttachPayloadV2E2ee;
export type SessionAttachPayload =
  | SessionAttachFilePayload
  | LegacyAttachPayload;

const AttachSnapshotSchema = lazyZodSchema(() => z.object({
  committedLaunchTuple: z.optional(CommittedLaunchTupleSchema),
  sessionCreationOutcome: z.optional(z.strictObject({
    disposition: z.enum(['created', 'rejoined']),
    organizationPlacement: SessionOrganizationPlacementV1Schema,
  })),
  projectKey: z.optional(z.nullable(z.string())),
  currentStorageState: z.optional(ExternalSessionStorageStateV1Schema),
  externalLinkedRuntimeBound: z.optional(z.literal(true)),
  acceptedTeamCredentialBinding: z.optional(z.nullable(SessionTeamCredentialBindingIntentV1Schema)),
  manager: z.optional(SessionManagerV1Schema),
  origin: z.optional(SessionAwarenessOriginV1Schema),
  workDepth: z.optional(SessionWorkDepthV1Schema),
  metadata: z.record(z.string(), z.unknown()),
  metadataVersion: z.number().check(z.int(), z.nonnegative()),
  agentState: z.nullable(z.record(z.string(), z.unknown())),
  agentStateVersion: z.number().check(z.int(), z.nonnegative()),
  pendingExecutionRunIds: z.optional(z.array(ExecutionRunIdSchema)),
  metadataLayoutVersion: z.optional(z.literal(SESSION_METADATA_LAYOUT_VERSION_V1)),
  ownerMetadata: z.optional(SessionOwnerMetadataV1Schema),
  ownerMetadataEnvelope: z.optional(SessionOwnerMetadataEnvelopeV1Schema),
}));

const LegacyAttachPayloadSchema = lazyZodSchema(() => z.object({
  encryptionKeyBase64: z.string().check(z.minLength(1)),
  encryptionVariant: z.union([z.literal('legacy'), z.literal('dataKey')]),
  v: z.optional(z.undefined()),
  encryptionMode: z.optional(z.undefined()),
  restrictedSessionRuntime: z.optional(z.undefined()),
}));

const AttachPayloadV2PlainSchema = lazyZodSchema(() => z.object({
  v: z.literal(2),
  encryptionMode: z.literal('plain'),
  restrictedSessionRuntime: z.optional(RestrictedSessionRuntimeSchema),
  lastObservedMessageSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  initialTranscriptAfterSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  snapshot: z.optional(AttachSnapshotSchema),
}));

const AttachPayloadV2E2eeSchema = lazyZodSchema(() => z.object({
  v: z.literal(2),
  encryptionMode: z.literal('e2ee'),
  restrictedSessionRuntime: z.optional(RestrictedSessionRuntimeSchema),
  encryptionKeyBase64: z.string().check(z.minLength(1)),
  encryptionVariant: z.union([z.literal('legacy'), z.literal('dataKey')]),
  lastObservedMessageSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  initialTranscriptAfterSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  snapshot: z.optional(AttachSnapshotSchema),
}));

export const SessionAttachPayloadV2Schema: z.ZodMiniType<SessionAttachFilePayload> =
  lazyZodSchema(() => z.union([AttachPayloadV2PlainSchema, AttachPayloadV2E2eeSchema]));

export const SessionAttachPayloadSchema: z.ZodMiniType<SessionAttachPayload> = lazyZodSchema(() => z.union([
  // v2: explicit encryption mode. Parse before legacy because v2 e2ee carries legacy key fields too.
  SessionAttachPayloadV2Schema,
  // v1 (legacy): treat as e2ee.
  LegacyAttachPayloadSchema,
]));
