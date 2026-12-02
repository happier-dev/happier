import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
const readWorkflow = name => parse(readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));
const workflow = readWorkflow('tests.yml');
test('only superseded busy-branch push CI and pull requests cancel; release and main run to completion', () => {
  const expression = workflow.concurrency['cancel-in-progress'].replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const cancel = Function('github', `return (${expression});`);
  for (const [event, branch, expected] of [['push','dev',true],['push','v0.3',true],['push','main',false],['workflow_dispatch','dev',false],['workflow_call','v0.3',false],['pull_request','topic',true]]) {
    assert.equal(cancel({event_name:event,ref_name:branch}), expected, `${event} ${branch}`);
  }
  assert.match(workflow.concurrency.group, /github\.workflow/);
  assert.match(workflow.concurrency.group, /github\.ref/);
});

test('performance push CI preserves main and every release workflow preserves in-progress work', () => {
  const expression = readWorkflow('performance.yml').concurrency['cancel-in-progress'].replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const cancel = Function('github', `return (${expression});`);
  assert.equal(cancel({event_name:'push',ref_name:'dev'}), true);
  assert.equal(cancel({event_name:'push',ref_name:'v0.3'}), true);
  assert.equal(cancel({event_name:'push',ref_name:'main'}), false);
  for (const name of ['release.yml', 'release-channel.yml']) assert.equal(readWorkflow(name).concurrency['cancel-in-progress'], false);
});
