import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
const workflow = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
// GitHub keeps one running and one pending run per group; a newer push replaces only the pending one.
test('only pull requests cancel a running CI; pushes finish and queue only their newest successor', () => {
  const expression = workflow.concurrency['cancel-in-progress'].replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const cancel = Function('github', `return (${expression});`);
  for (const [event, branch, expected] of [['push','dev',false],['push','v0.3',false],['push','main',false],['workflow_dispatch','dev',false],['workflow_call','v0.3',false],['pull_request','topic',true]]) {
    assert.equal(cancel({event_name:event,ref_name:branch}), expected, `${event} ${branch}`);
  }
});

test('a rerun waits in its own group, so a newer push cannot replace it', () => {
  const group = (run) => workflow.concurrency.group.replace(/\$\{\{.*?\}\}/g, (expression) =>
    evaluate(expression, { artifact_namespace: '' }, {}, { workflow: 'Tests', event_name: 'push', ref: 'refs/heads/dev', ...run }));
  const push = group({ run_attempt: '1', run_id: '20' });
  assert.equal(push, group({ run_attempt: '1', run_id: '21' }));
  assert.notEqual(push, group({ run_attempt: '1', run_id: '20', ref: 'refs/heads/main' }));
  assert.notEqual(push, group({ run_attempt: '2', run_id: '20' }));
  // Approving a contributor's run counts as attempt 2; a newer push must still replace it.
  const pullRequest = { event_name: 'pull_request', ref: 'refs/pull/7/merge' };
  assert.equal(group({ ...pullRequest, run_attempt: '2', run_id: '30' }), group({ ...pullRequest, run_attempt: '1', run_id: '31' }));
});
