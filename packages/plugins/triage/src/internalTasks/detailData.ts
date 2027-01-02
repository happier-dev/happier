import {
  ResourceCallerAccessV1ProtocolSchema, TodoAcceptanceActorV1ProtocolSchema, TodoAssigneeV1ProtocolSchema, TodoClaimAttemptBindingV1ProtocolSchema,
  WorkerKeptArtifactAddressV1ProtocolSchema, defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';

import { TriageSourceReadSessionLinksResultV1Schema, type TriageDetailSurfaceInputV1, type TriageEntryRefV1, type TriageSourceSessionLinksSliceV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskListProjection } from './listProjection.js';
import { readDiscussionTaskBody } from '../ui/detail/formatDiscussionTaskBody.js';

type TodoClaimAttemptBindingV1 = ReturnType<typeof TodoClaimAttemptBindingV1ProtocolSchema.parse>;

/**
 * A Happier Task's exact-read `detailData` (written by `taskGetResult` in `source.ts`): its canonical state, the
 * Run that last worked on it, and its live claim. The detail reads it back through this one reader; anything else is
 * no fact.
 */
export type InternalTaskDetailLinkV1 = Readonly<{ url: string; title?: string }>;
type InternalTaskDetailAccessV1 = ReturnType<typeof ResourceCallerAccessV1ProtocolSchema.parse>;

const earlierResultSchema = defineProtocolObject({
  by: TodoClaimAttemptBindingV1ProtocolSchema,
  version: defineProtocolNumber({ integer: true, minimum: 0 }),
  addedAtSave: defineProtocolLiteral(true).optional(),
  report: defineProtocolString().optional(),
  branch: defineProtocolString({ minLength: 1 }).optional(),
  runLink: defineProtocolObject({
    sessionId: defineProtocolString({ minLength: 1 }),
    runId: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }).optional(),
  pullRequestUrl: defineProtocolString({ minLength: 1 }).optional(),
  pullRequestHeadSha: defineProtocolString({ minLength: 1 }).optional(),
  results: defineProtocolArray(WorkerKeptArtifactAddressV1ProtocolSchema).optional(),
}, { policy: 'closed' });

const acceptanceSchema = defineProtocolObject({
  /** The returned edition a yes is for. */
  returnVersion: defineProtocolNumber({ integer: true, minimum: 0 }),
  asked: defineProtocolLiteral(true).optional(),
  by: TodoAcceptanceActorV1ProtocolSchema.optional(),
  mergeOnly: defineProtocolLiteral(true).optional(),
  /** Only an earlier edition was accepted. */
  earlier: defineProtocolLiteral(true).optional(),
  pullRequest: defineProtocolUnion([defineProtocolLiteral('open'), defineProtocolLiteral('merged')]).optional(),
  deployment: defineProtocolUnion([defineProtocolLiteral('waiting'), defineProtocolLiteral('clean'), defineProtocolLiteral('regression')]).optional(),
}, { policy: 'closed' });
export type InternalTaskAcceptanceV1 = ReturnType<typeof acceptanceSchema.parse>;
export type InternalTaskEarlierResultV1 = ReturnType<typeof earlierResultSchema.parse>;

const discussionQuoteAuthorsSchema = defineProtocolArray(defineProtocolObject({
  name: defineProtocolString({ minLength: 1 }),
  accountId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' }));

const askSchema = defineProtocolObject({
  to: defineProtocolString({ minLength: 1 }),
  by: defineProtocolString({ minLength: 1 }),
  at: defineProtocolNumber(),
  accessBefore: defineProtocolUnion([defineProtocolLiteral('none'), defineProtocolLiteral('view')]).optional(),
  answer: defineProtocolUnion([defineProtocolLiteral('taken'), defineProtocolLiteral('not_now')]).optional(),
  answeredAt: defineProtocolNumber().optional(),
  // The Ask can carry more than this page reads, such as the Review that goes along.
}, { policy: 'additive-open/drop' });
/** The Task was given to a person: who asked whom, and the answer. */
export function readInternalTaskAskV1(task: object): ReturnType<typeof askSchema.parse> | undefined {
  const ask = askSchema.safeParse('ask' in task ? task.ask : undefined);
  return ask.success ? ask.data : undefined;
}

export type InternalTaskDetailDataV1 = Readonly<{
  /** Added for this viewer's mounted Notes surface from the admitted Discussion read. */
  discussionQuoteAuthors?: ReturnType<typeof discussionQuoteAuthorsSchema.parse>;
  /** The page shows the messages its notes begin with at its top, so the mounted Notes surface leaves them out. */
  quotesAtTop?: true;
  state?: string;
  lastAttemptFailed?: true;
  savedJobLeadSessionId?: string;
  startWorkspaceRefId?: string;
  startedByWorkflowRunId?: string;
  group?: true;
  /** A worker returned it or handed it over. */
  hasEarlierWork?: true;
  notes?: string;
  howTested?: string;
  access?: InternalTaskDetailAccessV1;
  links?: readonly InternalTaskDetailLinkV1[];
  runLink?: Readonly<{ sessionId: string; runId: string }>;
  /** The Task was given to a person: who asked whom, and the answer. */
  ask?: ReturnType<typeof askSchema.parse>;
  canChooseSavedLead?: true;
  /** The returned attempt's facts; the live claim is represented separately. */
  earlierResult?: InternalTaskEarlierResultV1;
  returnedAtMs?: number;
  completedBy?: Exclude<ReturnType<typeof TodoAcceptanceActorV1ProtocolSchema.parse>, { kind: 'workflowRun' }>;
  /** Whether the latest returned edition waits for a yes, or who gave it. */
  acceptance?: InternalTaskAcceptanceV1;
  sessionLinks?: Exclude<TriageSourceSessionLinksSliceV1, { kind: 'failed' }>;
  /** The Task's assignee is an Agent, not a person: the Session it works in, when the assignment names one. */
  assignedAgent?: Readonly<{ sessionId?: string }>;
  pause?: Readonly<{
    taskId: string;
    title?: string;
    at: number;
    by: ReturnType<typeof TodoAssigneeV1ProtocolSchema.parse>;
    reason?: string;
    limitReached?: true;
  }>;
  pauseAccess?: InternalTaskDetailAccessV1;
  /** The attempt still holding the Task; its release is read from that Session's own facts. */
  claim?: Readonly<{ attemptBinding: TodoClaimAttemptBindingV1; claimedAt?: number }>;
}>;

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function readLinks(value: unknown): readonly InternalTaskDetailLinkV1[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const links: InternalTaskDetailLinkV1[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!nonEmptyString(record.url)) continue;
    links.push({ url: record.url, ...(nonEmptyString(record.title) ? { title: record.title } : {}) });
  }
  return links;
}

export function readInternalTaskDetailDataV1(
  value: unknown,
): InternalTaskDetailDataV1 | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const record = value as Record<string, unknown>;
  const pauseAccess = ResourceCallerAccessV1ProtocolSchema.safeParse(record.pauseAccess);
  const access = ResourceCallerAccessV1ProtocolSchema.safeParse(record.access);
  const discussionQuoteAuthors = discussionQuoteAuthorsSchema.safeParse(record.discussionQuoteAuthors);
  const earlierResult = earlierResultSchema.safeParse(record.earlierResult);
  const ask = readInternalTaskAskV1(record);
  const acceptance = acceptanceSchema.safeParse(record.acceptance);
  const completedBy = TodoAcceptanceActorV1ProtocolSchema.safeParse(record.completedBy);
  const sessionLinks = TriageSourceReadSessionLinksResultV1Schema.safeParse(record.sessionLinks);
  const links = readLinks(record.links);
  const link = record.runLink;
  const runLink =
    link !== null &&
    typeof link === 'object' &&
    !Array.isArray(link) &&
    nonEmptyString((link as Record<string, unknown>).sessionId) &&
    nonEmptyString((link as Record<string, unknown>).runId)
      ? {
          sessionId: (link as { sessionId: string }).sessionId,
          runId: (link as { runId: string }).runId,
        }
      : undefined;
  const agent = record.assignedAgent !== null && typeof record.assignedAgent === 'object' && !Array.isArray(record.assignedAgent)
    ? (record.assignedAgent as Record<string, unknown>) : undefined;
  const claim = record.claim !== null && typeof record.claim === 'object' && !Array.isArray(record.claim)
    ? (record.claim as Record<string, unknown>) : undefined;
  const attemptBinding = claim === undefined ? undefined : TodoClaimAttemptBindingV1ProtocolSchema.safeParse(claim.attemptBinding);
  const pause = record.pause !== null && typeof record.pause === 'object' && !Array.isArray(record.pause)
    ? record.pause as Record<string, unknown> : undefined;
  const pausedBy = TodoAssigneeV1ProtocolSchema.safeParse(pause?.by);
  return {
    ...(pause !== undefined && nonEmptyString(pause.taskId) && typeof pause.at === 'number' && Number.isFinite(pause.at)
      && pausedBy.success ? { pause: { taskId: pause.taskId, at: pause.at, by: pausedBy.data,
        ...(nonEmptyString(pause.title) ? { title: pause.title } : {}),
        ...(typeof pause.reason === 'string' ? { reason: pause.reason } : {}),
        ...(pause.limitReached === true ? { limitReached: true } : {}) } } : {}),
    ...(nonEmptyString(record.state) ? { state: record.state } : {}),
    ...(record.lastAttemptFailed === true ? { lastAttemptFailed: true as const } : {}),
    ...(nonEmptyString(record.startedByWorkflowRunId) ? { startedByWorkflowRunId: record.startedByWorkflowRunId } : {}),
    ...(nonEmptyString(record.startWorkspaceRefId) ? { startWorkspaceRefId: record.startWorkspaceRefId } : {}),
    ...(nonEmptyString(record.savedJobLeadSessionId) ? { savedJobLeadSessionId: record.savedJobLeadSessionId } : {}),
    ...(record.group === true ? { group: true as const } : {}),
    ...(record.hasEarlierWork === true ? { hasEarlierWork: true } : {}),
    ...(typeof record.notes === 'string' ? { notes: record.notes } : {}),
    ...(typeof record.howTested === 'string' ? { howTested: record.howTested } : {}),
    ...(pauseAccess.success ? { pauseAccess: pauseAccess.data } : {}),
    ...(access.success ? { access: access.data } : {}),
    ...(discussionQuoteAuthors.success ? { discussionQuoteAuthors: discussionQuoteAuthors.data } : {}),
    ...(record.quotesAtTop === true ? { quotesAtTop: true } : {}),
    ...(links === undefined ? {} : { links }),
    ...(runLink === undefined ? {} : { runLink }),
    ...(ask === undefined ? {} : { ask }),
    ...(record.canChooseSavedLead === true ? { canChooseSavedLead: true } : {}),
    ...(earlierResult.success ? { earlierResult: earlierResult.data,
      ...(typeof record.returnedAtMs === 'number' && Number.isFinite(record.returnedAtMs) ? { returnedAtMs: record.returnedAtMs } : {}),
    } : {}),
    ...(acceptance.success ? { acceptance: acceptance.data } : {}),
    ...(completedBy.success && completedBy.data.kind !== 'workflowRun' ? { completedBy: completedBy.data } : {}),
    ...(sessionLinks.success && sessionLinks.data.kind === 'complete' ? { sessionLinks: sessionLinks.data } : {}),
    ...(agent === undefined ? {} : { assignedAgent: nonEmptyString(agent.sessionId) ? { sessionId: agent.sessionId } : {} }),
    ...(attemptBinding?.success !== true ? {} : { claim: { attemptBinding: attemptBinding.data,
      ...(typeof claim?.claimedAt === 'number' ? { claimedAt: claim.claimedAt } : {}) } }),
  };
}

/** Pass only the identities used in the notes to the separately bundled native Task surface. */
export function withInternalTaskDiscussionQuoteAuthors(
  input: TriageDetailSurfaceInputV1,
  accounts: ReadonlyMap<string, string> | undefined,
): TriageDetailSurfaceInputV1 {
  const data = input.detailData;
  if (!accounts?.size || !data || typeof data !== 'object' || !('notes' in data) || typeof data.notes !== 'string') return input;
  const names = new Set(readDiscussionTaskBody(data.notes).quotes.map(quote => quote.author));
  const discussionQuoteAuthors = [...names].flatMap(name => {
    const accountId = accounts.get(name);
    return accountId === undefined ? [] : [{ name, accountId }];
  });
  return discussionQuoteAuthors.length === 0 ? input : { ...input, detailData: { ...data, discussionQuoteAuthors } };
}

/** The page's top shows the messages the notes begin with: the mounted Notes surface keeps to the person's own words. */
export function withInternalTaskQuotesAtTop(input: TriageDetailSurfaceInputV1): TriageDetailSurfaceInputV1 {
  const data = input.detailData;
  return data === null || typeof data !== 'object' || Array.isArray(data) ? input : { ...input, detailData: { ...data, quotesAtTop: true } };
}

export function projectInternalTaskExactListEntryV1(
  read: Readonly<{ detailData?: unknown; taskVersion?: number }>,
  entryRef: TriageEntryRefV1,
  sourceInstanceId: string,
): InternalTaskListProjection['entries'][number] | undefined {
  const detail = readInternalTaskDetailDataV1(read.detailData);
  if (detail?.sessionLinks?.kind !== 'complete') return undefined;
  const { claim, hasEarlierWork, savedJobLeadSessionId } = detail;
  return {
    entryRef,
    result: { kind: 'complete', links: detail.sessionLinks.links.map(({ localRef: _localRef, ...link }) => ({
      ...link, entryRef, sourceInstanceId,
    })),
    // Names what this reading covers; without it readers take the links for an older, incomplete reply.
    lanes: [{ source: entryRef.source, sourceInstanceId, displayLabel: sourceInstanceId, kindIds: [entryRef.kindId],
      health: { kind: 'complete' } }] },
    ...(claim === undefined || read.taskVersion === undefined ? {} : { claim: { ...claim, version: read.taskVersion } }),
    ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
    ...(savedJobLeadSessionId === undefined ? {} : { savedJobLeadSessionId }),
  };
}
