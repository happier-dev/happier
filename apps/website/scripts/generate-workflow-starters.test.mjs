import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WORKFLOW_STARTER_MAPS } from '../src/r11/generated/workflow-starter-maps.js';

test('starter maps retain both conditional alternatives and the full repeat body', () => {
  const triage = WORKFLOW_STARTER_MAPS['triage-an-issue'];
  const alternatives = triage.filter((node) => node.parentNodeId === 'respond');
  assert.deepEqual(alternatives.map((node) => node.label), ['Yes', 'Otherwise']);
  assert.deepEqual(alternatives.map(({ nodeId }) => triage.find((node) => node.parentNodeId === nodeId)?.label), [
    'Fix the bug', 'Draft a reply',
  ]);

  const repair = WORKFLOW_STARTER_MAPS['repair-until-it-passes'];
  const repeat = repair.find((node) => node.kind === 'loop');
  assert.equal(repeat?.label, 'Repeat until it passes');
  assert.deepEqual(repair.filter((node) => node.parentNodeId === repeat.nodeId).map((node) => node.label), [
    'Repair the task', 'Check the fix',
  ]);
});
