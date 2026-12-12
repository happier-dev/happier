import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
const workflow = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
// GitHub keeps one running and one pending run per group; a newer push replaces only the pending one.
test('only pull requests cancel a running CI; pushes finish and queue only their newest successor', () => {
  const expression = workflow.concurrency['cancel-in-progress'].replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const cancel = Function('github', `return (${expression});`);
  for (const [event, branch, expected] of [['push','dev',false],['push','v0.3',false],['push','main',false],['workflow_dispatch','dev',false],['workflow_call','v0.3',false],['pull_request','topic',true]]) {
    assert.equal(cancel({event_name:event,ref_name:branch}), expected, `${event} ${branch}`);
  }
  assert.match(workflow.concurrency.group, /github\.workflow/);
  assert.match(workflow.concurrency.group, /github\.ref/);
});
