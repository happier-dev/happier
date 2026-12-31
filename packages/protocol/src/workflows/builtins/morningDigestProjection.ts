import type { NotificationsNotifyMeInputV1 } from '../../account/notifications/notifyMeV1.js';
import type { ActionExecuteResult } from '../../actions/actionExecutionResult.js';
import { bindPresentUserActionConfirmationV1 } from '../../actions/executor/approvalReview.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../../actions/notificationConfigurationActionIds.js';
import type { HealthCheckAlertChannelV1 } from '../../deployments/healthCheckSourceV1.js';
import { InboxDecisionsResultV1Schema, type InboxDecisionRowV1 } from '../../actions/appShellActionFamily.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { ArtifactActionOutputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import { matchesReturnedResultSelectionV1, readArtifactReturnedV1, readReturnedBodyVersionV1, readReturnedSessionIdV1 } from '../../artifacts/artifactReturnedV1.js';
import { parseSessionAwarenessListResultV1 } from '../../sessions/awareness/action.js';
import { SessionAwarenessProjectionV1Schema, type SessionAwarenessProjectionV1 } from '../../sessions/awareness/projectionV1.js';
import { SessionRecapActionResultV1Schema, type SessionRecap } from '../../sessions/awareness/recap.js';
import { WorkflowRunListResultV1Schema, type WorkflowRunListResultV1,
  type WorkflowRunGetResultV1, type WorkflowInvocationListResultV1 } from '../actionsV1.js';
import { isMorningDigestWorkflowV1, MORNING_DIGEST_DECISIONS, MORNING_DIGEST_LEAD_READS,
  MORNING_DIGEST_RETURNED, readMorningDigestLeadsV1 } from './morningDigest.js';

type SessionLink = Readonly<{ kind: 'session'; sessionId: string; requestId?: string }>;
type ResultLink = Readonly<{ kind: 'artifact'; artifactId: string; bodyVersion: number }>;
type RunLink = Readonly<{ kind: 'workflow_run'; runId: string }>;
type DigestSource = Readonly<{ sessionId: string; title?: string }>;
type DigestRow<Link> = Readonly<{ at: number | null; source: DigestSource; link: Link }>;

type DigestGap = DigestRow<SessionLink | RunLink> & Readonly<{
  read: 'awareness' | 'recap' | 'helpers' | 'runs' | 'decisions' | 'results';
  reason: string;
}>;

export type MorningDigestV1 = Readonly<{
  runId: string;
  at: number;
  since: number;
  leads: readonly Readonly<{
    source: DigestSource;
    state?: SessionAwarenessProjectionV1;
    helpers?: readonly SessionAwarenessProjectionV1[];
    runs?: readonly WorkflowRunListResultV1['runs'][number][];
  }>[];
  needsYou: readonly (DigestRow<SessionLink> & Readonly<{ decision: InboxDecisionRowV1 }>)[];
  changes: readonly (DigestRow<SessionLink> & (Readonly<{ recap: SessionRecap }> | Readonly<{ decision: InboxDecisionRowV1 }>))[];
  usefulResults: readonly (DigestRow<ResultLink> & Readonly<{ title?: string }>)[];
  gaps: readonly DigestGap[];
}>;

type RetainedDigestRead = Readonly<{ blockId: string; result?: unknown; reason?: Readonly<{ code: string }> }>;
const orderByTime = (left: { at: number | null }, right: { at: number | null }) =>
  (right.at ?? -1) - (left.at ?? -1);

/** Build the screen model from the retained Run's accepted inputs and root invocation results. */
export function projectMorningDigestV1(params: Readonly<{
  runId: string;
  at: number;
  since: number;
  acceptedInputs: Readonly<Record<string, unknown>>;
  reads: readonly RetainedDigestRead[];
}>): MorningDigestV1 | null {
  const acceptedLeads = readMorningDigestLeadsV1(params.acceptedInputs);
  if (!acceptedLeads) return null;
  const byBlock = new Map(params.reads.map(read => [read.blockId, read]));
  const leadResult = byBlock.get(MORNING_DIGEST_LEAD_READS)?.result;
  const iterations = new Map<number, Readonly<Record<string, unknown>>>();
  for (const value of Array.isArray(leadResult) ? leadResult : []) {
    const row = readRecord(value);
    if (typeof row.index === 'number') iterations.set(row.index, readRecord(row.results));
  }
  const decisions = InboxDecisionsResultV1Schema.safeParse(byBlock.get(MORNING_DIGEST_DECISIONS)?.result).data;
  const decisionsBySession = new Map((decisions?.sources ?? []).map(source => [source.sessionId, source]));
  const sources = new Map<string, DigestSource>();
  const gaps: DigestGap[] = [];
  const needsYou: MorningDigestV1['needsYou'][number][] = [];
  const changes: MorningDigestV1['changes'][number][] = [];
  const usefulResults: MorningDigestV1['usefulResults'][number][] = [];

  const leads = acceptedLeads.map(({ sessionId }, index) => {
    const reads = iterations.get(index);
    const awareness = SessionAwarenessProjectionV1Schema.safeParse(reads?.awareness).data;
    const state = awareness?.sessionId === sessionId ? awareness : undefined;
    const source = { sessionId, ...(state?.title ? { title: state.title } : {}) };
    sources.set(sessionId, source);
    const link = { kind: 'session', sessionId } as const;
    const gap = (read: DigestGap['read'], reason: string) => gaps.push({ at: params.at, source, link, read, reason });
    if (!state) gap('awareness', 'unavailable');

    const recap = SessionRecapActionResultV1Schema.safeParse(reads?.recap).data;
    if (recap?.sessionId !== sessionId) {
      gap('recap', 'unavailable');
    } else if (recap.status === 'ready') {
      if (recap.recap.atMs >= params.since) changes.push({ at: recap.recap.atMs, source, link, recap: recap.recap });
    } else if (recap.status !== 'empty') {
      gap('recap', recap.status);
    }
    const helpers = parseSessionAwarenessListResultV1(reads?.helpers);
    if (!helpers) gap('helpers', 'unavailable');
    else if (helpers.hasNext || helpers.projectFilterUnavailableCount || helpers.metadataUpgradeRequiredCount || helpers.botFilterUnavailableCount) gap('helpers', 'partial');
    const runs = WorkflowRunListResultV1Schema.safeParse(reads?.runs).data;
    if (!runs) gap('runs', 'unavailable');
    else if (runs.nextCursor) gap('runs', 'partial');

    const decisionSource = decisionsBySession.get(sessionId);
    if (decisionSource?.status !== 'read') {
      gap('decisions', (decisionSource && 'reason' in decisionSource ? decisionSource.reason : undefined) ?? byBlock.get(MORNING_DIGEST_DECISIONS)?.reason?.code ?? 'unavailable');
    }
    for (const decision of decisionSource?.rows ?? []) {
      const row = { at: decision.at, source, link: { ...link, requestId: decision.requestId }, decision };
      if (decision.status === 'pending') {
        needsYou.push(row);
      } else if (decision.at === null) {
        if (decisionSource?.status === 'partial') {
          gaps.push({ at: null, source, link: row.link, read: 'decisions', reason: 'missing_time' });
        }
      } else if (decision.at >= params.since) {
        changes.push(row);
      }
    }
    return { source, ...(state ? { state } : {}), ...(helpers ? { helpers: helpers.sessions } : {}), ...(runs ? { runs: runs.runs } : {}) };
  });

  const artifactRead = byBlock.get(MORNING_DIGEST_RETURNED);
  const returned = ArtifactActionOutputSchemasV1['artifact.list'].safeParse(artifactRead?.result).data;
  const returnedSelection = { sessionIds: new Set(sources.keys()), since: params.since };
  for (const item of returned?.items ?? []) {
    const returnedAt = readArtifactReturnedV1(item.header);
    if (!returnedAt || !matchesReturnedResultSelectionV1(returnedAt, returnedSelection)) continue;
    const maker = readReturnedSessionIdV1(returnedAt);
    const source = (returnedAt.forSessionId ? sources.get(returnedAt.forSessionId) : undefined)
      ?? (maker ? sources.get(maker) : undefined);
    if (!source) continue;
    usefulResults.push({ at: returnedAt.at, source,
      link: { kind: 'artifact', artifactId: item.artifactId, bodyVersion: readReturnedBodyVersionV1(returnedAt) },
      ...(typeof item.header.title === 'string' ? { title: item.header.title } : {}) });
  }
  if (!returned || returned.nextCursor || returned.sharedFolder?.coverage === 'partial') {
    for (const { source } of leads) gaps.push({ at: params.at, source, read: 'results',
      link: { kind: 'workflow_run', runId: params.runId },
      reason: returned ? 'partial' : artifactRead?.reason?.code ?? 'unavailable' });
  }
  return { runId: params.runId, at: params.at, since: params.since, leads, needsYou: needsYou.sort(orderByTime), changes: changes.sort(orderByTime),
    usefulResults: usefulResults.sort(orderByTime), gaps };
}

/** Open the saved Run result and root Action results for the Morning brief. */
export function readMorningDigestV1(
  opened: WorkflowRunGetResultV1,
  details: NonNullable<WorkflowInvocationListResultV1['invocationDetails']>,
): MorningDigestV1 | null {
  if (opened.run.visibleTeamId !== null || opened.checkpoint === null || !isMorningDigestWorkflowV1(opened.definition)) return null;
  const span = 'morningDigestSpan' in opened.acceptedContext ? opened.acceptedContext.morningDigestSpan : undefined;
  if (!span) return null;
  const at = Date.parse(opened.run.createdAt);
  const since = span.kind === 'previous_run' ? span.since : at - span.periodMs;
  const blockIds = new Set<string>([MORNING_DIGEST_DECISIONS, MORNING_DIGEST_RETURNED]);
  const reads = details.flatMap<RetainedDigestRead>(({ index, progress }) => {
    const { blockId, scope } = progress.invocationPath;
    return index.runId === opened.run.id && index.parentRecordId === opened.checkpoint?.rootRecordId
      && scope.length === 0 && blockIds.has(blockId)
      ? [{ blockId, result: progress.result, reason: progress.reason }]
      : [];
  });
  return projectMorningDigestV1({
    runId: opened.run.id,
    at,
    since,
    acceptedInputs: opened.acceptedContext.inputs,
    reads: [{ blockId: MORNING_DIGEST_LEAD_READS, result: opened.result }, ...reads],
  });
}

/** Review and send one destination using the open Run. Retry with a fresh Action request. */
export async function sendMorningDigestV1(params: Readonly<{
  brief: Pick<MorningDigestV1, 'runId'>;
  destination: HealthCheckAlertChannelV1;
  message: string;
  context: ActionExecutorContext;
  review: (input: Readonly<NotificationsNotifyMeInputV1>) => Promise<boolean>;
  execute: (actionId: typeof NOTIFICATION_NOTIFY_ME_ACTION_ID, input: NotificationsNotifyMeInputV1,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult> {
  const actionId = NOTIFICATION_NOTIFY_ME_ACTION_ID;
  const input: NotificationsNotifyMeInputV1 = {
    message: params.message,
    open: { kind: 'workflow_run', runId: params.brief.runId },
    channelDestinations: [params.destination],
  };
  if (!await params.review(input)) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
  const authorized = bindPresentUserActionConfirmationV1(actionId, input, params.context);
  if (authorized === params.context) return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
  return params.execute(actionId, input, authorized);
}
