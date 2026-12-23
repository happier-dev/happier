import type { OpenCodeServerDialect } from './dialect.js';

export function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

/** The durable V2 execution outcome carried by an idle history row. */
/** V2 may continue the same execution after a completed assistant message hits its output limit. */
export function canOpenCodeAssistantFinishSettleExecution(finish: string | null, dialect: OpenCodeServerDialect): boolean {
  return dialect !== 'v2' || finish !== 'length';
}

export function readOpenCodeV2IdleMessage(info: Readonly<Record<string, unknown>>) {
  if (info.type !== 'idle' && info.role !== 'idle') return null;
  const outcome = info.outcome;
  return {
    outcome: outcome === 'succeeded' || outcome === 'failed' || outcome === 'interrupted' ? outcome : null,
    error: info.error,
  };
}

/** OpenCode V1 names the error, while V2 tags it with a type. */
export function isOpenCodeNativeAbortError(value: unknown): boolean {
  const error = asRecord(value);
  return error?.name === 'MessageAbortedError' || error?.name === 'AbortError' || error?.type === 'aborted';
}

export function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// One plugin-scoped owner of the opaque-identifier rule; re-exported here so
// runtime-server callers keep their existing import path.
export { readNonBlankOpaqueIdentifier } from '../../../protocol/opaqueIdentifier.js';

export function normalizeNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const normalized = Math.trunc(value);
  return normalized >= 0 ? normalized : null;
}

export function readStringRecord(value: unknown): Readonly<Record<string, string | undefined>> {
  const record = asRecord(value);
  if (!record) return {};

  const entries: Array<[string, string | undefined]> = [];
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === 'string' || typeof raw === 'undefined') {
      entries.push([key, raw]);
    }
  }
  return Object.freeze(Object.fromEntries(entries));
}
