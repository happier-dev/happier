import { describe, expect, it } from 'vitest';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { projectDetailTaskLinks, readInternalTaskList } from '../../internalTasks/source.js';
import {
  TriageFixPullRequestV1Schema,
  TriagePullRequestStatusV1Schema,
  TriageReadFixPullRequestsResultV1Schema,
  type TriageFixPullRequestV1,
  type TriageSourceEntrySnapshotV1,
} from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';

import { testkitPresentOutcome, testkitSnapshot } from '../../corpus/testkit/observations.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { presentTriageMergeReadinessV1 } from '../header/mergeReadiness.js';
import { projectTriageDeliveryFacts, projectTriageWhereItStands, type CurrentTriageHappierReview } from './deliveryFacts.js';
import { projectTriageDetailHeaderV1 } from './header.js';

const fixture = createTriageSourceV1Fixture();
const { entryRef } = fixture.detailInput.observation;

function header(
  kindId: 'issue' | 'pull-request',
  presentation: TriageSourceEntrySnapshotV1['state']['presentation'],
  options: Pick<Parameters<typeof projectTriageDetailHeaderV1>[0], 'pullRequestStatus' | 'pullRequestDetailFailed'> = {},
) {
  const instance = fixture.configuredInstance.instance.sourceInstanceId;
  const lanes = [] as const;
  const row = foldTriageListWindow({
    observations: [{
      entryRef: { ...entryRef, kindId }, sourceInstanceId: instance, observedAtMs: 200,
      outcome: testkitPresentOutcome({ snapshot: testkitSnapshot({ state: { presentation } }) }),
    }],
    lanes, configuredSourcesStatus: 'complete', activeSourceInstanceIds: [instance],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 200,
  }).rows[0]!;
  return projectTriageDetailHeaderV1({
    row, lanes, sourceDescriptor: fixture.descriptor, connectionLabel: null, linkedSessions: [],
    linkedSessionsHasMore: false, ...options,
  });
}

function withReview(verb: 'approved' | 'pending' | 'changesRequested') {
  return TriagePullRequestStatusV1Schema.parse({
    kind: 'status', observedAtMs: 200, checks: null, merge: null, branch: null, facts: [],
    review: {
      decision: verb === 'pending' ? 'reviewRequired' : verb,
      reviewers: [{ id: 'sam', name: 'Sam', verb }], incomplete: false,
    },
  });
}

function fix(id: string, status: TriageFixPullRequestV1['status'], title?: string) {
  return TriageFixPullRequestV1Schema.parse({
    entryRef: { ...entryRef, entryId: id }, origins: ['native'], status,
    display: { displayPath: `acme/widgets #${id}`, ...(title === undefined ? {} : { title }) },
  });
}

function fixes(...candidates: TriageFixPullRequestV1[]) {
  return { kind: 'ready' as const, ...TriageReadFixPullRequestsResultV1Schema.parse({
    v: 1, candidates, primary: candidates[0] ?? null, incomplete: false,
  }) };
}

describe('Where it stands on the triage detail pages', () => {
  it('distinguishes an answer from a request, including an answer that asks for changes', () => {
    const read = (verb: Parameters<typeof withReview>[0]) => projectTriageWhereItStands({
      header: header('pull-request', 'active', { pullRequestStatus: withReview(verb) }),
    });
    expect(read('approved')).toEqual([{ key: 'reviewed', state: 'done', place: 'Example forge', by: { name: 'Sam' } }, { key: 'merged', state: 'open' }]);
    expect(read('pending')).toEqual([{ key: 'reviewed', state: 'open', place: 'Example forge', waitsFor: 'Sam' }, { key: 'merged', state: 'open' }]);
    expect(read('changesRequested')).toEqual([{ key: 'reviewed', state: 'bad', place: 'Example forge', by: { name: 'Sam' } }, { key: 'merged', state: 'open' }]);
  });

  it('shows the forge merge without requiring acceptance or inventing a deployment', () => {
    const merged = header('pull-request', 'resolved', {
      pullRequestStatus: TriagePullRequestStatusV1Schema.parse({
        kind: 'status', observedAtMs: 200, checks: null, review: null, merge: null, facts: [],
        branch: { head: 'fix/rounding', base: 'main' },
      }),
    });
    expect(projectTriageDeliveryFacts({ header: merged })).toEqual({
      whereItStands: [{ key: 'merged', state: 'done', place: 'main' }],
      whatCameBack: null,
      suggestSourceCompletion: false,
    });
  });

  it('shows the queue position and wait beside Merge, with Busy until the pull request merges', () => {
    const status = TriagePullRequestStatusV1Schema.parse({
      kind: 'status', observedAtMs: 200, checks: null, review: null, facts: [],
      branch: { head: 'fix/rounding', base: 'main' },
      merge: {
        state: 'blocked', blocker: 'Queued',
        queue: { id: 'queue:17', state: 'QUEUED', position: 2, estimatedTimeToMergeSeconds: 180 },
      },
    });
    const queued = header('pull-request', 'active', { pullRequestStatus: status });
    const readiness = presentTriageMergeReadinessV1({
      id: 'dequeue', title: 'Leave queue', disabledReason: null, pending: false,
      nativeStatus: { kind: 'current', value: status, checkedAtMs: 200 },
      execute: async () => {},
    }, (_key, fallback) => fallback, (_key, n) => String(n), 'Example forge');
    expect(readiness?.queue).toEqual({ position: 2, etaSeconds: 180 });
    expect(queued.pullRequestFacts).toMatchObject({ queue: readiness?.queue });
    expect(projectTriageWhereItStands({ header: queued, statusOfferKind: 'current' }))
      .toEqual([{ key: 'merged', state: 'busy', place: 'main' }]);
    expect(projectTriageWhereItStands({ header: queued, statusOfferKind: 'stale' })).toEqual([]);
    expect(projectTriageWhereItStands({ header: header('pull-request', 'closed', { pullRequestStatus: status }) }))
      .toEqual([{ key: 'merged', state: 'bad', place: 'main' }]);
    const merged = header('pull-request', 'resolved', {
      pullRequestStatus: { ...status, observedAtMs: 250, merge: null },
    });
    expect(projectTriageWhereItStands({ header: merged, statusOfferKind: 'current' }))
      .toEqual([{ key: 'merged', state: 'done', place: 'main' }]);
  });

  it('keeps the Happier Review answer beside the forge request and marks only the reader’s own answer', () => {
    const happierReview: CurrentTriageHappierReview = {
      roundOrdinal: 2,
      viewerAccountId: 'reader',
      read: {
        review: {
          reviewId: 'review/one', projectSourceId: null, workflowId: null, subjectKind: 'pull_request',
          sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2, startedAt: 30, finishedAt: 40,
          createdAt: 15, updatedAt: 45, counts: { total: 0, needsDecision: 0 },
        },
        human: {
          reviewId: 'review/one', roundOrdinal: 2, requests: [],
          needsYou: { reviewId: 'review/one', roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
            requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: true },
          verdicts: [
            { accountId: 'another-person', roundOrdinal: 1, verdict: 'request_changes', submittedAt: 25, revision: 1 },
            { accountId: 'reader', roundOrdinal: 2, verdict: 'approve', submittedAt: 45, revision: 1 },
          ],
        },
      },
    };
    expect(projectTriageWhereItStands({
      header: header('pull-request', 'active', { pullRequestStatus: withReview('pending') }),
      happierReview,
    })).toEqual([
      { key: 'reviewed', state: 'open', place: 'Example forge', waitsFor: 'Sam' },
      { key: 'reviewed', state: 'done', place: 'Happier', by: { you: true }, at: 45 },
      { key: 'merged', state: 'open' },
    ]);
    const requested: CurrentTriageHappierReview = {
      ...happierReview,
      read: {
        ...happierReview.read,
        human: {
          ...happierReview.read.human,
          verdicts: happierReview.read.human.verdicts.filter(verdict => verdict.roundOrdinal === 1),
          requests: [
            { id: 'request/one', roundOrdinal: 2, principal: { kind: 'account', accountId: 'another-person' },
              required: true, needsAccess: false },
          ],
        },
      },
      nameOf: principal => principal.kind === 'account' && principal.accountId === 'another-person' ? 'Mara' : undefined,
    };
    expect(projectTriageWhereItStands({ header: header('pull-request', 'active'), happierReview: requested })).toEqual([
      { key: 'reviewed', state: 'open', place: 'Happier', waitsFor: 'Mara' },
      { key: 'merged', state: 'open' },
    ]);
  });

  it('keeps tracker closure independent and accounts for both fix pull requests', () => {
    const closed = header('issue', 'closed');
    const merged = fix('48', 'merged');
    const snapshot = testkitSnapshot({ designation: '#47' });
    expect(projectTriageWhereItStands({ header: closed, snapshot, fixes: fixes(merged, fix('49', 'open')) }))
      .toEqual([{ key: 'merged', state: 'half' }, { key: 'issueClosed', state: 'done', place: '#47' }]);
    expect(projectTriageWhereItStands({ header: closed, snapshot, fixes: fixes(merged, fix('49', 'merged', 'Revert rounding change')) }))
      .toEqual([{ key: 'merged', state: 'done' }, { key: 'issueClosed', state: 'done', place: '#47' }]);
  });

  it('tells a security alert from an issue by the mark its source declares', () => {
    const alert = { ...header('issue', 'active'), workflowSubject: 'errorIssue', kindGlyph: 'shield' } as const;
    const snapshot = testkitSnapshot({ designation: '#1' });
    expect(projectTriageWhereItStands({ header: alert, snapshot, fixes: fixes(fix('55', 'open')) }))
      .toEqual([{ key: 'merged', state: 'open' }, { key: 'issueClosed', state: 'open', place: '#1', alert: true }]);
    // An error group wears no shield and stays an issue.
    expect(projectTriageWhereItStands({ header: { ...alert, kindGlyph: null }, snapshot }))
      .toEqual([{ key: 'issueClosed', state: 'open', place: '#1' }]);
  });

  it('uses the selected fix’s own author, opening time and open merge step on an issue', () => {
    const fixLinks = fixes(fix('48', 'open'), fix('49', 'merged'));
    const primaryFixSnapshot = testkitSnapshot({ authorLabel: 'Avery', createdAtMs: 125 });
    expect(projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixLinks, primaryFixSnapshot,
    })).toEqual({
      whereItStands: [{ key: 'merged', state: 'half' }, { key: 'issueClosed', state: 'open' }],
      whatCameBack: { by: 'Avery', at: 125, open: [{ key: 'merged', state: 'open' }] },
      suggestSourceCompletion: false,
    });
    expect(projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: { kind: 'unreachable' }, primaryFixSnapshot,
    }).whatCameBack).toBeNull();
  });

  it('omits unavailable reads rather than opening a step from the retained snapshot', () => {
    expect(projectTriageWhereItStands({ header: header('pull-request', 'active', { pullRequestDetailFailed: true }) }))
      .toEqual([]);
    expect(projectTriageWhereItStands({
      header: header('issue', 'active'),
      fixes: { kind: 'unreachable' },
    })).toEqual([{ key: 'issueClosed', state: 'open' }]);
    expect(projectTriageWhereItStands({
      header: header('issue', 'active'), readFailed: true,
    })).toEqual([]);
  });
});

describe('the issue fix’s admitted Task return', () => {
  const issueUrl = 'https://github.com/acme/widgets/issues/47';
  const issueRef = { ...entryRef, kindId: 'issue', entryId: '47' };
  const fixUrl = 'https://github.com/acme/widgets/pull/48';
  const headSha = 'a'.repeat(40);
  const oldHead = 'b'.repeat(40);
  const attempt = { sessionId: 'returner' };
  const makeTask = (id: string, prUrl = fixUrl, returnedHead = headSha) => ({
    id, title: 'Rounding work', done: false, state: 'ready_for_review', createdAt: 10, updatedAt: 140,
    links: [{ url: issueUrl }], version: 14, lastReturned: { by: attempt, version: 14 },
    handoff: { taskId: id, kind: 'mark_completed_on_merge', returnVersion: 14, attempt,
      prRef: { url: prUrl, headSha: returnedHead } },
    report: 'Rounding now handles the final cent. I checked the payment flow.',
  });

  function authorizedList(todos: unknown[], unavailableTasks: unknown[] = []) {
    const list = InternalTaskListOutputSchema.parse({
      status: 'ok', scope: { serverId: 'home', accountId: 'reader' },
      undoneOrder: [], completedOrder: [], todos, unavailableTasks,
    });
    if (list.status !== 'ok') throw new Error('Expected the authorized Task projection');
    return list;
  }

  function project(todos: unknown[], unavailableTasks: unknown[] = []) {
    const links = projectDetailTaskLinks(authorizedList(todos, unavailableTasks), issueUrl, issueRef);
    const input = {
      header: header('issue', 'active'), fixes: fixes(fix('48', 'open')), primaryFixUrl: fixUrl,
      primaryFixSnapshot: testkitSnapshot({ authorLabel: 'Avery', createdAtMs: 125,
        reviewRevision: { baseSha: 'c'.repeat(40), headSha, nativeRevision: headSha } }),
      taskReturns: links.returns,
      returnAgent: (sessionId: string) => sessionId === attempt.sessionId
        ? { displayName: 'Codex', brand: { pluginId: 'happier.agent.codex' } } : undefined,
    };
    return projectTriageDeliveryFacts(input).whatCameBack;
  }

  it('suggests closure only when both current Task endings have shipped', () => {
    const secondUrl = 'https://github.com/acme/widgets/pull/49';
    const replacementUrl = 'https://github.com/acme/widgets/pull/50';
    const completed = (id: string, url: string) => ({
      ...makeTask(id, url), done: true, state: 'completed',
    });
    const addressedFix = (id: string, status: TriageFixPullRequestV1['status'], webUrl: string) => ({
      ...fix(id, status),
      sourceContext: { sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId, lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl } },
    });
    const first = addressedFix('48', 'merged', fixUrl);
    const old = addressedFix('49', 'closed', secondUrl);
    const replacement = addressedFix('50', 'merged', replacementUrl);
    const advise = (presentation: TriageSourceEntrySnapshotV1['state']['presentation'], second: string, previousStatus: TriageFixPullRequestV1['status'] = 'closed') => {
      const links = projectDetailTaskLinks(authorizedList([completed('first', fixUrl), completed('second', second)]), issueUrl, issueRef);
      return projectTriageDeliveryFacts({
        header: header('issue', presentation), fixes: { ...fixes(first, { ...old, status: previousStatus }, replacement) },
        issueEndings: links.issueEndings,
      }).suggestSourceCompletion;
    };
    expect(advise('active', secondUrl)).toBe(false);
    expect(advise('active', secondUrl, 'open')).toBe(false);
    expect(advise('active', replacementUrl)).toBe(true);
    expect(advise('closed', replacementUrl)).toBe(false);
  });

  it('shows the reason and proposed comment and suggests closing an accepted result without a PR', () => {
    const { handoff: _previousPullRequest, ...task } = makeTask('answer');
    const report = 'This is intended behavior. The exported report uses the configured timezone.';
    const current = (done: boolean) => projectDetailTaskLinks(authorizedList([{
      ...task, done, state: done ? 'completed' : 'ready_for_review', report,
    }]), issueUrl, issueRef);
    const openIssue = header('issue', 'active');
    expect(projectTriageDeliveryFacts({
      header: openIssue, fixes: fixes(), taskReturns: current(false).returns, issueEndings: current(false).issueEndings,
    }).suggestSourceCompletion).toBe(false);
    expect(projectTriageDeliveryFacts({
      header: openIssue, fixes: fixes(), taskReturns: current(true).returns, issueEndings: current(true).issueEndings,
    })).toMatchObject({
      suggestSourceCompletion: true, whatCameBack: { firstSentence: 'This is intended behavior.', commentDraft: report },
    });
  });

  function completionWith(tasks: unknown[], fixRead: Parameters<typeof projectTriageDeliveryFacts>[0]['fixes'] = fixes()) {
    return projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixRead,
      issueEndings: projectDetailTaskLinks(authorizedList(tasks), issueUrl, issueRef).issueEndings,
    }).suggestSourceCompletion;
  }

  function acceptedAnswer() {
    const { handoff: _previousPullRequest, ...task } = makeTask('answer');
    return { ...task, done: true, state: 'completed' };
  }

  it.each([
    fixes(fix('49', 'open')),
    fixes(fix('49', 'unknown')),
    { ...fixes(), incomplete: true },
    { kind: 'unreachable' } as const,
    { kind: 'reading' } as const,
  ])('does not suggest closing an accepted answer with unresolved fix evidence: %j', fixRead => {
    expect(completionWith([acceptedAnswer()], fixRead)).toBe(false);
  });

  it('does not suggest closing a merged fix while another URL-linked Task still needs to return', () => {
    const completed = { ...makeTask('fix'), done: true, state: 'completed' };
    const merged = { ...fix('48', 'merged'), sourceContext: {
      sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
      lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl: fixUrl },
    } };
    expect(completionWith([completed], fixes(merged))).toBe(true);
    expect(completionWith([completed, {
      id: 'ongoing', title: 'More work', done: false, state: 'started',
      createdAt: 12, updatedAt: 20, version: 2, links: [{ url: issueUrl }],
    }], fixes(merged))).toBe(false);
  });

  it('uses the authorized Task list to offer closure after manual Done with a merged fix', async () => {
    const manual = { id: 'manual', title: 'Reviewed by a person', done: true, state: 'completed',
      createdAt: 12, updatedAt: 20, version: 2, about: issueRef };
    const canceled = { ...manual, id: 'canceled', done: false, state: 'canceled' };
    const ongoing = { ...manual, id: 'ongoing', done: false, state: 'started' };
    const merged = { ...fix('48', 'merged'), sourceContext: {
      sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
      lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl: fixUrl },
    } };
    const advise = async (tasks: unknown[], fixRead = fixes(merged)) => {
      const pass = await readInternalTaskList({ signal: new AbortController().signal, services: {
        actions: { execute: async () => authorizedList(tasks) },
      } });
      return projectTriageDeliveryFacts({
        header: header('issue', 'active'), fixes: fixRead,
        issueEndings: projectDetailTaskLinks(pass, issueUrl, issueRef).issueEndings,
      }).suggestSourceCompletion;
    };
    expect(await advise([canceled])).toBe(false);
    expect(await advise([manual, ongoing])).toBe(false);
    expect(await advise([manual], fixes(merged, fix('49', 'open')))).toBe(false);
    expect(await advise([manual])).toBe(true);
  });

  it('prefills the close comment from only the first sentence of the selected merged fix', () => {
    const merged = { ...fix('48', 'merged'), sourceContext: {
      sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
      lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl: fixUrl },
    } };
    const task = { ...makeTask('fix'), done: true, state: 'completed', title: 'Private task title' };
    const links = projectDetailTaskLinks(authorizedList([task]), issueUrl, issueRef);
    const delivery = projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixes(merged), primaryFixUrl: fixUrl,
      issueEndings: links.issueEndings, taskReturns: links.returns,
    });

    expect(delivery).toMatchObject({
      suggestSourceCompletion: true,
      sourceCompletionDraft: 'Rounding now handles the final cent.',
    });
    const withoutReport = projectDetailTaskLinks(authorizedList([{ ...task, report: '' }]), issueUrl, issueRef);
    expect(projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixes(merged), primaryFixUrl: fixUrl,
      issueEndings: withoutReport.issueEndings, taskReturns: withoutReport.returns,
    })).toMatchObject({ suggestSourceCompletion: true, sourceCompletionFixUrl: fixUrl });
  });

  it.each([
    { report: '端数を修正しました。社内メモ: /home/nora/shop', linked: true, draft: '端数を修正しました。' },
    { report: '# Internal report\n- /home/nora/shop\n- Session on Nora’s computer', linked: true, draft: undefined },
    { report: 'The last cent is fixed. Internal note: /home/nora/shop', linked: false, draft: 'The last cent is fixed.' },
    { report: 'Count is now 2. Internal note: /home/nora/shop', linked: true, draft: 'Count is now 2.' },
    { report: '“Checks passed.” Internal note: /home/nora/shop', linked: true, draft: '“Checks passed.”' },
  ])('prefills only a public opening for a merged fix, linked=$linked and $report', ({ report, linked, draft }) => {
    const merged = { ...fix('48', 'merged'), sourceContext: {
      sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
      lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl: fixUrl },
    } };
    const task = { ...(linked ? makeTask('fix') : acceptedAnswer()), done: true, state: 'completed', report };
    const links = projectDetailTaskLinks(authorizedList([task]), issueUrl, issueRef);
    const delivery = projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixes(merged), primaryFixUrl: fixUrl,
      issueEndings: links.issueEndings, taskReturns: links.returns,
    });
    expect(delivery.sourceCompletionDraft).toBe(draft);
    if (draft === undefined) expect(delivery.sourceCompletionFixUrl).toBe(fixUrl);
  });

  it.each([
    'Fixed the rounding in `checkout.ts`.',
    'See https://example.com/checkout for the result.',
    '- Fixed checkout rounding.',
    '# Checkout rounding.',
    'Fixed the rounding in the checkout for every supported currency by reconciling the display with what the payment processor recorded.',
  ])('keeps the returned Task sentence visible while withholding it from the public draft: %s', firstSentence => {
    const merged = { ...fix('48', 'merged'), sourceContext: {
      sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
      lastKnownLocator: { ...fixture.detailInput.observation.locator, webUrl: fixUrl },
    } };
    const report = `${firstSentence}\n\nInternal note.`;
    const links = projectDetailTaskLinks(authorizedList([{
      ...makeTask('fix'), done: true, state: 'completed', report,
    }]), issueUrl, issueRef);
    const delivery = projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixes(merged), primaryFixUrl: fixUrl,
      issueEndings: links.issueEndings, taskReturns: links.returns,
    });
    expect(delivery.sourceCompletionDraft).toBeUndefined();
    expect(delivery.sourceCompletionFixUrl).toBe(fixUrl);
    expect(delivery.whatCameBack?.firstSentence).toBe(firstSentence);
  });

  it('keeps the entire standalone answer as the close comment', () => {
    const report = 'Rounding can be enabled now. The setting is under Payments.';
    const links = projectDetailTaskLinks(authorizedList([{ ...acceptedAnswer(), report }]), issueUrl, issueRef);
    expect(projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixes(), issueEndings: links.issueEndings, taskReturns: links.returns,
    })).toMatchObject({ suggestSourceCompletion: true, sourceCompletionDraft: report });
  });

  it('ignores canceled Tasks and requires at least one completed Task', () => {
    const canceled = { ...acceptedAnswer(), id: 'canceled', state: 'canceled', done: false, about: issueRef, links: [] };
    expect(completionWith([acceptedAnswer(), canceled])).toBe(true);
    expect(completionWith([canceled])).toBe(false);
  });

  it('joins the displayed fix to its returned Task without displaying the Task write version', () => {
    const expected = {
      by: 'Codex', brandPluginId: 'happier.agent.codex', at: 140,
      firstSentence: 'Rounding now handles the final cent.',
      open: [{ key: 'merged', state: 'open' }],
    };
    expect(project([makeTask('matching')])).toEqual(expected);
    expect(project([{ ...makeTask('taken'), links: [], about: issueRef }])).toEqual(expected);
  });

  it('does not show a return for another pull request', () => {
    expect(project([makeTask('other', 'https://github.com/acme/widgets/pull/49')])).toEqual({
      by: 'Avery', at: 125, open: [{ key: 'merged', state: 'open' }],
    });
  });

  it('marks a differing head and does not use a later Task edit as the return time', () => {
    expect(project([{ ...makeTask('older', fixUrl, oldHead), version: 15, updatedAt: 500 }])).toEqual({
      by: 'Codex', brandPluginId: 'happier.agent.codex', earlierCode: true,
      firstSentence: 'Rounding now handles the final cent.',
      open: [{ key: 'merged', state: 'open' }],
    });
  });

  it('leaves out content the Task read withheld and Tasks linked to another issue', () => {
    const unrelated = { ...makeTask('unrelated'), links: [{ url: 'https://github.com/acme/widgets/issues/46' }] };
    expect(project([unrelated], [{ ownerAccountId: 'other', taskId: 'withheld', error: 'task_content_unavailable', reason: 'resource_encryption_material_unavailable' }])).toEqual({
      by: 'Avery', at: 125, open: [{ key: 'merged', state: 'open' }],
    });
  });

  it('prefers the only return at this head and leaves two equivalent matches unresolved', () => {
    const current = makeTask('current');
    const old = { ...makeTask('older', fixUrl, oldHead), report: 'An older report.' };
    expect(project([old, current])).toMatchObject({ firstSentence: 'Rounding now handles the final cent.' });
    expect(project([current, makeTask('ambiguous')])).toEqual({
      by: 'Avery', at: 125, open: [{ key: 'merged', state: 'open' }],
    });
  });

  it('shows an address-only return on its pull request without a code-state claim', () => {
    const task = makeTask('address-only');
    const list = authorizedList([{ ...task, handoff: { ...task.handoff, prRef: { url: fixUrl } } }]);
    const links = projectDetailTaskLinks(list, fixUrl, undefined);
    const snapshot = testkitSnapshot({ reviewRevision: { baseSha: 'c'.repeat(40), headSha, nativeRevision: headSha } });

    expect(projectTriageDeliveryFacts({
      header: header('pull-request', 'active'), snapshot, pullRequestUrl: fixUrl, taskReturns: links.returns,
    }).whatCameBack).toEqual({
      at: 140,
      firstSentence: 'Rounding now handles the final cent.',
      open: [{ key: 'merged', state: 'open' }],
    });
  });

  it('uses the same head and ambiguity rules on the pull request page', () => {
    const snapshot = testkitSnapshot({ reviewRevision: { baseSha: 'c'.repeat(40), headSha, nativeRevision: headSha } });
    const current = {
      task: { ownerAccountId: 'owner', taskId: 'task' },
      pullRequest: { url: fixUrl, headSha }, sessionId: 'returner', at: 140,
      report: 'Rounding now handles the final cent. I checked the payment flow.',
    };
    const earlier = { ...current, pullRequest: { url: fixUrl, headSha: oldHead }, report: 'Earlier fix.' };
    const projectPullRequest = (taskReturns: (typeof current)[]) => projectTriageDeliveryFacts({
      header: header('pull-request', 'active'), snapshot, pullRequestUrl: fixUrl, taskReturns,
    }).whatCameBack;
    const returned = projectPullRequest([earlier, current]);
    expect(returned).toMatchObject({
      firstSentence: 'Rounding now handles the final cent.', at: 140,
    });
    expect(returned).not.toHaveProperty('version');
    expect(projectPullRequest([earlier])).toMatchObject({ firstSentence: 'Earlier fix.', earlierCode: true });
    expect(projectPullRequest([current, { ...current, at: 145, report: 'Newer return.' }]))
      .toMatchObject({ firstSentence: 'Newer return.', at: 145 });
    expect(projectPullRequest([current, { ...current, sessionId: 'another-returner' }])).toBeNull();
    expect(projectPullRequest([{ ...current, pullRequest: { url: issueUrl, headSha } }])).toBeNull();
  });
});
