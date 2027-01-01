import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SessionIdSchema } from '../idsV1.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { maxCodeUnits } from '../../strings/maxCodeUnits.js';
import { AgentExternalSessionTranscriptRawRecordSchema } from '../messages/agentExternalSessionTranscriptRawRecord.js';
import { LinkedExternalSessionQualifiedIdentityV1Schema } from './linkedSessionMetadata.js';
import { ExternalSessionsRpcErrorCodeSchema } from './rpcErrorCodes.js';
import {
  createExternalSessionTranscriptSourceItemV1Schema,
  ExternalSessionTranscriptItemIdV1Schema,
  ExternalSessionTranscriptDisplayUserTextV1Schema,
} from './sourceTranscriptItemV1.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";
import {
  PluginSourceCustodyV1Schema,
  pluginSourceCustodyV1Equal,
} from '../../plugins/runtime/sourceCustody.js';

export const EXTERNAL_SESSION_TRANSCRIPT_INVALIDATION_EVENT_V1 =
  'external-session-transcript-invalidated' as const;

const ExternalSessionRefreshMachineIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const ExternalSessionRefreshGenerationV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
/** Agent-minted: presence decided by the opaque-identifier owner, bytes kept. */
const ExternalSessionRefreshRemoteSessionIdV1Schema = lazyZodSchema(() => NonBlankOpaqueIdentifierSchema.check(z.maxLength(2_000)));
export const EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1 = 'happier_external_cursor_v1:' as const;
const externalSessionHostCursorPatternV1 = new RegExp(`^${EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1}[A-Za-z0-9_-]+$`);
export const ExternalSessionRefreshCursorV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096), z.regex(externalSessionHostCursorPatternV1, 'External-session refresh cursors must use the canonical host-qualified cursor carrier.')));
export type ExternalSessionRefreshCursorV1 = z.infer<
  typeof ExternalSessionRefreshCursorV1Schema
>;
export const ExternalSessionRefreshCursorIdentityV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^external_session_cursor_binding_v1:[0-9a-f]{64}$/, 'External-session refresh cursor identities must use the canonical non-reversible binding carrier.')));
export type ExternalSessionRefreshCursorIdentityV1 = z.infer<
  typeof ExternalSessionRefreshCursorIdentityV1Schema
>;
const READ_AFTER_BOUNDARY_MAX_LENGTH = 2_000;
const READ_AFTER_DIAGNOSTIC_CODE_MAX_LENGTH = 128;
const READ_AFTER_DIAGNOSTIC_MAX_ITEMS = 32;
export const EXTERNAL_SESSION_READ_DIAGNOSTIC_MAX_POSITIONS = 200;

// Keep opaque producer bytes before projecting a reply into the refresh wire format.
export const ExternalSessionProducerReadAfterBoundarySchema = lazyZodSchema(() =>
  z.string().check(z.minLength(1), maxCodeUnits(READ_AFTER_BOUNDARY_MAX_LENGTH)));
const ExternalSessionRefreshBoundaryV1Schema = lazyZodSchema(() =>
  z.string().check(z.trim(), z.minLength(1), z.maxLength(READ_AFTER_BOUNDARY_MAX_LENGTH)));

function createReadDiagnosticSchema(code: ReturnType<typeof z.string>) {
  return z.strictObject({
    code,
    severity: z.enum(['benign', 'required']),
    count: z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)),
    positions: z.array(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))).check(z.maxLength(EXTERNAL_SESSION_READ_DIAGNOSTIC_MAX_POSITIONS)),
  }).check(z.refine((diagnostic) => diagnostic.count >= diagnostic.positions.length, 'Diagnostic count must cover every reported position.'));
}

export const ExternalSessionProducerReadDiagnosticsSchema = lazyZodSchema(() => z.optional(z.array(
  createReadDiagnosticSchema(z.string().check(z.minLength(1), maxCodeUnits(READ_AFTER_DIAGNOSTIC_CODE_MAX_LENGTH))),
).check(z.maxLength(READ_AFTER_DIAGNOSTIC_MAX_ITEMS))));
export const ExternalSessionRefreshReadDiagnosticV1Schema = lazyZodSchema(() =>
  createReadDiagnosticSchema(z.string().check(z.trim(), z.minLength(1), z.maxLength(READ_AFTER_DIAGNOSTIC_CODE_MAX_LENGTH))));
export const ExternalSessionRefreshReadDiagnosticsV1Schema = lazyZodSchema(() => z.array(
  ExternalSessionRefreshReadDiagnosticV1Schema,
).check(z.maxLength(READ_AFTER_DIAGNOSTIC_MAX_ITEMS)));
export type ExternalSessionRefreshReadDiagnosticV1 = z.infer<
  typeof ExternalSessionRefreshReadDiagnosticV1Schema
>;

/**
 * Opaque routing/currentness identity shared by the content-free invalidation
 * and the machine-encrypted authoritative read-after exchange.
 *
 * Source-native paths, cursors, linkData, and transcript content do not belong
 * here. The cursor identity is derived by the daemon through its purpose-bound
 * device-local secret owner from the complete host-qualified cursor and this
 * authority tuple.
 */
export const ExternalSessionTranscriptRefreshBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  machineId: ExternalSessionRefreshMachineIdV1Schema,
  sessionId: asProtocolZod(SessionIdSchema),
  link: z.strictObject({
    generation: ExternalSessionRefreshGenerationV1Schema,
    remoteSessionId: ExternalSessionRefreshRemoteSessionIdV1Schema,
  }),
  source: z.strictObject({
    qualifiedIdentity: LinkedExternalSessionQualifiedIdentityV1Schema,
    generation: ExternalSessionRefreshGenerationV1Schema,
  }),
  sourceCustody: PluginSourceCustodyV1Schema,
  cursorIdentity: ExternalSessionRefreshCursorIdentityV1Schema,
}));
export type ExternalSessionTranscriptRefreshBindingV1 = z.infer<
  typeof ExternalSessionTranscriptRefreshBindingV1Schema
>;

/**
 * Server-visible live hint. It deliberately carries no transcript item,
 * preview, title, raw source path, linkData, or source-native cursor.
 */
export const ExternalSessionTranscriptInvalidationV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  type: z.literal(EXTERNAL_SESSION_TRANSCRIPT_INVALIDATION_EVENT_V1),
  binding: ExternalSessionTranscriptRefreshBindingV1Schema,
}));
export type ExternalSessionTranscriptInvalidationV1 = z.infer<
  typeof ExternalSessionTranscriptInvalidationV1Schema
>;

export const EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1 =
  'external-session-source-unavailable' as const;

/** Content-free committed Follow-status transition emitted by its exact source Machine. */
export const ExternalSessionSourceUnavailableOccurrenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  type: z.literal(EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  observedAtMs: z.number().check(z.int(), z.nonnegative()),
}));
export type ExternalSessionSourceUnavailableOccurrenceV1 = z.infer<
  typeof ExternalSessionSourceUnavailableOccurrenceV1Schema
>;

/**
 * Plaintext contract before the existing machine-RPC owner encrypts it.
 */
export const ExternalSessionTranscriptRefreshReadAfterRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: ExternalSessionTranscriptRefreshBindingV1Schema,
  cursor: ExternalSessionRefreshCursorV1Schema,
}));
export type ExternalSessionTranscriptRefreshReadAfterRequestV1 = z.infer<
  typeof ExternalSessionTranscriptRefreshReadAfterRequestV1Schema
>;

export const ExternalSessionTranscriptRefreshItemV1Schema =
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(createExternalSessionTranscriptSourceItemV1Schema({
    identifier: ExternalSessionTranscriptItemIdV1Schema,
    raw: AgentExternalSessionTranscriptRawRecordSchema,
  }), { displayUserText: z.optional(ExternalSessionTranscriptDisplayUserTextV1Schema) }));
export type ExternalSessionTranscriptRefreshItemV1 = z.infer<
  typeof ExternalSessionTranscriptRefreshItemV1Schema
>;

const ExternalSessionTranscriptAlreadyCurrentV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('already_current'),
}));

const ExternalSessionTranscriptAdvancedV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('advanced'),
  items: z.array(ExternalSessionTranscriptRefreshItemV1Schema).check(z.maxLength(200)),
  nextCursor: ExternalSessionRefreshCursorV1Schema,
  boundary: ExternalSessionRefreshBoundaryV1Schema,
  hasMore: z.boolean(),
  diagnostics: z.optional(ExternalSessionRefreshReadDiagnosticsV1Schema.check(z.minLength(1))),
}).check(z.refine((result) => result.items.length > 0 || (result.diagnostics?.length ?? 0) > 0, 'An empty advanced result requires bounded structured diagnostics.')));

const ExternalSessionTranscriptGapOrCursorExpiredV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('gap_or_cursor_expired'),
}));

const ExternalSessionTranscriptSourceReplacedV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('source_replaced'),
}));

const ExternalSessionTranscriptSourceUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('source_unavailable'),
}));

const ExternalSessionTranscriptReadFailedV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: z.literal('read_failed'),
  diagnostics: z.optional(ExternalSessionRefreshReadDiagnosticsV1Schema),
  cause: z.optional(z.strictObject({
    errorCode: ExternalSessionsRpcErrorCodeSchema,
    retryable: z.boolean(),
  })),
}));

export const ExternalSessionTranscriptRefreshReadAfterResultV1Schema = lazyZodSchema(() => z.discriminatedUnion(
  'outcome',
  [
    ExternalSessionTranscriptAlreadyCurrentV1Schema,
    ExternalSessionTranscriptAdvancedV1Schema,
    ExternalSessionTranscriptGapOrCursorExpiredV1Schema,
    ExternalSessionTranscriptSourceReplacedV1Schema,
    ExternalSessionTranscriptSourceUnavailableV1Schema,
    ExternalSessionTranscriptReadFailedV1Schema,
  ],
));
export type ExternalSessionTranscriptRefreshReadAfterResultV1 = z.infer<
  typeof ExternalSessionTranscriptRefreshReadAfterResultV1Schema
>;

/**
 * Plaintext contract after the existing machine-RPC owner decrypts it.
 * Transcript items are protected once as part of that whole RPC payload; this
 * schema intentionally defines no per-item encryption envelope.
 */
export const ExternalSessionTranscriptRefreshReadAfterResponseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: exactAnswerPart(ExternalSessionTranscriptRefreshBindingV1Schema),
  result: ExternalSessionTranscriptRefreshReadAfterResultV1Schema,
}));
export const ExternalSessionTranscriptRefreshReadAfterAnswerV1Schema =
  createAnswerReadSchema(ExternalSessionTranscriptRefreshReadAfterResponseV1Schema);
export type ExternalSessionTranscriptRefreshReadAfterResponseV1 = z.infer<
  typeof ExternalSessionTranscriptRefreshReadAfterResponseV1Schema
>;

export type ExternalSessionTranscriptRefreshApplicationDecisionV1 =
  | Readonly<{
    kind: 'apply';
    items: readonly ExternalSessionTranscriptRefreshItemV1[];
    nextCursor: string;
    boundary: string;
  }>
  | Readonly<{
    kind: 'no_apply';
    reason:
      | 'stale_or_mismatched'
      | 'already_current'
      | 'resync_required'
      | 'source_replaced'
      | 'source_unavailable';
    items: readonly [];
  }>
  | Readonly<{
    kind: 'no_apply';
    reason: 'read_failed';
    items: readonly [];
    cause?: z.infer<typeof ExternalSessionTranscriptReadFailedV1Schema>['cause'];
  }>;

const EMPTY_REFRESH_ITEMS = Object.freeze([]) as readonly [];

/**
 * The one read-after continuation decision, shared by the encrypted secure
 * refresh exchange and the released direct-session read-after surface: a
 * stalled cursor or a required diagnostic must resync. An unfinished stream
 * also resyncs for live-tail demand; explicit adjacent paging may keep its bounded
 * continuous page. Only a caller that
 * has already classified the outcome as an `advanced` read consumes this; the
 * envelope decision below owns that classification for the refresh contract.
 */
export function shouldResyncExternalSessionTranscriptReadAfterV1(params: Readonly<{
  requestCursor: string;
  nextCursor: string;
  hasMore: boolean;
  diagnostics?: readonly Readonly<{ severity: 'benign' | 'required' }>[];
  /** Explicit forward paging may consume one continuous page without reaching the live tail. */
  allowAdjacentPage?: boolean;
}>): boolean {
  return params.nextCursor === params.requestCursor
    || (params.hasMore && params.allowAdjacentPage !== true)
    || (
      params.diagnostics?.some(
        (diagnostic) => diagnostic.severity === 'required',
      ) ?? false
    );
}

export function externalSessionTranscriptRefreshBindingsEqualV1(
  left: ExternalSessionTranscriptRefreshBindingV1,
  right: ExternalSessionTranscriptRefreshBindingV1,
): boolean {
  return left.machineId === right.machineId
    && left.sessionId === right.sessionId
    && left.link.generation === right.link.generation
    && left.link.remoteSessionId === right.link.remoteSessionId
    && left.source.qualifiedIdentity.agent.pluginId
      === right.source.qualifiedIdentity.agent.pluginId
    && left.source.qualifiedIdentity.agent.localId
      === right.source.qualifiedIdentity.agent.localId
    && left.source.qualifiedIdentity.source.kind
      === right.source.qualifiedIdentity.source.kind
    && left.source.qualifiedIdentity.source.contractVersion
      === right.source.qualifiedIdentity.source.contractVersion
    && left.source.generation === right.source.generation
    && pluginSourceCustodyV1Equal(left.sourceCustody, right.sourceCustody)
    && left.cursorIdentity === right.cursorIdentity;
}

/**
 * Pure admission decision for the later transcript-source selector. Only an
 * exact-current `advanced` response can release items to the canonical apply
 * path. Every stale, gapped, replaced, unavailable, or failed response carries
 * zero applicable items.
 */
export function decideExternalSessionTranscriptRefreshApplicationV1(
  expectedBindingInput: ExternalSessionTranscriptRefreshBindingV1,
  requestCursorInput: ExternalSessionRefreshCursorV1,
  response: ExternalSessionTranscriptRefreshReadAfterResponseV1,
): ExternalSessionTranscriptRefreshApplicationDecisionV1 {
  const expectedBinding = ExternalSessionTranscriptRefreshBindingV1Schema.parse(expectedBindingInput);
  const requestCursor = ExternalSessionRefreshCursorV1Schema.parse(requestCursorInput);

  if (!externalSessionTranscriptRefreshBindingsEqualV1(expectedBinding, response.binding)) {
    return Object.freeze({
      kind: 'no_apply',
      reason: 'stale_or_mismatched',
      items: EMPTY_REFRESH_ITEMS,
    });
  }

  switch (response.result.outcome) {
    case 'advanced':
      if (
        shouldResyncExternalSessionTranscriptReadAfterV1({
          requestCursor,
          nextCursor: response.result.nextCursor,
          hasMore: response.result.hasMore,
          diagnostics: response.result.diagnostics,
        })
      ) {
        return Object.freeze({
          kind: 'no_apply',
          reason: 'resync_required',
          items: EMPTY_REFRESH_ITEMS,
        });
      }
      return Object.freeze({
        kind: 'apply',
        items: Object.freeze([...response.result.items]),
        nextCursor: response.result.nextCursor,
        boundary: response.result.boundary,
      });
    case 'already_current':
      return Object.freeze({
        kind: 'no_apply',
        reason: 'already_current',
        items: EMPTY_REFRESH_ITEMS,
      });
    case 'gap_or_cursor_expired':
      return Object.freeze({
        kind: 'no_apply',
        reason: 'resync_required',
        items: EMPTY_REFRESH_ITEMS,
      });
    case 'source_replaced':
      return Object.freeze({
        kind: 'no_apply',
        reason: 'source_replaced',
        items: EMPTY_REFRESH_ITEMS,
      });
    case 'source_unavailable':
      return Object.freeze({
        kind: 'no_apply',
        reason: 'source_unavailable',
        items: EMPTY_REFRESH_ITEMS,
      });
    case 'read_failed':
      return Object.freeze({
        kind: 'no_apply',
        reason: 'read_failed',
        items: EMPTY_REFRESH_ITEMS,
        ...(response.result.cause ? { cause: response.result.cause } : {}),
      });
  }
}
