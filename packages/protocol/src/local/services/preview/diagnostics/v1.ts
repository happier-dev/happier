import { lazyZodSchema } from '../../../../lazyZodSchema.js';
import { z } from '../../../../zodRuntimePolicy.js';

import { isUnsafeTelemetryDataKey } from '../../../../common/sensitiveKeys.js';
import {
  redactDiagnosticsHeaders,
  redactDiagnosticsUrl,
} from '../../../../browser/diagnostics/egress/headers.js';

const IdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));

import {
  LocalServicePreviewDiagnosticReasonCodeV1Schema,
  type LocalServicePreviewDiagnosticReasonCodeV1,
} from './kinds.js';
export {
  LocalServicePreviewDiagnosticReasonCodeV1Schema,
  type LocalServicePreviewDiagnosticReasonCodeV1,
} from './kinds.js';

export const LocalServicePreviewDiagnosticSeverityV1Schema = lazyZodSchema(() => z.enum(['info', 'warning', 'error']));
export type LocalServicePreviewDiagnosticSeverityV1 = z.infer<
  typeof LocalServicePreviewDiagnosticSeverityV1Schema
>;

export const LocalServicePreviewDiagnosticScopeV1Schema = lazyZodSchema(() => z.enum([
  'privatePreview',
  'publicPreview',
  'previewProxy',
]));
export type LocalServicePreviewDiagnosticScopeV1 = z.infer<
  typeof LocalServicePreviewDiagnosticScopeV1Schema
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnsafeDiagnosticDetails(
  value: unknown,
  context: z.core.$RefinementCtx,
  path: readonly (string | number)[] = [],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectUnsafeDiagnosticDetails(item, context, [...path, index]));
    return;
  }
  if (!isRecord(value)) return;

  for (const [key, nested] of Object.entries(value)) {
    if (isUnsafeTelemetryDataKey(key)) {
      context.addIssue({
        code: "custom",
        path: [...path, key],
        message: 'Local service preview diagnostics must not contain bodies, payloads, cookies, tokens, headers, or grant material.',
      });
      continue;
    }
    rejectUnsafeDiagnosticDetails(nested, context, [...path, key]);
  }
}

export const LocalServicePreviewDiagnosticDetailsV1Schema = lazyZodSchema(() => z
  .record(z.string(), z.unknown()).check(z.superRefine(rejectUnsafeDiagnosticDetails)));
export type LocalServicePreviewDiagnosticDetailsV1 = z.infer<
  typeof LocalServicePreviewDiagnosticDetailsV1Schema
>;

export const LocalServicePreviewDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    code: LocalServicePreviewDiagnosticReasonCodeV1Schema,
    severity: LocalServicePreviewDiagnosticSeverityV1Schema,
    scope: LocalServicePreviewDiagnosticScopeV1Schema,
    previewId: z.optional(IdSchema),
    publicExposureId: z.optional(IdSchema),
    emittedAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
    details: z._default(z.optional(LocalServicePreviewDiagnosticDetailsV1Schema), {}),
  }));
export type LocalServicePreviewDiagnosticV1 = z.infer<typeof LocalServicePreviewDiagnosticV1Schema>;

export const LocalServicePreviewDiagnosticsV1Schema = lazyZodSchema(() => z.array(LocalServicePreviewDiagnosticV1Schema));
export type LocalServicePreviewDiagnosticsV1 = z.infer<typeof LocalServicePreviewDiagnosticsV1Schema>;

function diagnosticHeaderNames(value: unknown): readonly string[] {
  const names = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : isRecord(value)
      ? Object.keys(value)
      : [];
  const headers: Record<string, string> = {};
  for (const name of names) {
    headers[name] = 'present';
  }
  return Object.keys(redactDiagnosticsHeaders(headers)).sort();
}

function redactDiagnosticValue(key: string, value: unknown): unknown {
  const normalized = key.trim().toLowerCase();
  if (normalized === 'url' && typeof value === 'string') {
    return redactDiagnosticsUrl(value, { urlBase: 'http://preview.invalid' });
  }
  if (normalized === 'headers') {
    return diagnosticHeaderNames(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => redactDiagnosticValue(key, item))
      .filter((item) => item !== undefined);
  }
  if (isRecord(value)) {
    return redactLocalServicePreviewDiagnosticDetails(value);
  }
  if (typeof value === 'string' && value.length > 512) {
    return `${value.slice(0, 512)}...`;
  }
  return value;
}

export function redactLocalServicePreviewDiagnosticDetails(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const output: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (isUnsafeTelemetryDataKey(key)) continue;
    const redacted = redactDiagnosticValue(key, rawValue);
    if (redacted === undefined) continue;
    if (Array.isArray(redacted) && redacted.length === 0) continue;
    if (isRecord(redacted) && Object.keys(redacted).length === 0) continue;
    output[key] = redacted;
  }
  return output;
}
