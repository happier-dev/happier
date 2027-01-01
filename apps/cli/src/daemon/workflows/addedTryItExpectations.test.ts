import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { createReviewTryItAddedExpectationV1, projectReviewTryItExpectationsV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';

import { readAddedTryItExpectations } from './addedTryItExpectations';
import { materializeWorkflowSessionReview } from './reviewSessionStep';

const round = { reviewId: 'ledger-review', roundOrdinal: 2 };
const otherRound = { ...round, roundOrdinal: 1 };
const sessionId = 'tester-session';
const dispose: (() => unknown)[] = [];
afterEach(async () => { for (const end of dispose.splice(0).reverse()) await end(); });

const messageOf = (added: ReturnType<typeof createReviewTryItAddedExpectationV1>) => ({ localId: added.localId,
  content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: added.message }, meta: added.messageMeta } } });

/** The Home's stored messages of the tester's Session: only its HTTP answers are scripted. */
async function openHome(stored: Readonly<{ received?: readonly unknown[]; waiting?: readonly { localId: string }[]; broken?: true }>) {
  const withdrawn: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://home');
    const answer = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    const withdraw = /\/pending\/([^/]+)\/withdraw$/.exec(url.pathname);
    if (stored.broken) return answer({ error: 'internal' }, 500);
    if (withdraw) { withdrawn.push(decodeURIComponent(withdraw[1]!)); return answer({ ok: true, outcome: 'removed' }); }
    if (url.pathname.endsWith('/pending')) return answer({ pending: stored.waiting ?? [] });
    if (url.pathname.endsWith('/messages')) return answer({ messages: (stored.received ?? []).map((row, index) => ({ id: `m${index}`, seq: index + 1,
      createdAt: 1, updatedAt: 1, messageRole: 'user', ...row as object })), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
    return answer({}, 404);
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  dispose.push(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  dispose.push(publishServerHttpRuntimeOrigin(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'https'));
  return { withdrawn };
}

async function finishTester(scenarios: readonly unknown[], targets = ['desktop']) {
  const result = await materializeWorkflowSessionReview({ sessionId, localInputId: 'input', context: { surface: 'agent' },
    agentId: 'claude', serverId: 'home', workspace: { machineId: 'machine', path: '/repo' },
    comments: async () => { throw new Error('No finding is published'); },
    readAddedExpectations: reviewRound => readAddedTryItExpectations({ credentials: { token: 'token', encryption: null }, sessionId, ctx: null, round: reviewRound }),
    rawText: JSON.stringify({ reviewOutcome: 'complete', summary: 'Tried.', overviewMarkdown: 'Tried.', findings: [],
      tryIt: { scenarios, notCovered: [] } }),
    params: { runId: 'run', step: { id: 'review' }, workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' },
      invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'review', scope: [] }, attempt: '0',
        logicalInvocationRecordId: 'invocation' },
      input: { values: [{ reviewRound: round }, { kind: 'review_session.v1', reviewerId: 'qa',
        tryIt: { app: { url: 'https://ledger.test' }, targets: targets.map(targetId => ({ targetId, kind: 'browser' })) } }] } } });
  if (result.kind !== 'completed') throw new Error(`The tester did not complete: ${JSON.stringify(result)}`);
  return ReviewStartTerminalValueV1Schema.parse(result.result).perEngineOutcome[0]!.tryIt!;
}

const step = (stepId: string) => ({ stepId, targetId: 'desktop', title: 'Open the sidebar', verdict: 'passed', requestIds: [] });

it('reports an expectation added while the tester worked, in the person’s words', async () => {
  const added = createReviewTryItAddedExpectationV1(round, 'one', 'Empty sidebar when nothing is saved');
  const earlier = createReviewTryItAddedExpectationV1(otherRound, 'old', 'Something from round 1');
  await openHome({ received: [{ localId: 'input', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Try Ledger' } } } },
    messageOf(earlier), messageOf(added)] });
  const report = await finishTester([{ scenarioId: 'save', title: 'Save a filter', steps: [step('save-1')] },
    { scenarioId: added.expectation.scenarioId, title: 'the empty state', steps: [step('empty-1')] }]);
  expect(projectReviewTryItExpectationsV1(report).map(({ title, verdict }) => [title, verdict])).toEqual([
    ['Save a filter', 'passed'], ['Empty sidebar when nothing is saved', 'passed']]);
});

it('keeps an expectation the tester never reached as not run on each target, and does not let it start another turn', async () => {
  const added = createReviewTryItAddedExpectationV1(round, 'late', 'Works offline');
  const { withdrawn } = await openHome({ waiting: [messageOf(added), { ...messageOf(added), localId: 'an-ordinary-message' }] });
  const report = await finishTester([{ scenarioId: 'save', title: 'Save a filter', steps: [step('save-1')] }], ['desktop', 'phone']);
  expect(report.steps.filter(item => item.scenarioId === added.expectation.scenarioId)).toMatchObject([
    { targetId: 'desktop', title: 'Works offline', verdict: 'not_run' }, { targetId: 'phone', title: 'Works offline', verdict: 'not_run' }]);
  expect(withdrawn).toEqual([added.localId]);
});

it('keeps the tester’s report, and says so, when the added expectations can’t be read', async () => {
  await openHome({ broken: true });
  const report = await finishTester([{ scenarioId: 'save', title: 'Save a filter', steps: [step('save-1')] }]);
  expect(report.steps).toHaveLength(1);
  expect(report.notCovered).toHaveLength(1);
});
