import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import YAML from 'yaml';

const repoRoot = resolve(import.meta.dirname, '../../..');


test('label bootstrap owns both mutually exclusive issue handoff labels', async () => {
  const workflow = await readFile(resolve(repoRoot, '.github/workflows/roadmap-bootstrap-labels.yml'), 'utf8');

  assert.match(workflow, /name: 'needs:maintainer'.*Project review or action is required\./);
  assert.match(workflow, /name: 'needs:reporter'.*Waiting for new information or confirmation from an external participant\./);
  assert.match(workflow, /name: 'needs:author'.*Waiting for requested changes or an answer from the pull request author\./);
});

test('handoff workflow can write existing labels on both issues and pull requests', async () => {
  const workflow = YAML.parse(await readFile(resolve(repoRoot, '.github/workflows/issue-needs-handoff.yml'), 'utf8'));
  const permissions = workflow.jobs.reconcile.permissions ?? workflow.permissions;

  assert.equal(permissions.issues, 'write');
  assert.equal(permissions['pull-requests'], 'write');
});

test('automation comments skip the handoff job so they never take a runner', async () => {
  const workflow = YAML.parse(await readFile(resolve(repoRoot, '.github/workflows/issue-needs-handoff.yml'), 'utf8'));
  const condition = workflow.jobs.reconcile.if;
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
