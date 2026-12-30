import { describe, expect, it } from 'vitest';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { projectDetailTaskLinks } from '../../internalTasks/source.js';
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

  it('uses the selected fix’s own author, opening time and open merge step on an issue', () => {
    const fixLinks = fixes(fix('48', 'open'), fix('49', 'merged'));
    const primaryFixSnapshot = testkitSnapshot({ authorLabel: 'Avery', createdAtMs: 125 });
    expect(projectTriageDeliveryFacts({
      header: header('issue', 'active'), fixes: fixLinks, primaryFixSnapshot,
    })).toEqual({
      whereItStands: [{ key: 'merged', state: 'half' }, { key: 'issueClosed', state: 'open' }],
      whatCameBack: { by: 'Avery', at: 125, open: [{ key: 'merged', state: 'open' }] },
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
