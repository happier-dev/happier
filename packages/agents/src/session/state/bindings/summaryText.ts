import type { SessionMetadata } from '@happier-dev/protocol';
import { hasSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { resolveTimestampedFieldUpdate, type TimestampedFieldStaleBehavior } from '../policies/timestampedFieldUpdate.js';
import type { SessionStateBinding, SessionStateFieldWriteValue, SessionStateStoredValue } from '../_types.js';

type MetadataRecord = Record<string, unknown>;

function isRecord(value: unknown): value is MetadataRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSummary(metadata: SessionMetadata): MetadataRecord | null {
  const summary = metadata.summary;
  return isRecord(summary) ? summary : null;
}

function readSummaryTextValue(metadata: SessionMetadata): SessionStateStoredValue<'display.title'> {
  const summary = readSummary(metadata);
  const text = typeof summary?.text === 'string' ? summary.text : null;
  const updatedAt = typeof summary?.updatedAt === 'number' && Number.isFinite(summary.updatedAt)
    ? summary.updatedAt
    : null;

  return {
    value: text,
    updatedAt,
  };
}

export const summaryTextBinding: SessionStateBinding<'display.title'> = {
  read: readSummaryTextValue,
  write: (metadata, update) => {
    const current = readSummaryTextValue(metadata);
    const rawValue = update.value;
    const structuredValue = typeof rawValue === 'object' && rawValue !== null && !Array.isArray(rawValue)
      ? rawValue as Extract<SessionStateFieldWriteValue<'display.title'>, object>
      : null;
    // Canonical occupancy includes an explicit empty value; usable-title detection also covers legacy names.
    if (structuredValue?.preserveExistingValue === true
      && (current.value !== null || hasSessionTitleInMetadata(metadata))) return metadata;
    const title = structuredValue ? structuredValue.title : rawValue;
    const candidate = {
      value: title,
      updatedAt: update.updatedAt ?? structuredValue?.updatedAt ?? Date.now(),
    };
    const staleBehavior: TimestampedFieldStaleBehavior =
      update.staleBehavior ?? structuredValue?.staleBehavior ?? 'bump-if-value-changed';

    const resolved = resolveTimestampedFieldUpdate({
      current: current.value === null
        ? null
        : { value: current.value, updatedAt: current.updatedAt ?? 0 },
      candidate,
      staleBehavior,
    });

    if (!resolved.accepted) return metadata;

    const summary = readSummary(metadata);
    const { source: _previousSource, ...summaryFields } = summary ?? {};
    return {
      ...metadata,
      summary: {
        ...summaryFields,
        text: resolved.value,
        updatedAt: resolved.updatedAt,
        ...(structuredValue?.source ? { source: structuredValue.source } : {}),
      },
    };
  },
};

export function createSummaryTextMetadataUpdater(params: Readonly<{
  title: string;
  updatedAt?: number;
  staleBehavior?: TimestampedFieldStaleBehavior;
}>): <TMetadata extends SessionMetadata>(metadata: TMetadata) => TMetadata {
  const candidate = {
    value: params.title,
    updatedAt: params.updatedAt ?? Date.now(),
  };
  const staleBehavior = params.staleBehavior ?? 'drop';

  return <TMetadata extends SessionMetadata>(metadata: TMetadata): TMetadata => {
    const current = summaryTextBinding.read(metadata);
    const resolved = resolveTimestampedFieldUpdate({
      current: current.value === null
        ? null
        : { value: current.value, updatedAt: current.updatedAt ?? 0 },
      candidate,
      staleBehavior,
    });

    if (!resolved.accepted) {
      return metadata;
    }

    return summaryTextBinding.write(metadata, {
      value: resolved.value,
      updatedAt: resolved.updatedAt,
    }) as TMetadata;
  };
}
