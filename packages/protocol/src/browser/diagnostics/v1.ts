import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { isRecord } from '../../common/records.js';
import {
  INJECTED_EVENT_ALLOWED_FIELDS,
} from './egress/classifier.js';
import { isSafeTelemetryHeaderName } from './egress/headers.js';
import { rejectUnsafeBrowserEgressKeys } from './egress/keyRejection.js';

const IdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const NonNegativeIntSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

import {
  BrowserDiagnosticFamilyV1Schema,
  BrowserDiagnosticFidelityV1Schema,
  type BrowserDiagnosticFamilyV1,
  type BrowserDiagnosticFidelityV1,
} from './kinds.js';
export {
  BrowserDiagnosticFamilyV1Schema,
  BrowserDiagnosticFidelityV1Schema,
  type BrowserDiagnosticFamilyV1,
  type BrowserDiagnosticFidelityV1,
} from './kinds.js';

export const BrowserDiagnosticRedactionLevelV1Schema = lazyZodSchema(() => z.enum([
  'none',
  'metadataOnly',
  'valuesRedacted',
  'unavailable',
]));
export type BrowserDiagnosticRedactionLevelV1 = z.infer<typeof BrowserDiagnosticRedactionLevelV1Schema>;

export const BrowserDiagnosticRedactionV1Schema = lazyZodSchema(() => z.strictObject({
    level: BrowserDiagnosticRedactionLevelV1Schema,
    queryRedacted: z._default(z.optional(z.boolean()), true),
    headersRedacted: z._default(z.optional(z.boolean()), true),
    truncated: z._default(z.optional(z.boolean()), false),
  }));
export type BrowserDiagnosticRedactionV1 = z.infer<typeof BrowserDiagnosticRedactionV1Schema>;

export const BrowserDiagnosticCollectorV1Schema = lazyZodSchema(() => z.strictObject({
    collectorId: IdSchema,
    nonce: z.string().check(z.trim(), z.minLength(1)),
    version: z.string().check(z.trim(), z.minLength(1)),
  }));
export type BrowserDiagnosticCollectorV1 = z.infer<typeof BrowserDiagnosticCollectorV1Schema>;

export const BrowserDiagnosticUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'feature_disabled',
  'adapter_unavailable',
  'policy_denied',
  'collector_denied',
  'collector_unavailable',
  'collector_degraded',
  'navigation_stale',
  'target_detached',
  'page_crashed',
  'unsupported_fidelity',
]));
export type BrowserDiagnosticUnavailableReasonV1 = z.infer<
  typeof BrowserDiagnosticUnavailableReasonV1Schema
>;

export const BrowserDiagnosticEventKindV1Schema = lazyZodSchema(() => z.enum([
  'console.entry',
  'pageError.thrown',
  'network.requestStarted',
  'network.response',
  'network.finished',
  'network.failed',
  'network.redirect',
  'network.websocketOpened',
  'network.websocketSummary',
  'network.websocketClosed',
  'network.eventSourceOpened',
  'network.eventSourceSummary',
  'network.eventSourceClosed',
  'network.sendBeacon',
  'elements.snapshot',
  'elements.pickerState',
  'resources.snapshot',
  'storage.availability',
  'storage.keyInventory',
  'pageInfo.snapshot',
  'pageInfo.capabilities',
  'pageInfo.domSnapshot',
  'performance.vitals',
  'screenshot.metadata',
  'proxyTunnel.snapshot',
  'diagnostics.unavailable',
  'diagnostics.available',
  'eval.requested',
  'eval.completed',
  'eval.failed',
  'eval.timedOut',
  'collector.degraded',
]));
export type BrowserDiagnosticEventKindV1 = z.infer<typeof BrowserDiagnosticEventKindV1Schema>;

const DiagnosticDataSchema = lazyZodSchema(() => z.record(z.string(), z.unknown()).check(z.superRefine((data, context) =>
  rejectUnsafeBrowserEgressKeys(data, context, {
    message: 'Browser diagnostics data must not contain bodies, payloads, cookies, tokens, or storage values.',
  }))));

function addInjectedDiagnosticDataIssue(
  context: z.core.$RefinementCtx,
  path: readonly (string | number)[],
): void {
  context.addIssue({
    code: "custom",
    path: ['data', ...path],
    message: 'Injected browser diagnostics may only contain allowlisted redacted metadata fields.',
  });
}

function rejectUnknownInjectedDiagnosticKeys(
  data: Readonly<Record<string, unknown>>,
  allowedKeys: ReadonlySet<string>,
  context: z.core.$RefinementCtx,
): void {
  for (const key of Object.keys(data)) {
    if (allowedKeys.has(key)) continue;
    addInjectedDiagnosticDataIssue(context, [key]);
  }
}

function refineInjectedResourceEntries(value: unknown, context: z.core.$RefinementCtx): void {
  if (!Array.isArray(value)) {
    addInjectedDiagnosticDataIssue(context, ['entries']);
    return;
  }

  const allowedEntryKeys = new Set(['name', 'initiatorType', 'durationMs']);
  value.forEach((entry, index) => {
    if (!isRecord(entry)) {
      addInjectedDiagnosticDataIssue(context, ['entries', index]);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (allowedEntryKeys.has(key)) continue;
      addInjectedDiagnosticDataIssue(context, ['entries', index, key]);
    }
  });
}

function injectedAllowedFields(kind: BrowserDiagnosticEventKindV1): ReadonlySet<string> {
  return INJECTED_EVENT_ALLOWED_FIELDS[kind] ?? new Set<string>();
}

const INJECTED_PERFORMANCE_VITALS_KEYS = injectedAllowedFields('performance.vitals');

const INJECTED_PAGE_CAPABILITY_KEYS = injectedAllowedFields('pageInfo.capabilities');

// DOM snapshot allows structural numeric counts plus a `readyState` string (handled separately);
// the numeric refinement must only cover the integer count keys.
const INJECTED_DOM_SNAPSHOT_NUMERIC_KEYS = new Set(
  [...injectedAllowedFields('pageInfo.domSnapshot')].filter((key) => key !== 'readyState'),
);

function omitInjectedDataKeys(
  data: Readonly<Record<string, unknown>>,
  omit: ReadonlySet<string>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (omit.has(key)) continue;
    result[key] = value;
  }
  return result;
}

function refineInjectedStorageKeyInventory(
  data: Readonly<Record<string, unknown>>,
  context: z.core.$RefinementCtx,
): void {
  if (data.storageType !== 'localStorage' && data.storageType !== 'sessionStorage') {
    addInjectedDiagnosticDataIssue(context, ['storageType']);
  }
  if ('keyCount' in data && (typeof data.keyCount !== 'number' || !Number.isInteger(data.keyCount) || data.keyCount < 0)) {
    addInjectedDiagnosticDataIssue(context, ['keyCount']);
  }
  if ('keysTruncated' in data && typeof data.keysTruncated !== 'boolean') {
    addInjectedDiagnosticDataIssue(context, ['keysTruncated']);
  }
  if (!Array.isArray(data.keys)) {
    addInjectedDiagnosticDataIssue(context, ['keys']);
    return;
  }
  data.keys.forEach((key, index) => {
    if (typeof key !== 'string') {
      addInjectedDiagnosticDataIssue(context, ['keys', index]);
    }
  });
  if ('entries' in data) {
    if (!Array.isArray(data.entries)) {
      addInjectedDiagnosticDataIssue(context, ['entries']);
      return;
    }
    data.entries.forEach((entry, index) => {
      if (!isRecord(entry)) {
        addInjectedDiagnosticDataIssue(context, ['entries', index]);
        return;
      }
      rejectUnknownInjectedDiagnosticKeys(entry, new Set(['key', 'value', 'valueTruncated']), context);
      if (typeof entry.key !== 'string') {
        addInjectedDiagnosticDataIssue(context, ['entries', index, 'key']);
      }
      if (typeof entry.value !== 'string') {
        addInjectedDiagnosticDataIssue(context, ['entries', index, 'value']);
      }
      if ('valueTruncated' in entry && typeof entry.valueTruncated !== 'boolean') {
        addInjectedDiagnosticDataIssue(context, ['entries', index, 'valueTruncated']);
      }
    });
  }
}

function refineInjectedHeaderBag(
  value: unknown,
  context: z.core.$RefinementCtx,
  path: readonly (string | number)[],
): void {
  if (!isRecord(value)) {
    addInjectedDiagnosticDataIssue(context, path);
    return;
  }
  for (const [name, headerValue] of Object.entries(value)) {
    if (!isSafeTelemetryHeaderName(name)) {
      addInjectedDiagnosticDataIssue(context, [...path, name]);
      continue;
    }
    if (typeof headerValue !== 'string') {
      addInjectedDiagnosticDataIssue(context, [...path, name]);
    }
  }
}

function refineInjectedNetworkResponse(
  data: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  context: z.core.$RefinementCtx,
): void {
  rejectUnknownInjectedDiagnosticKeys(data, allowed, context);
  for (const key of ['requestId', 'method', 'url'] as const) {
    if (key in data && typeof data[key] !== 'string') {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
  for (const key of ['statusCode', 'durationMs', 'requestBytes', 'responseBytes'] as const) {
    if (key in data && (typeof data[key] !== 'number' || !Number.isFinite(data[key]))) {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
  for (const key of ['requestBodyText', 'responseBodyText'] as const) {
    if (key in data && typeof data[key] !== 'string') {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
  for (const key of ['requestBodyTruncated', 'responseBodyTruncated'] as const) {
    if (key in data && typeof data[key] !== 'boolean') {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
  if ('requestHeaders' in data) {
    refineInjectedHeaderBag(data.requestHeaders, context, ['requestHeaders']);
  }
  if ('responseHeaders' in data) {
    refineInjectedHeaderBag(data.responseHeaders, context, ['responseHeaders']);
  }
}

function refineInjectedNumericMetadata(
  data: Readonly<Record<string, unknown>>,
  allowedKeys: ReadonlySet<string>,
  context: z.core.$RefinementCtx,
): void {
  for (const [key, value] of Object.entries(data)) {
    if (!allowedKeys.has(key)) {
      addInjectedDiagnosticDataIssue(context, [key]);
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
}

function refineInjectedBooleanMetadata(
  data: Readonly<Record<string, unknown>>,
  allowedKeys: ReadonlySet<string>,
  context: z.core.$RefinementCtx,
): void {
  for (const [key, value] of Object.entries(data)) {
    if (!allowedKeys.has(key)) {
      addInjectedDiagnosticDataIssue(context, [key]);
      continue;
    }
    if (typeof value !== 'boolean') {
      addInjectedDiagnosticDataIssue(context, [key]);
    }
  }
}

function refineInjectedDiagnosticData(
  event: {
    fidelity: BrowserDiagnosticFidelityV1;
    kind: BrowserDiagnosticEventKindV1;
    data: Record<string, unknown>;
  },
  context: z.core.$RefinementCtx,
): void {
  if (event.fidelity !== 'injectedPage') return;

  // Allowlists are derived from the single egress SSOT (`INJECTED_EVENT_ALLOWED_FIELDS`) so the
  // protocol refine, sidecar map, host re-sanitizer, and agent-context summarize never drift.
  const allowed = injectedAllowedFields(event.kind);

  switch (event.kind) {
    case 'console.entry':
      // Allowlisted metadata + the OWNER-ONLY `text` (DEV-2). `text` is accepted at
      // ingestion (the local-owner producer emits it) but is stripped for agent/remote by the egress
      // classifier (`INJECTED_OWNER_ONLY_FIELDS`).
      rejectUnknownInjectedDiagnosticKeys(event.data, allowed, context);
      if (
        'text' in event.data
        && typeof event.data.text !== 'string'
      ) {
        addInjectedDiagnosticDataIssue(context, ['text']);
      }
      return;
    case 'storage.keyInventory':
      rejectUnknownInjectedDiagnosticKeys(event.data, allowed, context);
      refineInjectedStorageKeyInventory(event.data, context);
      return;
    case 'network.response':
      refineInjectedNetworkResponse(event.data, allowed, context);
      return;
    case 'pageInfo.domSnapshot':
      // Structural counts only — never page text, attribute values, or serialized markup.
      refineInjectedNumericMetadata(
        omitInjectedDataKeys(event.data, new Set(['readyState'])),
        INJECTED_DOM_SNAPSHOT_NUMERIC_KEYS,
        context,
      );
      if ('readyState' in event.data && typeof event.data.readyState !== 'string') {
        addInjectedDiagnosticDataIssue(context, ['readyState']);
      }
      return;
    case 'performance.vitals':
      refineInjectedNumericMetadata(event.data, INJECTED_PERFORMANCE_VITALS_KEYS, context);
      return;
    case 'pageInfo.capabilities':
      refineInjectedBooleanMetadata(event.data, INJECTED_PAGE_CAPABILITY_KEYS, context);
      return;
    case 'resources.snapshot':
      rejectUnknownInjectedDiagnosticKeys(event.data, allowed, context);
      refineInjectedResourceEntries(event.data.entries, context);
      return;
    default:
      // Every other injected kind is a flat allowlist check sourced from the SSOT. Unknown kinds
      // resolve to an empty set, rejecting all data.
      rejectUnknownInjectedDiagnosticKeys(event.data, allowed, context);
  }
}

export const BrowserDiagnosticEventV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    eventId: IdSchema,
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    capturedAtMs: NonNegativeIntSchema,
    family: BrowserDiagnosticFamilyV1Schema,
    kind: BrowserDiagnosticEventKindV1Schema,
    fidelity: BrowserDiagnosticFidelityV1Schema,
    trusted: z.boolean(),
    collector: z.optional(BrowserDiagnosticCollectorV1Schema),
    data: z._default(z.optional(DiagnosticDataSchema), {}),
    redaction: BrowserDiagnosticRedactionV1Schema,
    unavailableReason: z.optional(BrowserDiagnosticUnavailableReasonV1Schema),
  }).check(z.superRefine((event, context) => {
    if (event.fidelity === 'injectedPage' && event.trusted) {
      context.addIssue({
        code: "custom",
        path: ['trusted'],
        message: 'Injected browser diagnostics are page-tamperable and must be marked untrusted.',
      });
    }
    if (event.fidelity === 'injectedPage' && !event.collector) {
      context.addIssue({
        code: "custom",
        path: ['collector'],
        message: 'Injected browser diagnostics require collector id, nonce, and version metadata.',
      });
    }
    refineInjectedDiagnosticData(event, context);
  })));
export type BrowserDiagnosticEventV1 = z.infer<typeof BrowserDiagnosticEventV1Schema>;

/** Current collector state is separate from the retained diagnostic content history. */
export function isBrowserDiagnosticLifecycleEvent(event: Pick<BrowserDiagnosticEventV1, 'kind'>): boolean {
  return event.kind === 'diagnostics.available' || event.kind === 'diagnostics.unavailable' || event.kind === 'collector.degraded';
}

export const BrowserDiagnosticEventBatchV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.events'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    events: z.array(BrowserDiagnosticEventV1Schema),
  }).check(z.superRefine((batch, context) => {
    batch.events.forEach((event, index) => {
      if (event.browserSessionId !== batch.browserSessionId) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'browserSessionId'],
          message: 'Diagnostic batch event browserSessionId must match batch browserSessionId.',
        });
      }
      if (event.viewId !== batch.viewId) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'viewId'],
          message: 'Diagnostic batch event viewId must match batch viewId.',
        });
      }
      if (event.navigationGeneration !== batch.navigationGeneration) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'navigationGeneration'],
          message: 'Diagnostic batch event navigationGeneration must match batch navigationGeneration.',
        });
      }
      if (event.fidelity !== 'injectedPage') return;
      if (event.collector?.collectorId !== batch.collector.collectorId) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'collector', 'collectorId'],
          message: 'Injected diagnostic event collectorId must match batch collectorId.',
        });
      }
      if (event.collector?.nonce !== batch.collector.nonce) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'collector', 'nonce'],
          message: 'Injected diagnostic event nonce must match batch nonce.',
        });
      }
      if (event.collector?.version !== batch.collector.version) {
        context.addIssue({
          code: "custom",
          path: ['events', index, 'collector', 'version'],
          message: 'Injected diagnostic event version must match batch version.',
        });
      }
    });
  })));
export type BrowserDiagnosticEventBatchV1 = z.infer<typeof BrowserDiagnosticEventBatchV1Schema>;

export const BrowserDiagnosticsSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    machineId: IdSchema,
    generatedAt: NonNegativeIntSchema,
    refreshState: z.enum(['idle', 'refreshing', 'error']),
    events: z.array(BrowserDiagnosticEventV1Schema),
    diagnostics: z._default(z.array(z.record(z.string(), z.unknown())), []),
  }));
export type BrowserDiagnosticsSnapshotV1 = z.infer<typeof BrowserDiagnosticsSnapshotV1Schema>;

/** Person-selected details use a separate envelope; they are never diagnostic events or Actions. */
export const BrowserDiagnosticsBodyV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), text: z.string(), encoding: z.enum(['utf8', 'base64']) }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.enum(['not_captured', 'not_finished', 'body_unavailable']) }),
]));
export const BrowserDiagnosticsCookieV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.optional(z.string()), value: z.optional(z.string()), domain: z.optional(z.string()),
  path: z.optional(z.string()), secure: z.optional(z.boolean()), httpOnly: z.optional(z.boolean()),
  sameSite: z.optional(z.string()), expires: z.optional(z.number()), cookieLine: z.optional(z.string()),
  blockedReasons: z.array(z.string()), exemptionReason: z.optional(z.string()),
}));
export type BrowserDiagnosticsCookieV1 = z.infer<typeof BrowserDiagnosticsCookieV1Schema>;
export const BrowserDiagnosticsCookieExtraInfoV1Schema = lazyZodSchema(() => z.strictObject({
  cookies: z.array(BrowserDiagnosticsCookieV1Schema), cookieHeader: z.optional(z.string()),
  setCookieHeaders: z.optional(z.array(z.string())),
}));
export type BrowserDiagnosticsCookieExtraInfoV1 = z.infer<typeof BrowserDiagnosticsCookieExtraInfoV1Schema>;
export const BrowserDiagnosticsRequestDetailV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), requestId: IdSchema,
    requestBody: BrowserDiagnosticsBodyV1Schema, responseBody: BrowserDiagnosticsBodyV1Schema,
    // Independent CDP ExtraInfo stream order, matching the correlated request's hop flags.
    requestExtraInfo: z.array(BrowserDiagnosticsCookieExtraInfoV1Schema),
    responseExtraInfo: z.array(BrowserDiagnosticsCookieExtraInfoV1Schema),
  }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.enum([
    'permission_denied', 'request_evicted', 'page_unavailable', 'unsupported_engine',
  ]) }),
]));
export type BrowserDiagnosticsRequestDetailV1 = z.infer<typeof BrowserDiagnosticsRequestDetailV1Schema>;

export const DaemonBrowserDiagnosticsSnapshotRequestV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: IdSchema,
    view: z.optional(z.strictObject({
      browserSessionId: IdSchema,
      viewId: IdSchema,
      navigationGeneration: NonNegativeIntSchema,
    })),
    sinceRevision: z.optional(NonNegativeIntSchema),
    requestId: z.optional(IdSchema),
  }).check(z.superRefine((request, context) => {
    if (request.sinceRevision !== undefined && !request.view) context.addIssue({
      code: 'custom', path: ['view'], message: 'A diagnostics watch requires a view.',
    });
    if (request.requestId !== undefined && (!request.view || request.sinceRevision !== undefined)) context.addIssue({
      code: 'custom', path: ['requestId'], message: 'Selected-request details require a view and cannot watch revisions.',
    });
  })));
export type DaemonBrowserDiagnosticsSnapshotRequestV1 = z.infer<
  typeof DaemonBrowserDiagnosticsSnapshotRequestV1Schema
>;

export const DaemonBrowserDiagnosticsSnapshotResponseV1Schema = lazyZodSchema(() => z.strictObject({
    protocolVersion: z.literal(1),
    snapshot: BrowserDiagnosticsSnapshotV1Schema,
    revision: z.optional(NonNegativeIntSchema),
    requestDetail: z.optional(BrowserDiagnosticsRequestDetailV1Schema),
  }));
export type DaemonBrowserDiagnosticsSnapshotResponseV1 = z.infer<
  typeof DaemonBrowserDiagnosticsSnapshotResponseV1Schema
>;

export const BrowserDiagnosticsRemoteObjectPreviewPropertyV1Schema = lazyZodSchema(() => z.strictObject({
    name: z.string(),
    valuePreview: z.string(),
    truncated: z._default(z.optional(z.boolean()), false),
  }));
export type BrowserDiagnosticsRemoteObjectPreviewPropertyV1 = z.infer<
  typeof BrowserDiagnosticsRemoteObjectPreviewPropertyV1Schema
>;

export const BrowserDiagnosticsRemoteObjectV1Schema = lazyZodSchema(() => z.strictObject({
    type: z.enum(['undefined', 'null', 'boolean', 'number', 'string', 'symbol', 'bigint', 'object', 'function']),
    value: z.optional(z.union([z.string(), z.number(), z.boolean(), z.null()])),
    objectId: z.optional(IdSchema),
    className: z.optional(z.string().check(z.trim(), z.minLength(1))),
    description: z.optional(z.string()),
    preview: z._default(z.optional(z.array(BrowserDiagnosticsRemoteObjectPreviewPropertyV1Schema)), []),
    previewTruncated: z.optional(z.boolean()),
  }).check(z.superRefine((value, context) => {
    if ((value.type === 'object' || value.type === 'function') && !value.objectId) {
      context.addIssue({
        code: "custom",
        path: ['objectId'],
        message: 'Object and function eval results must use remote-object references.',
      });
    }
  })));
export type BrowserDiagnosticsRemoteObjectV1 = z.infer<typeof BrowserDiagnosticsRemoteObjectV1Schema>;

export const BrowserDiagnosticsExpandedRemoteObjectV1Schema = BrowserDiagnosticsRemoteObjectV1Schema;
export type BrowserDiagnosticsExpandedRemoteObjectV1 = z.infer<
  typeof BrowserDiagnosticsExpandedRemoteObjectV1Schema
>;

export const BrowserDiagnosticsEvalTierV1Schema = lazyZodSchema(() => z.enum(['cdp', 'injectedPage']));
export type BrowserDiagnosticsEvalTierV1 = z.infer<typeof BrowserDiagnosticsEvalTierV1Schema>;

export const BrowserDiagnosticsEvalRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    evalRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    expression: z.string().check(z.trim(), z.minLength(1)),
    action: z.optional(z.literal('cancel')),
    objectGroupId: IdSchema,
    diagnosticsInteractionEnabled: z.literal(true),
  }));
export type BrowserDiagnosticsEvalRequestV1 = z.infer<typeof BrowserDiagnosticsEvalRequestV1Schema>;

export const BrowserDiagnosticsEvalResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    evalRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    status: z.enum(['completed', 'failed', 'timedOut', 'blocked', 'collectorDegraded', 'cancelled']),
    tier: BrowserDiagnosticsEvalTierV1Schema,
    audited: z.literal(true),
    result: z.optional(BrowserDiagnosticsRemoteObjectV1Schema),
    errorCode: z.optional(BrowserDiagnosticUnavailableReasonV1Schema),
  }));
export const BrowserDiagnosticsEvalResultV1AnswerSchema: typeof BrowserDiagnosticsEvalResultV1Schema =
  createAnswerReadSchema(BrowserDiagnosticsEvalResultV1Schema);
export type BrowserDiagnosticsEvalResultV1 = z.infer<typeof BrowserDiagnosticsEvalResultV1Schema>;

export const BrowserDiagnosticsEvalCommandMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.evalRequest'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    request: BrowserDiagnosticsEvalRequestV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.request.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['request', 'viewId'],
        message: 'Eval request viewId must match message viewId.',
      });
    }
    if (message.request.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['request', 'navigationGeneration'],
        message: 'Eval request navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.request.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['request', 'tier'],
        message: 'Injected eval command messages may only target the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsEvalCommandMessageV1 = z.infer<
  typeof BrowserDiagnosticsEvalCommandMessageV1Schema
>;

export const BrowserDiagnosticsEvalResultMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.evalResult'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    result: BrowserDiagnosticsEvalResultV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.result.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['result', 'viewId'],
        message: 'Eval result viewId must match message viewId.',
      });
    }
    if (message.result.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['result', 'navigationGeneration'],
        message: 'Eval result navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.result.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['result', 'tier'],
        message: 'Injected eval result messages may only publish the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsEvalResultMessageV1 = z.infer<
  typeof BrowserDiagnosticsEvalResultMessageV1Schema
>;

export const BrowserDiagnosticsGetPropertiesRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    propertyRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    objectId: IdSchema,
    objectGroupId: IdSchema,
    diagnosticsInteractionEnabled: z.literal(true),
  }));
export type BrowserDiagnosticsGetPropertiesRequestV1 = z.infer<
  typeof BrowserDiagnosticsGetPropertiesRequestV1Schema
>;

export const BrowserDiagnosticsObjectPropertyV1Schema = lazyZodSchema(() => z.strictObject({
    name: z.string(),
    value: BrowserDiagnosticsExpandedRemoteObjectV1Schema,
    enumerable: z._default(z.optional(z.boolean()), false),
  }));
export type BrowserDiagnosticsObjectPropertyV1 = z.infer<
  typeof BrowserDiagnosticsObjectPropertyV1Schema
>;

export const BrowserDiagnosticsGetPropertiesResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    propertyRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    status: z.enum(['completed', 'failed', 'blocked', 'collectorDegraded']),
    audited: z.literal(true),
    objectId: IdSchema,
    properties: z._default(z.optional(z.array(BrowserDiagnosticsObjectPropertyV1Schema)), []),
    errorCode: z.optional(BrowserDiagnosticUnavailableReasonV1Schema),
  }));
export const BrowserDiagnosticsGetPropertiesResultV1AnswerSchema: typeof BrowserDiagnosticsGetPropertiesResultV1Schema =
  createAnswerReadSchema(BrowserDiagnosticsGetPropertiesResultV1Schema);
export type BrowserDiagnosticsGetPropertiesResultV1 = z.infer<
  typeof BrowserDiagnosticsGetPropertiesResultV1Schema
>;

export const BrowserDiagnosticsGetPropertiesCommandMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.getPropertiesRequest'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    request: BrowserDiagnosticsGetPropertiesRequestV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.request.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['request', 'viewId'],
        message: 'Get-properties request viewId must match message viewId.',
      });
    }
    if (message.request.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['request', 'navigationGeneration'],
        message: 'Get-properties request navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.request.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['request', 'tier'],
        message: 'Injected get-properties command messages may only target the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsGetPropertiesCommandMessageV1 = z.infer<
  typeof BrowserDiagnosticsGetPropertiesCommandMessageV1Schema
>;

export const BrowserDiagnosticsGetPropertiesResultMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.getPropertiesResult'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    result: BrowserDiagnosticsGetPropertiesResultV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.result.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['result', 'viewId'],
        message: 'Get-properties result viewId must match message viewId.',
      });
    }
    if (message.result.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['result', 'navigationGeneration'],
        message: 'Get-properties result navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.result.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['result', 'tier'],
        message: 'Injected get-properties result messages may only publish the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsGetPropertiesResultMessageV1 = z.infer<
  typeof BrowserDiagnosticsGetPropertiesResultMessageV1Schema
>;

export const BrowserDiagnosticsReleaseObjectGroupRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    releaseRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    objectGroupId: IdSchema,
    diagnosticsInteractionEnabled: z.literal(true),
  }));
export type BrowserDiagnosticsReleaseObjectGroupRequestV1 = z.infer<
  typeof BrowserDiagnosticsReleaseObjectGroupRequestV1Schema
>;

export const BrowserDiagnosticsReleaseObjectGroupResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    releaseRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    status: z.enum(['completed', 'failed', 'blocked', 'collectorDegraded']),
    audited: z.literal(true),
    objectGroupId: IdSchema,
    errorCode: z.optional(BrowserDiagnosticUnavailableReasonV1Schema),
  }));
export const BrowserDiagnosticsReleaseObjectGroupResultV1AnswerSchema: typeof BrowserDiagnosticsReleaseObjectGroupResultV1Schema =
  createAnswerReadSchema(BrowserDiagnosticsReleaseObjectGroupResultV1Schema);
export type BrowserDiagnosticsReleaseObjectGroupResultV1 = z.infer<
  typeof BrowserDiagnosticsReleaseObjectGroupResultV1Schema
>;

export const BrowserDiagnosticsReleaseObjectGroupCommandMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.releaseObjectGroupRequest'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    request: BrowserDiagnosticsReleaseObjectGroupRequestV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.request.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['request', 'viewId'],
        message: 'Release-object-group request viewId must match message viewId.',
      });
    }
    if (message.request.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['request', 'navigationGeneration'],
        message: 'Release-object-group request navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.request.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['request', 'tier'],
        message: 'Injected release-object-group command messages may only target the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsReleaseObjectGroupCommandMessageV1 = z.infer<
  typeof BrowserDiagnosticsReleaseObjectGroupCommandMessageV1Schema
>;

export const BrowserDiagnosticsReleaseObjectGroupResultMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.releaseObjectGroupResult'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    result: BrowserDiagnosticsReleaseObjectGroupResultV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.result.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['result', 'viewId'],
        message: 'Release-object-group result viewId must match message viewId.',
      });
    }
    if (message.result.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['result', 'navigationGeneration'],
        message: 'Release-object-group result navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.result.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['result', 'tier'],
        message: 'Injected release-object-group result messages may only publish the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsReleaseObjectGroupResultMessageV1 = z.infer<
  typeof BrowserDiagnosticsReleaseObjectGroupResultMessageV1Schema
>;

export const BrowserDiagnosticsElementPickerActionV1Schema = lazyZodSchema(() => z.enum(['start', 'cancel']));
export type BrowserDiagnosticsElementPickerActionV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerActionV1Schema
>;

export const BrowserDiagnosticsElementPickerRectV1Schema = lazyZodSchema(() => z.strictObject({
    x: z.number(),
    y: z.number(),
    width: z.number().check(z.nonnegative()),
    height: z.number().check(z.nonnegative()),
  }));
export type BrowserDiagnosticsElementPickerRectV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerRectV1Schema
>;

export const BrowserDiagnosticsElementPickerRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    pickerRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    action: BrowserDiagnosticsElementPickerActionV1Schema,
    /** Finite hit-test in CSS viewport coordinates; omission starts the interactive picker. */
    point: z.optional(z.strictObject({ x: z.number(), y: z.number() })),
    /** Annotation hover requests a display-only hit test. */
    preview: z.optional(z.literal(true)),
    /** A committed point pick can request adjacent writable siblings for the Page Editor. */
    includeSiblings: z.optional(z.literal(true)),
    diagnosticsInteractionEnabled: z.literal(true),
  }));
export type BrowserDiagnosticsElementPickerRequestV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerRequestV1Schema
>;

export const BrowserDiagnosticsElementSourceLocationV1Schema = lazyZodSchema(() => z.strictObject({
    file: z.string().check(z.trim(), z.minLength(1)),
    line: z.optional(z.number().check(z.int(), z.positive())),
    column: z.optional(z.number().check(z.int(), z.positive())),
  }));
export type BrowserDiagnosticsElementSourceLocationV1 = z.infer<
  typeof BrowserDiagnosticsElementSourceLocationV1Schema
>;

const BrowserDiagnosticsPickedSiblingV1Schema = lazyZodSchema(() => z.strictObject({
    selectorPath: z.string().check(z.trim(), z.minLength(1)),
    tag: z.string().check(z.minLength(1)),
    role: z.string().check(z.minLength(1)),
    accessibleName: z.optional(z.string()),
  }));

export const BrowserDiagnosticsElementPickerResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    pickerRequestId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    tier: BrowserDiagnosticsEvalTierV1Schema,
    status: z.enum(['selected', 'cancelled', 'blocked', 'failed', 'collectorDegraded']),
    audited: z.literal(true),
    backendNodeRef: z.optional(IdSchema),
    selectorPath: z.optional(z.string().check(z.trim(), z.minLength(1))),
    rect: z.optional(BrowserDiagnosticsElementPickerRectV1Schema),
    accessibleName: z.optional(z.string()),
    tag: z.optional(z.string()),
    role: z.optional(z.string()),
    /** Omitted for ordinary picks. A requested sibling is null when it has no writable reference. */
    previous: z.optional(z.nullable(BrowserDiagnosticsPickedSiblingV1Schema)),
    next: z.optional(z.nullable(BrowserDiagnosticsPickedSiblingV1Schema)),
    /**
     * UB-7. The component that rendered the picked node and the source file it came from, read
     * from the framework metadata the page already exposes (React fiber). Absent whenever the page
     * is not a dev-build React tree — a picked element is still fully usable without them.
     */
    componentName: z.optional(z.string().check(z.trim(), z.minLength(1))),
    sourceLocation: z.optional(BrowserDiagnosticsElementSourceLocationV1Schema),
    errorCode: z.optional(BrowserDiagnosticUnavailableReasonV1Schema),
  }));
export const BrowserDiagnosticsElementPickerResultV1AnswerSchema: typeof BrowserDiagnosticsElementPickerResultV1Schema =
  createAnswerReadSchema(BrowserDiagnosticsElementPickerResultV1Schema);
export type BrowserDiagnosticsElementPickerResultV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerResultV1Schema
>;

export const BrowserDiagnosticsElementPickerCommandMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.elementPickerRequest'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    request: BrowserDiagnosticsElementPickerRequestV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.request.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['request', 'viewId'],
        message: 'Element-picker request viewId must match message viewId.',
      });
    }
    if (message.request.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['request', 'navigationGeneration'],
        message: 'Element-picker request navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.request.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['request', 'tier'],
        message: 'Injected element-picker command messages may only target the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsElementPickerCommandMessageV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerCommandMessageV1Schema
>;

export const BrowserDiagnosticsElementPickerResultMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.diagnostics.elementPickerResult'),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    collector: BrowserDiagnosticCollectorV1Schema,
    result: BrowserDiagnosticsElementPickerResultV1Schema,
  }).check(z.superRefine((message, context) => {
    if (message.result.viewId !== message.viewId) {
      context.addIssue({
        code: "custom",
        path: ['result', 'viewId'],
        message: 'Element-picker result viewId must match message viewId.',
      });
    }
    if (message.result.navigationGeneration !== message.navigationGeneration) {
      context.addIssue({
        code: "custom",
        path: ['result', 'navigationGeneration'],
        message: 'Element-picker result navigationGeneration must match message navigationGeneration.',
      });
    }
    if (message.result.tier !== 'injectedPage') {
      context.addIssue({
        code: "custom",
        path: ['result', 'tier'],
        message: 'Injected element-picker result messages may only publish the injectedPage tier.',
      });
    }
  })));
export type BrowserDiagnosticsElementPickerResultMessageV1 = z.infer<
  typeof BrowserDiagnosticsElementPickerResultMessageV1Schema
>;
