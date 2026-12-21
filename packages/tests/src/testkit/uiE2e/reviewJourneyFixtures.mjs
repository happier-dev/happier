import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fromRepo, visible } from './retainedReviewBed.mjs';

const reviewers = [{ kind: 'engine', engineId: 'claude', modelId: 'claude-sonnet-4-5', connectedServices: null }];

export async function finishDetachedReview({ action, cwd }) {
  const { readReviewStartActionResultV1 } = await fromRepo('packages/protocol/src/actions/specs/executionRunCompletion.ts');
  const started = readReviewStartActionResultV1(await action('review.start', {
    target: { kind: 'detached' }, cwd, scope: 'repository',
    instructions: 'Review the disposable repository.', reviewers,
  }, { machine: true }), { reviewers });
  assert.equal(started.kind, 'native');
  assert.equal(started.runs.length, 1);
  assert.ok(started.reviewRound);
  const { reviewId } = started.reviewRound;
  const [{ runId }] = started.runs;
  await waitForReviewRun(action, runId);
  return { reviewId, runId };
}

export async function saveReviewHunt({ action, cwd }) {
  const { REPOSITORY_REVIEW_WORKFLOW_V1 } = await fromRepo('packages/protocol/src/workflows/builtins/repositoryReview.ts');
  const definitionId = randomUUID();
  const title = `Review Hunt ${definitionId}`;
  await action('workflow.definition.create', { definitionId, definition: REPOSITORY_REVIEW_WORKFLOW_V1,
    metadata: { title } });
  const saved = await action('workflow.definition.get', { definitionId });
  assert.equal(saved.definitionId, definitionId);
  assert.ok(saved.revision);
  const source = { kind: 'saved', definitionId, revision: saved.revision };
  const inputs = { cwd, reviewers, instructions: 'Review the disposable repository.' };
  return { definitionId, title, start: async () => {
    const runId = randomUUID();
    const started = await action('workflow.run.start', { runId, source, inputs }, { machine: true, directory: cwd });
    assert.equal(started.run?.id, runId);
    return runId;
  } };
}

async function waitForWorkflowTerminal(action, runId) {
  const { WorkflowRunWaitResultV1Schema } = await fromRepo('packages/protocol/src/workflows/actionsV1.ts');
  const observed = WorkflowRunWaitResultV1Schema.parse(await action('workflow.run.wait', {
    runId, conditions: ['terminal', 'attention', 'paused'],
  }));
  assert.equal(observed.run.id, runId);
  if (observed.observation !== 'terminal') {
    const error = new Error(`Workflow Run ${runId} requires intervention: ${observed.observation}`);
    error.code = observed.run.errorCode ?? observed.observation;
    throw error;
  }
}

export async function readHuntReview(action, runId) {
  await waitForWorkflowTerminal(action, runId);
  const coldRun = (await action('workflow.run.get', { runId })).run;
  assert.equal(coldRun.id, runId);
  const { items } = await action('reviews.list', { workflowRunId: runId, limit: 10 });
  assert.equal(items.length, 1);
  const [review] = items;
  assert.equal(review.workflowRunId, runId);
  return { coldRun, review };
}

export const reviewRow = (page, reviewId) => visible(page, `reviews:row:${reviewId}`)
  .or(visible(page, `reviews:column:row:${reviewId}`));

export async function readReviewArtifact(action, reviewId) {
  const { ReviewArtifactBodyV1Schema } = await fromRepo('packages/protocol/src/reviews/reviewArtifactV1.ts');
  const { artifact } = await action('artifact.get', { artifactId: reviewId });
  return ReviewArtifactBodyV1Schema.parse(typeof artifact.body === 'string' ? JSON.parse(artifact.body) : artifact.body);
}

export async function createSourceSession({ command, homeId, machineId, cwd }, selection = {}) {
  const result = await command('create-source-session', ['session', 'create', '--server-id', homeId,
    '--machine-id', machineId, '--path', cwd, '--agent', selection.engineId ?? 'claude',
    ...(selection.modelId ? ['--model', selection.modelId] : []),
    ...(selection.providerConnectionId ? ['--provider-connection', selection.providerConnectionId] : []),
    '--permission-mode', selection.permissionMode ?? 'read_only', '--title', 'Disposable Review source Session',
    '--spawn-attempt-id', randomUUID(), '--prompt', selection.prompt ?? 'Reply with a short readiness confirmation.', '--wait']);
  const sessionId = result.sessionId ?? result.session?.id;
  assert.ok(sessionId);
  return sessionId;
}

export async function openNewRound(page) {
  const newRound = page.getByRole('button', { name: 'New round', exact: true }).filter({ visible: true }).last();
  await page.waitForLoadState('domcontentloaded');
  const more = visible(page, 'review-detail:more.trigger').or(visible(page, 'page-header-actions.trigger')).last();
  await newRound.or(more).first().waitFor();
  if (!await newRound.isVisible()) await more.click();
  await newRound.or(visible(page, 'review-detail:new-round')).last().click();
}

export async function followReviewRoundWorkflow(page) {
  await visible(page, 'review-detail:tab:runs').click();
  await visible(page, 'review-detail:runs:workflow').click();
  await page.waitForURL(url => /^\/workflows\/runs\/[^/]+$/.test(url.pathname));
  await visible(page, 'workflow-run-screen').waitFor();
  return new URL(page.url()).pathname.split('/').at(-1);
}

export async function workflowTerminal(action, runId, state) {
  const { WorkflowRunGetResultV1Schema } = await fromRepo('packages/protocol/src/workflows/actionsV1.ts');
  await waitForWorkflowTerminal(action, runId);
  const { run } = WorkflowRunGetResultV1Schema.parse(await action('workflow.run.get', { runId }));
  assert.equal(run.id, runId);
  assert.equal(run.state, state);
  return run;
}

export async function waitForReviewRun(action, runId, sessionId = null) {
  const { ExecutionRunWaitResultSchema } = await fromRepo('packages/protocol/src/execution/runs/responseSchemas.ts');
  const finished = ExecutionRunWaitResultSchema.parse(await action('execution.run.wait', {
    sessionId, runId,
  }, { machine: true }));
  assert.equal(finished.status, 'succeeded');
  assert.equal(finished.result.run.runId, runId);
  return finished;
}

export async function grantReviewView(owner, viewer, reviewId) {
  for (const account of [owner, viewer]) {
    const username = `qa${randomUUID().replaceAll('-', '').slice(0, 14)}`;
    await account.action('account.username.set', { username });
    const profile = await account.action('account.profile.get', {});
    assert.equal(profile.id, account.accountId);
    assert.equal(profile.username, username);
  }
  await owner.action('friends.add', { uid: viewer.accountId });
  await viewer.action('friends.add', { uid: owner.accountId });
  await owner.action('artifact.access.grants.set', { artifactId: reviewId,
    principal: { kind: 'account', accountId: viewer.accountId }, accessLevel: 'view' });
  assert.equal((await viewer.action('review.get', { reviewId })).review.reviewId, reviewId);
}
