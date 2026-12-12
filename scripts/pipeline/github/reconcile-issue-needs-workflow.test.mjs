import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const repoRoot = resolve(import.meta.dirname, '../../..');

test('issue handoff workflow delegates opened, reopened, and comment events to the canonical reconciler', async () => {
  const workflow = await readFile(resolve(repoRoot, '.github/workflows/issue-needs-handoff.yml'), 'utf8');

  assert.match(workflow, /issues:\s*\n\s+types:\s*\[opened, reopened\]/);
  assert.match(workflow, /issue_comment:\s*\n\s+types:\s*\[created\]/);
  assert.match(workflow, /permissions:\s*\n\s+contents:\s*read\s*\n\s+issues:\s*write/);
  assert.match(workflow, /node scripts\/pipeline\/github\/reconcile-issue-needs\.mjs/);
  assert.match(workflow, /--event-name "\$GITHUB_EVENT_NAME"/);
  assert.match(workflow, /--event-path "\$GITHUB_EVENT_PATH"/);
});

test('label bootstrap owns both mutually exclusive issue handoff labels', async () => {
  const workflow = await readFile(resolve(repoRoot, '.github/workflows/roadmap-bootstrap-labels.yml'), 'utf8');

  assert.match(workflow, /name: 'needs:maintainer'.*Project review or action is required\./);
  assert.match(workflow, /name: 'needs:reporter'.*Waiting for new information or confirmation from an external participant\./);
  assert.match(workflow, /name: 'needs:author'.*Waiting for requested changes or an answer from the pull request author\./);
});

test('PR lifecycle handoff runs trusted default-branch policy without executing contributor code', async () => {
  const workflow = await readFile(resolve(repoRoot, '.github/workflows/issue-needs-handoff.yml'), 'utf8');
  assert.match(workflow, /pull_request_target:\s*\n\s+types: \[opened, reopened, ready_for_review, synchronize, closed\]/);
  assert.match(workflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(workflow, /pull-requests: write/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /group: .*github\.event\.issue\.number \|\| github\.event\.pull_request\.number/);
  assert.doesNotMatch(workflow, /pull_request\.head|pull_request\.merge|checkout.*--/);
  assert.doesNotMatch(workflow, /pull_request_review:|pull_request_review_comment:/);
});

test('automation comments skip the handoff job so they never take a runner', async () => {
  const workflow = await readFile(resolve(repoRoot, '.github/workflows/issue-needs-handoff.yml'), 'utf8');
  const condition = parse(workflow).jobs.reconcile.if;
  assert.ok(condition, 'the reconcile job declares an if condition');
  // Evaluate the GitHub expression for representative events.
  const runs = (event) => new Function('github', `return ${condition.replaceAll("'", '"')};`)({ event_name: event.name, event });
  const comment = (login, type) => ({ name: 'issue_comment', comment: { user: { login, type } } });
  assert.equal(runs(comment('happier-bot', 'User')), false);
  assert.equal(runs(comment('coderabbitai[bot]', 'Bot')), false);
  assert.equal(runs(comment('reporter', 'User')), true);
  assert.equal(runs({ name: 'issues' }), true);
  assert.equal(runs({ name: 'pull_request_target' }), true);
});
