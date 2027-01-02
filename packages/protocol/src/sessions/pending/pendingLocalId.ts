import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { ExternalActionRequestIdV1Schema } from '../../actions/externalActionRequestId.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { defineProtocolString } from '../../plugins/actions/protocolComposableSchema.js';
import { SessionIndexedIdentifierMaxLengthV1 } from '../idsV1.js';

/**
 * A pending localId is opaque and deliberately keeps its surrounding
 * whitespace; only a wholly blank value is rejected.
 */
const NON_BLANK_PATTERN = /\S/u;

/**
 * The canonical grammar for one opaque pending localId, authored as a
 * validator-neutral composable so schemas that must publish a portable JSON
 * Schema can embed it. `PendingLocalIdSchema` below is the incumbent Zod
 * spelling of this same grammar, not a second one.
 *
 * The ceiling is the incumbent session-indexed identifier bound rather than a
 * nearby number: a localId indexes one pending row inside one Session, is
 * carried in Session route params, and is client-generated as a UUID. Without
 * it the value is an unbounded string, so every bounded contract that embeds a
 * Composer scope — `TriageDetailSurfaceInputV1` is the first — has no derivable
 * maximum encoded size.
 */
export const PendingLocalIdProtocolSchema = defineProtocolString({
  minLength: 1,
  maxLength: SessionIndexedIdentifierMaxLengthV1,
  pattern: NON_BLANK_PATTERN.source,
});

export function isPendingLocalId(value: unknown): value is string {
  return PendingLocalIdProtocolSchema.safeParse(value).success;
}

export function readPendingLocalId(value: unknown): string | null {
  return isPendingLocalId(value) ? value : null;
}

export const PendingLocalIdSchema = lazyZodSchema(() => z.string().apply((base) => base.check(z.refine<z.output<typeof base>>(isPendingLocalId, {
  message: 'Pending localId must not be blank',
})) as typeof base & z.ZodMiniType<string, z.input<typeof base>>));

export type PendingLocalId = z.infer<typeof PendingLocalIdSchema>;

export const CONTINUATION_LOCAL_ID_PREFIX = 'connected-service-continuation:';

/** A replay of this recovery attempt for the same interrupted input uses the same Pending ID. */
export function createContinuationLocalId(sessionId: string, attemptId: string, interruptedOriginId: string): PendingLocalId {
  if (!sessionId.trim() || !attemptId.trim() || !interruptedOriginId.trim()) {
    throw new Error('connected_service_continuation_identity_invalid');
  }
  const identity = utf8ToBytes(JSON.stringify([sessionId, attemptId, interruptedOriginId]));
  return PendingLocalIdSchema.parse(`${CONTINUATION_LOCAL_ID_PREFIX}${bytesToHex(sha256(identity)).slice(0, 32)}`);
}

/** One restricted recovery input for each ended turn. Replays use the same local ID. */
export function deriveRestrictedSessionContinuationLocalId(sessionId: string, originalLocalId: string, endedTurnId: string): PendingLocalId {
  const identity = new TextEncoder().encode(JSON.stringify([sessionId, originalLocalId, endedTurnId]));
  return PendingLocalIdSchema.parse(`${CONTINUATION_LOCAL_ID_PREFIX}resume:${encodeBase64(sha256(identity), 'base64url')}`);
}

/** "Continue where you left off": nobody typed it, and it goes on for whomever the stopped turn worked. */
export function isContinuationLocalId(localId: string | null | undefined): boolean {
  return localId?.startsWith(CONTINUATION_LOCAL_ID_PREFIX) === true;
}

const MANAGER_NOTICE_LOCAL_ID_PREFIX = 'manager-notice:';

/** A Session is told once per change that another Session now manages it, or that none does. */
export function deriveManagerNoticeLocalId(notice: Readonly<{ sessionId: string; version: string | number; managerSessionId: string | null }>): PendingLocalId {
  return PendingLocalIdSchema.parse(`${MANAGER_NOTICE_LOCAL_ID_PREFIX}${notice.sessionId}:${notice.version}:${notice.managerSessionId ?? 'detached'}`);
}

/** Which Session a manager notice announced, or that none manages this one now; null for every other input. */
export function readManagerNoticeLocalId(localId: string | null | undefined): Readonly<{ managerSessionId: string | null }> | null {
  if (!localId?.startsWith(MANAGER_NOTICE_LOCAL_ID_PREFIX)) return null;
  const manager = localId.slice(localId.lastIndexOf(':') + 1);
  return { managerSessionId: manager === 'detached' ? null : manager };
}

/** Words Happier itself sent into a Session: nobody typed them, whatever the record says of its author. */
export function isHostSentLocalId(localId: string | null | undefined): boolean {
  return isContinuationLocalId(localId) || localId?.startsWith(MANAGER_NOTICE_LOCAL_ID_PREFIX) === true;
}

const ACTION_REQUEST_LOCAL_ID_PREFIX = 'action-request:';

export function deriveActionRequestPendingLocalId(requestId: string): PendingLocalId {
  return PendingLocalIdSchema.parse(`${ACTION_REQUEST_LOCAL_ID_PREFIX}${requestId}`);
}

/** Read the diagnostic correlation carried by a default Action input ID. */
export function readActionRequestIdFromPendingLocalId(localId: string): string | undefined {
  if (!localId.startsWith(ACTION_REQUEST_LOCAL_ID_PREFIX)) return undefined;
  return ExternalActionRequestIdV1Schema.safeParse(localId.slice(ACTION_REQUEST_LOCAL_ID_PREFIX.length)).data;
}
