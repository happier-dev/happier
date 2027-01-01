import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import type { TriageSourceEntrySnapshotV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageDetailStatusOfferV1 } from '@happier-dev/triage-sources/ui';

import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { DetailTaskReturn, IssueTaskEnding } from '../../internalTasks/source.js';
import { readTriageDetailForgeReviewV1, type TriageDetailHeaderV1 } from './header.js';
import type { TriageFixPullRequestsStateV1 } from './useTriageFixPullRequests.js';

export type TriageDeliveryStep = {
  key: 'pullRequest' | 'reviewed' | 'accepted' | 'merged' | 'deployed' | 'issueClosed';
  state: 'open' | 'busy' | 'done' | 'half' | 'bad';
  by?: { you: true } | { name: string };
  place?: string;
  waitsFor?: string;
  at?: number;
  note?: { kind: 'takenBack'; reference: string };
  suggested?: true;
  /** The entry is a security alert, not an issue. */
  alert?: true;
};

export type TriageWhereItStands = readonly TriageDeliveryStep[];

export type TriageWhatCameBack = Readonly<{
  by?: string;
  brandPluginId?: string;
  at?: number;
  firstSentence?: string;
  commentDraft?: string;
  earlierCode?: true;
  open?: TriageWhereItStands;
}> | null;

type ReadyFixes = Extract<TriageFixPullRequestsStateV1, { kind: 'ready' }>;
type FixLinks = Pick<ReadyFixes, 'kind' | 'candidates' | 'primary' | 'incomplete' | 'nativeFailure'>
  | Readonly<{ kind: 'reading' | 'unreachable' }>;

type ReviewRead = PluginActionResultById['review.get'];
export type CurrentTriageHappierReview = Readonly<{
  /** A fresh Review resource selected by the page's existing head decision. */
  read: Pick<ReviewRead, 'review' | 'human'>;
  roundOrdinal: number;
  viewerAccountId?: string;
  /** Resolve a name only from the caller's existing Review participant labels. */
  nameOf?: (participant: ReviewRead['human']['requests'][number]['principal']) => string | undefined;
}>;

type DeliveryInput = Readonly<{
  header: TriageDetailHeaderV1;
  snapshot?: Pick<TriageSourceEntrySnapshotV1, 'designation' | 'reviewRevision'>;
  readFailed?: boolean;
  statusOfferKind?: TriageDetailStatusOfferV1['kind'];
  fixes?: FixLinks | null;
  /** The already loaded observation for the fix-link owner's selected primary. */
  primaryFixSnapshot?: Pick<TriageSourceEntrySnapshotV1, 'authorLabel' | 'createdAtMs' | 'reviewRevision'>;
  primaryFixUrl?: string;
  pullRequestUrl?: string;
  taskReturns?: readonly DetailTaskReturn[];
  issueEndings?: readonly IssueTaskEnding[];
  selectedTaskReturn?: DetailTaskReturn | null;
  returnAgent?: (sessionId: string) => Pick<NonNullable<SessionStateV1['agent']>, 'displayName' | 'brand'> | undefined;
  happierReview?: CurrentTriageHappierReview;
}>;

function forgeReview(header: TriageDetailHeaderV1): TriageDeliveryStep | null {
  const facts = header.pullRequestFacts;
  if (facts === null) return null;
  const review = readTriageDetailForgeReviewV1(header.sourceStatus, facts.review);
  if (review.kind === 'unknown' || review.kind === 'none') return null;

  const people = review.people.length === 0 ? undefined : review.people.join(', ');
  const origin = header.sourceLabel === null ? {} : { place: header.sourceLabel };
  if (review.kind === 'reviewRequired') {
    return { key: 'reviewed', state: 'open', ...origin, ...(people === undefined ? {} : { waitsFor: people }) };
  }
  return { key: 'reviewed', state: review.kind === 'changesRequested' ? 'bad' : 'done', ...origin,
    ...(people === undefined ? {} : { by: { name: people } }) };
}

function happierReviewStep({ read, roundOrdinal, viewerAccountId, nameOf }: CurrentTriageHappierReview): TriageDeliveryStep | null {
  const step = { key: 'reviewed', place: 'Happier' } as const;
  const verdicts = read.human.verdicts.filter(verdict => verdict.roundOrdinal === roundOrdinal);
  // A request for changes remains the verdict shown even if someone else answered later.
  const changes = verdicts.filter(verdict => verdict.verdict === 'request_changes');
  const answer = (changes.length === 0 ? verdicts : changes).reduce<typeof verdicts[number] | undefined>(
    (latest, verdict) => latest === undefined || verdict.submittedAt > latest.submittedAt ? verdict : latest,
    undefined,
  );
  if (answer !== undefined) {
    const name = nameOf?.({ kind: 'account', accountId: answer.accountId });
    const by = answer.accountId === viewerAccountId ? { you: true as const } : name === undefined ? undefined : { name };
    return { ...step, state: answer.verdict === 'request_changes' ? 'bad' : 'done', at: answer.submittedAt,
      ...(by === undefined ? {} : { by }) };
  }
  const requests = read.human.requests.filter(request => request.roundOrdinal === roundOrdinal);
  if (requests.length > 0) {
    const people = requests.flatMap(({ principal }) => {
      const name = nameOf?.(principal);
      return name === undefined ? [] : [name];
    });
    return { ...step, state: 'open', ...(people.length === 0 ? {} : { waitsFor: people.join(', ') }) };
  }
  if (read.review.currentRoundOrdinal !== roundOrdinal) return null;
  if (read.review.state === 'running') return { ...step, state: 'busy' };
  if (read.review.state === 'completed') {
    return { ...step, state: 'done', ...(read.review.finishedAt === null ? {} : { at: read.review.finishedAt }) };
  }
  return null;
}

function fixMergeState(fixes: FixLinks | null | undefined): TriageDeliveryStep['state'] | null {
  if (fixes?.kind !== 'ready') return null;
  const { candidates, incomplete, nativeFailure } = fixes;
  const merged = candidates.filter(candidate => candidate.status === 'merged').length;
  const open = candidates.some(candidate => candidate.status === 'open');
  const closed = candidates.some(candidate => candidate.status === 'closed');
  const complete = !incomplete && nativeFailure === undefined && candidates.every(candidate => candidate.status !== 'unknown');
  if (merged > 0) return complete && merged === candidates.length ? 'done' : 'half';
  if (open) return 'open';
  return closed && complete ? 'bad' : null;
}

function shouldSuggestIssueCompletion({ header, issueEndings, fixes, readFailed }: DeliveryInput): boolean {
  if (readFailed || header.presence !== 'present' || header.lifecyclePresentation !== 'active'
    || (header.workflowSubject !== 'issue' && header.workflowSubject !== 'errorIssue')
    || issueEndings === undefined || issueEndings.length === 0) return false;
  if (fixes?.kind !== 'ready' || fixes.incomplete || fixes.nativeFailure !== undefined
    || fixes.candidates.some(candidate => candidate.status === 'open' || candidate.status === 'unknown')) return false;
  const merged = new Set(fixes.candidates.flatMap(candidate => {
    const url = candidate.sourceContext?.lastKnownLocator.webUrl;
    return candidate.status === 'merged' && url !== undefined ? [url] : [];
  }));
  return issueEndings.every(({ completed, pullRequestUrl }) => completed
    && (pullRequestUrl === undefined || merged.has(pullRequestUrl)));
}

/** One selected page's settled delivery facts. The page supplies its existing reads. */
export function projectTriageWhereItStands(input: DeliveryInput): TriageWhereItStands {
  const { header, happierReview, statusOfferKind } = input;
  if (input.readFailed || header.presence !== 'present') return [];
  const steps: TriageDeliveryStep[] = [];
  if (header.workflowSubject === 'pullRequest') {
    if (header.pullRequestFacts === null) return steps;
    const failedStatus = statusOfferKind === 'unavailable' || statusOfferKind === 'stale';
    const forge = failedStatus ? null : forgeReview(header);
    if (forge !== null) steps.push(forge);
    const review = happierReview === undefined ? null : happierReviewStep(happierReview);
    if (review !== null) steps.push(review);
    const { merge, queue } = header.pullRequestFacts;
    const state = merge.kind === 'merged' ? 'done' : merge.kind === 'closed' ? 'bad'
      : failedStatus ? null
      : queue !== undefined ? 'busy'
      : header.lifecyclePresentation === 'active' ? 'open' : null;
    if (state !== null) {
      steps.push({ key: 'merged', state, ...(header.branches === null ? {} : { place: header.branches.base }) });
    }
  } else if (header.workflowSubject === 'issue' || header.workflowSubject === 'errorIssue') {
    const merge = fixMergeState(input.fixes);
    if (merge !== null) steps.push({ key: 'merged', state: merge });
    const lifecycle = header.lifecyclePresentation;
    const state = lifecycle === 'closed' || lifecycle === 'resolved' ? 'done' : lifecycle === 'active' ? 'open' : null;
    const designation = input.snapshot?.designation;
    if (state !== null) {
      steps.push({ key: 'issueClosed', state, ...(designation === undefined ? {} : { place: designation }),
        ...(shouldSuggestIssueCompletion(input) ? { suggested: true } : {}),
        ...(header.kindGlyph === 'shield' ? { alert: true } : {}) });
    }
  }
  return steps;
}

/**
 * What a returned Task still waits for, from the facts its record holds: its pull request, the person's yes, the merge
 * and a deployment. A step nobody asked for isn't there. `mergeSaid`: the page already says why the merge doesn't count.
 */
export function projectReturnedTaskWhereItStands(
  acceptance: InternalTaskDetailDataV1['acceptance'],
  input: Readonly<{ pullRequest: boolean; mergeSaid: boolean }>,
): TriageWhereItStands {
  if (acceptance === undefined) return [];
  const { pullRequest, deployment } = acceptance;
  const accepted = acceptance.by !== undefined && acceptance.asked !== true;
  const steps: TriageDeliveryStep[] = [
    ...(input.pullRequest ? [{ key: 'pullRequest', state: 'done' } as const] : []),
    ...(accepted || acceptance.asked === true ? [{ key: 'accepted', state: accepted ? 'done' : 'open' } as const] : []),
    ...(pullRequest === undefined || input.mergeSaid ? [] : [{ key: 'merged', state: pullRequest === 'merged' ? 'done' : 'open' } as const]),
    ...(deployment === undefined ? [] : [{ key: 'deployed', state: deployment === 'clean' ? 'done' : deployment === 'regression' ? 'bad' : 'open' } as const]),
  ];
  // Without a merge or a deployment the card's own step says it all, and once all of it happened the yes does.
  return (pullRequest === undefined && deployment === undefined) || (accepted && steps.every(step => step.state === 'done')) ? [] : steps;
}

export function selectTriageTaskReturnForPullRequest(
  returns: readonly DetailTaskReturn[],
  pullRequestUrl: string,
  headSha: string | undefined,
): DetailTaskReturn | undefined {
  const matching = returns.filter(item => item.pullRequest?.url === pullRequestUrl);
  if (matching.length <= 1) return matching[0];
  if (headSha === undefined) return undefined;
  const current = matching.filter(item => item.pullRequest?.headSha === headSha);
  if (current.length <= 1) return current[0];

  // Versions are local to each Task. Only recorded return times can order two Tasks at the same head.
  const times = current.flatMap(item => item.at === undefined ? [] : [item.at]);
  if (times.length !== current.length) return undefined;
  const newestAt = times.reduce((latest, at) => Math.max(latest, at));
  const newest = current.filter(item => item.at === newestAt);
  return newest.length === 1 ? newest[0] : undefined;
}

export function reportOpening(report: string | undefined, sentences: number): string | undefined {
  const opening = report?.trim().split(/(?<=[.!?\u3002\uFF01\uFF1F])(?:\s+|(?<=[\u3002\uFF01\uFF1F]))/u, sentences).join(' ');
  return opening || undefined;
}

export function projectTaskReturnValue(
  input: Pick<DeliveryInput, 'returnAgent'>,
  returned: DetailTaskReturn,
  headSha: string | undefined,
  open: TriageWhereItStands,
): TriageWhatCameBack {
  const agent = input.returnAgent?.(returned.sessionId);
  const report = returned.report?.trim();
  const firstSentence = reportOpening(report, 1);
  const returnedHead = returned.pullRequest?.headSha;
  return {
    ...(agent === undefined ? {} : { by: agent.displayName }),
    ...(agent?.brand === undefined ? {} : { brandPluginId: agent.brand.pluginId }),
    ...(returned.at === undefined ? {} : { at: returned.at }),
    ...(firstSentence ? { firstSentence } : {}),
    ...(returned.pullRequest === undefined && report ? { commentDraft: report } : {}),
    ...(headSha !== undefined && returnedHead !== undefined && headSha !== returnedHead ? { earlierCode: true } : {}),
    ...(open.length === 0 ? {} : { open }),
  };
}

function projectTaskReturn(
  input: DeliveryInput,
  pullRequestUrl: string | undefined,
  headSha: string | undefined,
  open: TriageWhereItStands,
): TriageWhatCameBack {
  if (input.taskReturns === undefined || pullRequestUrl === undefined) return null;
  const returned = selectTriageTaskReturnForPullRequest(input.taskReturns, pullRequestUrl, headSha);
  return returned === undefined ? null : projectTaskReturnValue(input, returned, headSha, open);
}

function projectFixReturn(input: DeliveryInput): TriageWhatCameBack {
  if (input.fixes?.kind !== 'ready' || input.fixes.primary === null) return null;
  const open: TriageWhereItStands = input.fixes.primary.status === 'open' ? [{ key: 'merged', state: 'open' }] : [];
  const returned = projectTaskReturn(input, input.primaryFixUrl, input.primaryFixSnapshot?.reviewRevision?.headSha, open);
  if (returned !== null) return returned;
  const by = input.primaryFixSnapshot?.authorLabel;
  const at = input.primaryFixSnapshot?.createdAtMs;
  if (by === undefined && at === undefined && open.length === 0) return null;
  return {
    ...(by === undefined ? {} : { by }),
    ...(at === undefined ? {} : { at }),
    ...(open.length === 0 ? {} : { open }),
  };
}

function projectAboutReturn(input: DeliveryInput): TriageWhatCameBack {
  if (input.taskReturns === undefined || input.taskReturns.length !== 1) return null;
  return projectTaskReturnValue(input, input.taskReturns[0], undefined, []);
}

/** Project delivery facts from the page's admitted source, Review and Task reads. */
export function projectTriageDeliveryFacts(input: DeliveryInput): Readonly<{
  whereItStands: TriageWhereItStands;
  whatCameBack: TriageWhatCameBack;
  suggestSourceCompletion: boolean;
  sourceCompletionDraft?: string;
  sourceCompletionFixUrl?: string;
}> {
  const whereItStands = projectTriageWhereItStands(input);
  const { header } = input;
  let whatCameBack: TriageWhatCameBack = null;
  if (input.selectedTaskReturn !== undefined) {
    if (input.selectedTaskReturn !== null) {
      const matchesPrimary = input.selectedTaskReturn.pullRequest?.url === input.primaryFixUrl;
      const open: TriageWhereItStands = matchesPrimary && input.fixes?.kind === 'ready' && input.fixes.primary?.status === 'open'
        ? [{ key: 'merged', state: 'open' }] : [];
      whatCameBack = projectTaskReturnValue(input, input.selectedTaskReturn,
        matchesPrimary ? input.primaryFixSnapshot?.reviewRevision?.headSha : undefined, open);
    }
  } else if (!input.readFailed && header.presence === 'present') {
    if (header.workflowSubject === 'pullRequest') {
      whatCameBack = projectTaskReturn(input, input.pullRequestUrl, input.snapshot?.reviewRevision?.headSha,
        whereItStands.filter(step => step.state === 'open' || step.state === 'busy'));
    } else if (header.workflowSubject === 'issue' || header.workflowSubject === 'errorIssue') {
      const about = projectAboutReturn(input);
      whatCameBack = about?.commentDraft === undefined ? projectFixReturn(input) ?? about : about;
    }
  }
  const suggestSourceCompletion = whereItStands.some(step => step.suggested === true);
  const primaryMerged = input.fixes?.kind === 'ready' && input.fixes.primary?.status === 'merged';
  const facts = { whereItStands, whatCameBack, suggestSourceCompletion };
  if (!suggestSourceCompletion) return facts;
  if (!primaryMerged) {
    return whatCameBack?.commentDraft === undefined ? facts : { ...facts, sourceCompletionDraft: whatCameBack.commentDraft };
  }
  const fixReturn = input.primaryFixUrl === undefined ? undefined
    : selectTriageTaskReturnForPullRequest(input.taskReturns ?? [], input.primaryFixUrl, input.primaryFixSnapshot?.reviewRevision?.headSha);
  const report = fixReturn === undefined ? whatCameBack?.commentDraft : fixReturn.report?.trim();
  const sourceCompletionDraft = report === undefined ? undefined : splitReportHeadline(report, 'sentence')?.headline;
  return sourceCompletionDraft === undefined
    ? { ...facts, sourceCompletionFixUrl: input.primaryFixUrl }
    : { ...facts, sourceCompletionDraft };
}

/** About three lines of the card's headline in a phone's column. */
const HEADLINE_WIDTH = 90;
// Marks that make a paragraph more than plain sentences: a list, a heading, a table, a quote, code or a link.
const MARKED = /^\s*(?:[#>|+*-]|\d+[.)]\s)|[*_`[\]<>|~]|https?:/mu;

/**
 * What a report opens with, as the headline of its card (lab 11-5): its first sentences, as many as three lines hold,
 * and the words that follow them. Only plain prose has one; anything else stays a report from its first line.
 */
export function splitReportHeadline(report: string, length: 'card' | 'sentence' = 'card'): Readonly<{ headline: string; rest: string }> | null {
  const [opening = ''] = report.split(/\r?\n\s*\n/u, 1);
  // The card skips numeric and abbreviated stops. A public draft takes the earliest possible stop.
  const ends = [...opening.matchAll(/([.!?][\p{Pe}\p{Pf}"']*)(?=\s|$)|[\u3002\uFF01\uFF1F]+/gu)]
    .filter(match => length === 'sentence' || match[1] === undefined
      || (match[1].length === 1 && /[^\s\d.]{2}$/u.test(opening.slice(0, match.index))))
    .map(match => match.index + match[0].length);
  // A wide character takes the room of two.
  const fits = (end: number) => [...opening.slice(0, end)].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e80 ? 2 : 1), 0) <= HEADLINE_WIDTH;
  const candidates = length === 'sentence' ? [ends[0] ?? opening.length] : [...ends, opening.length];
  const end = candidates.filter(fits).at(-1);
  const excerpt = end === undefined ? '' : opening.slice(0, end);
  if (MARKED.test(length === 'sentence' ? excerpt : opening)) return null;
  if (length === 'sentence' && ends.length === 0 && /[\r\n]/u.test(excerpt)) return null;
  const headline = excerpt.trim().replace(/\s+/gu, ' ');
  return headline === '' || headline.endsWith(':') ? null : { headline, rest: report.slice(end).trim() };
}
