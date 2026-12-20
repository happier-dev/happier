import { defineAccountCollection, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import {
  defineProtocolArray,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import type { CaptureExceptionGroup } from '../store/capture.js';
import { exceptionApplicationOriginSchema, exceptionIssueMetadataFields, exceptionTeamGrantFailureSchema, type ExceptionIssueEditV1 } from './contracts.js';

const millis = () => defineProtocolNumber({ integer: true, minimum: 0 });
const status = defineProtocolUnion([
  defineProtocolLiteral('open'),
  defineProtocolLiteral('resolved'),
  defineProtocolLiteral('ignored'),
]);
const resolutionSchema = defineProtocolObject(
  {
    atMs: millis(),
    /** The fixed release the person named, when they named one. */
    version: defineProtocolString().optional(),
    /** Releases already seen when resolving; their late traffic never reopens the issue. */
    priorVersions: defineProtocolArray(defineProtocolString()),
  },
  { policy: 'closed' },
);

const environmentIssueFields = {
  id: defineProtocolString(),
  environmentId: defineProtocolString(),
  applicationOrigin: exceptionApplicationOriginSchema.optional(),
  title: defineProtocolString(),
  serviceName: defineProtocolString().optional(),
  type: defineProtocolString().optional(),
  topFrame: defineProtocolString().optional(),
  status,
  regressed: defineProtocolLiteral(true).optional(),
  count: millis(),
  firstSeenAtMs: millis(),
  lastSeenAtMs: millis(),
  asOfMs: millis(),
  ...exceptionIssueMetadataFields,
  lastServiceVersion: defineProtocolString().optional(),
  resolution: resolutionSchema.optional(),
  createdAtMs: millis(),
  updatedAtMs: millis(),
};

/** Member issue metadata excludes the collector address and Account-only sharing diagnostics. */
export const environmentIssueRecordSchema = defineProtocolObject(environmentIssueFields, { policy: 'closed' });
export type EnvironmentIssueRecord = ReturnType<typeof environmentIssueRecordSchema.parse>;

const id = defineProtocolString({ minLength: 1 });
const scope = { serverId: id, environmentId: id };
const issueLimit = defineProtocolNumber({ integer: true, minimum: 1, maximum: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 });
export const environmentIssuesInputSchema = defineProtocolUnion([
  defineProtocolObject({ ...scope, selection: defineProtocolLiteral('page'), limit: issueLimit,
    cursor: id.optional() }, { policy: 'closed' }),
  defineProtocolObject({ ...scope, selection: defineProtocolLiteral('exact'), issueId: id }, { policy: 'closed' }),
]);

export const environmentIssuesResultSchema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('page'),
    items: defineProtocolArray(environmentIssueRecordSchema), nextCursor: id.optional(),
    changeCursor: defineProtocolNumber({ integer: true, minimum: 0 }).optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('present'), item: environmentIssueRecordSchema }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('absent') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('disabled') }, { policy: 'closed' }),
]);

/**
 * One native issue: Account data (D30), private on E2EE Accounts. Only the
 * Environment id, which the server already knows, is server-readable.
 * Occurrences and stacks never enter this record; they stay on the collector.
 */
export const TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX = 'by-environment';
export const TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 = defineAccountCollection(
  {
    id: 'exception-issues',
    schemaVersion: 1,
    schema: defineProtocolObject(
      {
        ...environmentIssueFields,
        fingerprint: defineProtocolString(),
        teamGrantFailure: exceptionTeamGrantFailureSchema.optional(),
      },
      { policy: 'closed' },
    ),
    rowIdField: 'id',
    serverReadable: ['environmentId', 'id'],
    identityFields: ['id'],
    indexes: [
      {
        id: TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX,
        fields: [
          { field: 'environmentId', direction: 'asc' },
          { field: 'id', direction: 'asc' },
        ],
      },
    ],
  },
);
export type ExceptionIssueRecord = ReturnType<
  typeof TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.schema.parse
>;
/** Only these reach Automations/attention; count and last-seen changes never do. */
export type ExceptionIssuePhase = 'open' | 'resolved';

function title(group: Pick<CaptureExceptionGroup, 'type' | 'message'>): string {
  const message = group.message?.trim();
  if (!group.type || !message) return group.type ?? (message || 'Exception');
  // Many SDKs repeat the type as the message, or start the message with it: the type is said once.
  if (message === group.type || message.startsWith(`${group.type}: `)) return message;
  return `${group.type}: ${message}`;
}

function summary(group: CaptureExceptionGroup, now: number) {
  return {
    title: title(group),
    ...(group.applicationOrigin ? { applicationOrigin: group.applicationOrigin } : {}),
    count: group.count,
    firstSeenAtMs: group.firstAt,
    lastSeenAtMs: group.lastAt,
    asOfMs: now,
    ...(group.serviceName ? { serviceName: group.serviceName } : {}),
    ...(group.type ? { type: group.type } : {}),
    ...(group.topFrame ? { topFrame: group.topFrame } : {}),
    ...(group.lastServiceVersion
      ? { lastServiceVersion: group.lastServiceVersion }
      : {}),
  };
}

export function openExceptionIssue(
  input: Readonly<{
    id: string;
    environmentId: string;
    group: CaptureExceptionGroup;
    now: number;
  }>,
): ExceptionIssueRecord {
  return {
    id: input.id,
    environmentId: input.environmentId,
    fingerprint: input.group.fingerprint,
    status: 'open',
    ...summary(input.group, input.now),
    createdAtMs: input.now,
    updatedAtMs: input.now,
  };
}

/** Refresh the occurrence summary and its as-of time while preserving lifecycle. */
export function refreshExceptionIssue(
  record: ExceptionIssueRecord,
  group: CaptureExceptionGroup,
  now: number,
): ExceptionIssueRecord {
  const {
    serviceName: _s,
    type: _t,
    topFrame: _f,
    lastServiceVersion: _v,
    ...lifecycle
  } = record;
  const facts = summary(group, now);
  const unchanged = record.count === facts.count && record.firstSeenAtMs === facts.firstSeenAtMs
    && record.lastSeenAtMs === facts.lastSeenAtMs && record.title === facts.title
    && record.serviceName === facts.serviceName && record.type === facts.type
    && record.topFrame === facts.topFrame && record.lastServiceVersion === facts.lastServiceVersion
    && (facts.applicationOrigin === undefined || record.applicationOrigin === facts.applicationOrigin);
  return unchanged ? record : { ...lifecycle, ...facts, updatedAtMs: now };
}

/**
 * A resolved issue regresses only on a qualifying recurrence: after the
 * resolution, from a release not already seen before it. Unknown release counts
 * as a recurrence with unknown release. Ignored issues stay ignored.
 */
export function isQualifyingRecurrence(
  record: ExceptionIssueRecord,
  occurrence: Readonly<{ at: number; serviceVersion?: string | null }>,
): boolean {
  if (
    record.status !== 'resolved' ||
    !record.resolution ||
    occurrence.at <= record.resolution.atMs
  )
    return false;
  return (
    occurrence.serviceVersion == null ||
    !record.resolution.priorVersions.includes(occurrence.serviceVersion)
  );
}

export function regressExceptionIssue(
  record: ExceptionIssueRecord,
  group: CaptureExceptionGroup,
  now: number,
): ExceptionIssueRecord {
  // The resolution it came back from stays on the reopened issue: it is what "came back after it was resolved in
  // v1.42" and the Resolved in tile say. A later Resolve replaces it; Reopen and Ignore clear it.
  return { ...refreshExceptionIssue(record, group, now), status: 'open', regressed: true };
}

export function transitionExceptionIssue(
  record: ExceptionIssueRecord,
  edit: ExceptionIssueEditV1,
  input: Readonly<{
    now: number;
    priorVersions: readonly string[];
  }>,
): { record: ExceptionIssueRecord; phase?: ExceptionIssuePhase } | null {
  if (edit.action === 'assign') {
    const assigneeIds = [...new Set(edit.assigneeIds)];
    const { assigneeIds: current, ...rest } = record;
    if (assigneeIds.length === (current?.length ?? 0) && assigneeIds.every((id, index) => id === current?.[index])) return null;
    return { record: { ...rest, updatedAtMs: input.now, ...(assigneeIds.length === 0 ? {} : { assigneeIds }) } };
  }
  if (edit.action === 'link_tracker') {
    const { trackerLink: current, ...rest } = record;
    const { trackerLink } = edit;
    if (trackerLink?.kind === current?.kind && trackerLink?.url === current?.url) return null;
    return { record: { ...rest, updatedAtMs: input.now, ...(trackerLink === null ? {} : { trackerLink }) } };
  }
  const { resolution: _resolution, regressed: _regressed, ...rest } = record;
  switch (edit.action) {
    case 'resolve':
      if (record.status === 'resolved') return null;
      return {
        phase: 'resolved',
        record: {
          ...rest,
          status: 'resolved',
          updatedAtMs: input.now,
          resolution: {
            atMs: input.now,
            ...(edit.version ? { version: edit.version } : {}),
            priorVersions: [...new Set(input.priorVersions)].filter(
              (version) => version !== edit.version,
            ),
          },
        },
      };
    case 'reopen':
      if (record.status !== 'resolved') return null;
      return {
        phase: 'open',
        record: { ...rest, status: 'open', updatedAtMs: input.now },
      };
    case 'ignore':
      if (record.status === 'ignored') return null;
      return { record: { ...rest, status: 'ignored', updatedAtMs: input.now } };
    case 'unignore':
      if (record.status !== 'ignored') return null;
      return { record: { ...rest, status: 'open', updatedAtMs: input.now } };
  }
}
