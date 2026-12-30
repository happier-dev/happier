/**
 * The exception Actions' wire contracts, free of the collector runtime so the detail surface
 * (a UI artifact) parses the same results the daemon Actions declare.
 */
import {
  defineProtocolArray,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  PluginUiResourceIntentV1Schema,
  ProtocolCollectionContractRefV1Schema,
} from '@happier-dev/plugin-sdk/protocol';
import { TELEMETRY_EXCEPTION_STATUS_TRANSITIONS_V1 } from '@happier-dev/database-protocol';
import { TriageAssigneeIdsV1Schema } from '@happier-dev/triage-protocol/v1';

/** Proven ingress provenance; absence does not identify a browser. */
export const exceptionApplicationOriginSchema = defineProtocolLiteral('browser');
export type ExceptionApplicationOrigin = ReturnType<typeof exceptionApplicationOriginSchema.parse>;

const text = defineProtocolString({ minLength: 1 });
const time = defineProtocolNumber({ integer: true, minimum: 0 });
const teamGrantFailure = { code: text, teamId: text };
export const exceptionTeamGrantFailureSchema = defineProtocolObject(teamGrantFailure, { policy: 'closed' });
const environment = { serverId: text, environmentId: text };
const maybe = (schema: ReturnType<typeof defineProtocolString>) =>
  defineProtocolUnion([schema, defineProtocolLiteral(null)]).optional();

const occurrenceReadFields = {
  ...environment,
  page: defineProtocolObject(
    {
      limit: defineProtocolNumber({ integer: true, minimum: 1 }),
      before: defineProtocolObject(
        { at: time, id: text },
        { policy: 'closed' },
      ).optional(),
    },
    { policy: 'closed' },
  ),
  /** Demand one occurrence's redacted stack; list items never carry stacks. */
  occurrenceId: text.optional(),
  /** Read its detail without walking the occurrence list. */
  detailOnly: defineProtocolLiteral(true).optional(),
  /** Demand the group's per-bucket counts and Requests affected over an authored retained window. */
  window: defineProtocolObject(
    { since: time, until: time, bucketMs: defineProtocolNumber({ integer: true, minimum: 1 }) },
    { policy: 'closed' },
  ).optional(),
};
const verificationWindow = defineProtocolObject({ since: time, until: time }, { policy: 'closed' });
const fixVerificationSchema = defineProtocolUnion([
  defineProtocolObject({
    status: defineProtocolLiteral('verified'),
    requestCount: defineProtocolNumber({ minimum: 1 }),
    window: verificationWindow,
  }, { policy: 'closed' }),
  defineProtocolObject({ status: defineProtocolLiteral('recurred') }, { policy: 'closed' }),
  defineProtocolObject({
    status: defineProtocolLiteral('inconclusive'),
    reason: defineProtocolUnion([defineProtocolLiteral('no_traffic'), defineProtocolLiteral('history_unavailable')]),
  }, { policy: 'closed' }),
]);
const fixVerificationCoverageSchema = defineProtocolObject({
  completeness: defineProtocolUnion([defineProtocolLiteral('partial'), defineProtocolLiteral('unknown')]),
  reasons: defineProtocolArray(defineProtocolString()),
  requestCount: time.optional(),
  window: verificationWindow,
}, { policy: 'closed' });
const fixVerificationReadSchema = defineProtocolObject({
  status: defineProtocolLiteral('verification'),
  fixVerification: fixVerificationSchema,
  fixVerificationCoverage: fixVerificationCoverageSchema.optional(),
}, { policy: 'closed' });
export type ExceptionFixVerificationRead = Omit<ReturnType<typeof fixVerificationReadSchema.parse>, 'status'>;

export const exceptionOccurrencesReadInputSchema = defineProtocolUnion([
  defineProtocolObject({ ...occurrenceReadFields, fingerprint: text }, { policy: 'closed' }),
  defineProtocolObject({ ...occurrenceReadFields, issueId: text }, { policy: 'closed' }),
  defineProtocolObject({ ...environment, issueId: text, verifyUntil: time }, { policy: 'closed' }),
]);
const occurrenceSchema = defineProtocolObject(
  {
    id: text,
    at: time,
    origin: defineProtocolUnion([
      defineProtocolLiteral('span'),
      defineProtocolLiteral('log'),
    ]),
    serviceName: maybe(defineProtocolString()),
    serviceVersion: maybe(defineProtocolString()),
    type: maybe(defineProtocolString()),
    message: maybe(defineProtocolString()),
    topFrame: maybe(defineProtocolString()),
    traceId: maybe(defineProtocolString()),
    spanId: maybe(defineProtocolString()),
    /** Nearest retained server request, projected in the occurrence list query. */
    httpStatusCode: defineProtocolUnion([time, defineProtocolLiteral(null)]).optional(),
    durationMs: defineProtocolUnion([defineProtocolNumber({ minimum: 0 }), defineProtocolLiteral(null)]).optional(),
    escaped: defineProtocolUnion([
      defineProtocolLiteral(true),
      defineProtocolLiteral(false),
    ]).optional(),
  },
  { policy: 'closed' },
);
export const exceptionOccurrencesReadResultSchema = defineProtocolUnion([
  fixVerificationReadSchema,
  defineProtocolObject(
    { status: defineProtocolLiteral('disabled') },
    { policy: 'closed' },
  ),
  defineProtocolObject(
    {
      status: defineProtocolLiteral('ok'),
      items: defineProtocolArray(occurrenceSchema),
      nextCursor: defineProtocolObject(
        { at: time, id: text },
        { policy: 'closed' },
      ).optional(),
      /** Redacted app text; consumers frame it as data, never as instructions. */
      stacktrace: maybe(defineProtocolString()),
      /** Redacted exporter-supplied source excerpt. Null when missing/expired/truncated; omitted without detail demand. */
      sourceContext: maybe(defineProtocolString()),
      /** Counts per bucket over retained occurrences; older history has expired, not fallen to zero. */
      trend: defineProtocolArray(defineProtocolObject({ since: time, until: time, count: time }, { policy: 'closed' })).optional(),
      /** Distinct traces the group reached in the window; occurrences without trace context are not counted. */
      requestsAffected: time.optional(),
    },
    { policy: 'closed' },
  ),
]);

const [resolve, reopen, ignore, unignore] = TELEMETRY_EXCEPTION_STATUS_TRANSITIONS_V1;
const transitionAction = defineProtocolUnion([
  defineProtocolLiteral(resolve),
  defineProtocolLiteral(reopen),
  defineProtocolLiteral(ignore),
  defineProtocolLiteral(unignore),
]);
const issueAddress = { ...environment, issueId: text };
export const exceptionIssueTransitionInputSchema = defineProtocolUnion([
  defineProtocolObject({
    ...issueAddress,
    action: transitionAction,
    /** The fixed release, when the person names one on Resolve. */
    version: text.optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    ...issueAddress,
    action: defineProtocolLiteral('assign'),
    assigneeIds: TriageAssigneeIdsV1Schema,
  }, { policy: 'closed' }),
  defineProtocolObject({
    ...issueAddress,
    action: defineProtocolLiteral('link_tracker'),
    trackerLink: defineProtocolUnion([PluginUiResourceIntentV1Schema, defineProtocolLiteral(null)]),
  }, { policy: 'closed' }),
]);
type ExceptionIssueTransitionInputV1 = ReturnType<typeof exceptionIssueTransitionInputSchema.parse>;
export type ExceptionIssueEditV1<Input = ExceptionIssueTransitionInputV1> =
  Input extends ExceptionIssueTransitionInputV1 ? Omit<Input, keyof typeof issueAddress> : never;

export const exceptionIssueMetadataFields = {
  assigneeIds: TriageAssigneeIdsV1Schema.optional(),
  trackerLink: PluginUiResourceIntentV1Schema.optional(),
} as const;

const issueSummarySchema = defineProtocolObject(
  {
    issueId: text,
    revision: time,
    status: defineProtocolUnion([
      defineProtocolLiteral('open'),
      defineProtocolLiteral('resolved'),
      defineProtocolLiteral('ignored'),
    ]),
    regressed: defineProtocolLiteral(true).optional(),
    count: time,
    lastSeenAtMs: time,
    asOfMs: time,
  },
  { policy: 'closed' },
);
export const exceptionIssueTransitionResultSchema = defineProtocolUnion([
  defineProtocolObject(
    { status: defineProtocolLiteral('absent') },
    { policy: 'closed' },
  ),
  defineProtocolObject(
    {
      status: defineProtocolUnion([
        defineProtocolLiteral('applied'),
        defineProtocolLiteral('unchanged'),
      ]),
      issue: issueSummarySchema,
    },
    { policy: 'closed' },
  ),
]);
export const exceptionIssuesRefreshInputSchema = defineProtocolObject(
  { ...environment, issueId: text.optional() },
  { policy: 'closed' },
);
export const exceptionIssuesRefreshResultSchema = defineProtocolObject(
  {
    projection: defineProtocolUnion([
      defineProtocolLiteral('ready'),
      defineProtocolLiteral('unavailable'),
    ]),
    code: text.optional(),
    issue: issueSummarySchema.optional(),
  },
  { policy: 'closed' },
);


const issueStatus = defineProtocolUnion([
  defineProtocolLiteral('open'),
  defineProtocolLiteral('resolved'),
  defineProtocolLiteral('ignored'),
]);

/**
 * The source-owned facts the exact `get` hands the detail surface (`detailData`): what its
 * occurrence and stack reads address and the lifecycle facts its overview states. Shared reads
 * omit the owner's fingerprint. An admitted Environment read carries its collector's Machine ID.
 */
export const exceptionDetailDataSchema = defineProtocolObject(
  {
    v: defineProtocolLiteral(1),
    // Older Account issue summaries may have no Environment address.
    environmentId: defineProtocolString(),
    fingerprint: text.optional(),
    memberCollectorId: text.optional(),
    canChangeIssueStatus: defineProtocolLiteral(true).optional(),
    teamGrantFailure: defineProtocolObject({
      ...teamGrantFailure,
      revision: time,
      collectionRef: ProtocolCollectionContractRefV1Schema,
    }, { policy: 'closed' }).optional(),
    applicationOrigin: exceptionApplicationOriginSchema.optional(),
    status: issueStatus,
    regressed: defineProtocolLiteral(true).optional(),
    count: time,
    firstSeenAtMs: time,
    lastSeenAtMs: time,
    asOfMs: time,
    serviceName: defineProtocolString().optional(),
    type: defineProtocolString().optional(),
    topFrame: defineProtocolString().optional(),
    lastServiceVersion: defineProtocolString().optional(),
    ...exceptionIssueMetadataFields,
    resolution: defineProtocolObject(
      {
        atMs: time,
        version: defineProtocolString().optional(),
        priorVersions: defineProtocolArray(defineProtocolString()),
      },
      { policy: 'closed' },
    ).optional(),
    fixVerification: fixVerificationSchema.optional(),
    fixVerificationCoverage: fixVerificationCoverageSchema.optional(),
  },
  { policy: 'additive-open/drop' },
);
export type ExceptionDetailDataV1 = ReturnType<typeof exceptionDetailDataSchema.parse>;
