import assert from 'node:assert/strict';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { readHuntReview, saveReviewHunt } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';

const { ReviewModelFindingSchema } = await fromRepo('packages/protocol/src/reviews/ReviewFinding.ts');
const { InternalTaskListOutputSchema } = await fromRepo('packages/protocol/src/actions/internalTaskActions.ts');
const {
  INTERNAL_TASK_SOURCE_V1, internalTaskAddressFromRefV1, internalTaskLocalRefV1,
} = await fromRepo('packages/protocol/src/tasks/entryRefV1.ts');
const { readTriageEntryRouteSegmentV1 } = await fromRepo('packages/triage-protocol/src/v1/entryRoute.ts');
const {
  TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1, TriageReadTaskOriginReviewResultV1Schema,
} = await fromRepo('packages/plugins/triage/src/actions/taskReviewProtocol.ts');
const title = 'Fix the two selected regressions';
const findingCount = '2 findings · decisions stay on the Review';
const tasksPage = '/plugins/happier.triage/tasks';
const readOpenedTask = url => url.pathname.startsWith(`${tasksPage}/`)
  ? readTriageEntryRouteSegmentV1(decodeURIComponent(url.pathname.split('/').at(-1)))
  : null;
const findings = [
  { title: 'Validate the subtotal', filePath: 'README.md', startLine: 1 },
  { title: 'Report the unsupported quantity', filePath: 'src/file-00.txt', startLine: 2 },
  { title: 'Unselected private diagnostic', filePath: 'src/big.txt', startLine: 3 },
].map((finding, i) => ReviewModelFindingSchema.parse({
  ...finding, id: `task-origin-${i}`, severity: 'medium', category: 'correctness',
  endLine: finding.startLine, summary: finding.title, suggestion: 'Correct the indicated behavior.',
}));

await replayReviewJourney('P03-F8', async ({ action, browser, open, cwd, accountId }) => {
  const hunt = await saveReviewHunt({ action, cwd });
  const { coldRun, review: { reviewId } } = await readHuntReview(action, await hunt.start());
  assert.equal(coldRun.state, 'succeeded');
  const result = await action('reviews.comments.list', { reviewId, limit: 20 });
  const items = result.items.filter(item => item.findingIdentity);
  assert.equal(items.length, 3);

  const openedTask = await browser('draft a Task from two selected findings', async page => {
    await open(page, `/artifacts/${reviewId}`);
    const finding = id => visible(page, `review-finding:${id}`);
    for (const item of items) await expect(finding(item.id)).toBeVisible();
    await visible(page, 'review-findings:select-mode').click();
    for (const item of items.slice(0, 2)) {
      const row = finding(item.id).getByRole('checkbox');
      await row.click();
      await expect(row).toBeChecked();
    }
    await expect(finding(items[2].id).getByRole('checkbox')).not.toBeChecked();
    const bar = visible(page, 'review-detail:selection');
    const createTask = visible(page, 'review-detail:bulk:create-task');
    if (!await createTask.isVisible()) await bar.getByRole('button', { name: /more actions/i }).click();
    await createTask.click();
    try {
      await expect(page.getByRole('button', { name: 'From Review', exact: true }),
        'Tasks must receive the Review draft before selecting a creation place').toBeVisible();
    } catch (error) {
      const taskPage = await page.locator('[data-testid^="plugin-app-page-"], [data-testid^="plugin-surface-unavailable"]')
        .evaluateAll(nodes => [...new Set(nodes.map(node => node.getAttribute('data-testid')))]).catch(() => []);
      const draftUnavailable = await page.getByText(
        'This task draft is no longer available. Open it again from the message or action.', { exact: true },
      ).isVisible().catch(() => false);
      console.error(JSON.stringify({ journey: 'P03-F8', taskPage, draftUnavailable }));
      throw error;
    }
    await expect(page.getByText(findingCount, { exact: true })).toBeVisible();
    const draftTitle = visible(page, 'triage-task-draft-title');
    await expect(draftTitle, 'The built-in Account Task place must open the received draft for editing').toBeVisible();
    await draftTitle.fill(title);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
    await expect(draftTitle).toBeHidden();
    await page.waitForURL(url => readOpenedTask(url) !== null);
    return readOpenedTask(new URL(page.url()));
  });

  const list = InternalTaskListOutputSchema.parse(await action('tasks.internal.list', {}));
  assert.equal(list.status, 'ok');
  const matches = list.todos.filter(todo => todo.title === title);
  assert.equal(matches.length, 1);
  const [task] = matches;
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.id, accountId) };
  const taskAddress = { ownerAccountId: accountId, taskId: task.id };
  assert.deepEqual(internalTaskAddressFromRefV1(openedTask, accountId), taskAddress,
    'Create task must open the exact persisted Task');
  const id = `${INTERNAL_TASK_SOURCE_V1.pluginId}/actions/${TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1}`;
  const relation = TriageReadTaskOriginReviewResultV1Schema.parse(await action(id, { v: 1, entryRef }));
  assert.equal(relation.originReview.reviewId, reviewId);
  assert.deepEqual([...relation.originReview.findingIds].sort(), items.slice(0, 2).map(item => item.id).sort());
  assert.equal(JSON.stringify(task).includes('Unselected private diagnostic'), false);

  await browser('cold Task and exact Review backlink', async page => {
    await open(page, `${tasksPage}/tasks,mine`);
    const row = visible(page, 'triage-shell-list-region').getByTestId(/^triage-entry-row:/)
      .filter({ hasText: title, visible: true });
    await expect(row).toHaveCount(1);
    await row.click();
    await page.waitForURL(url => {
      const ref = readOpenedTask(url);
      if (ref === null) return false;
      const address = internalTaskAddressFromRefV1(ref, accountId);
      return address?.ownerAccountId === taskAddress.ownerAccountId && address.taskId === taskAddress.taskId;
    });
    await expect(page.getByText(findingCount, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'From Review', exact: true }).click();
    await page.waitForURL(url => url.pathname.includes(reviewId));
    await expect(visible(page, `review-finding:${items[0].id}`)).toBeVisible();
    await expect(visible(page, `review-finding:${items[2].id}`)).toBeVisible();
  });
}, { setupAgent: ({ fakeClaudePath }) => ({
  HAPPIER_CLAUDE_PATH: fakeClaudePath,
  HAPPIER_E2E_FAKE_CLAUDE_REVIEW_FINDINGS: JSON.stringify(findings),
}) });
