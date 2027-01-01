import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateGitGuard } from './prevent-destructive-git.mjs';

const run = (command, input = {}) => evaluateGitGuard({ tool_name: 'Bash', tool_input: { command, ...input } });

const refused = [
  'S=/tmp/x; sleep 45; cat $S/tasks/b1.output | tail -3; date -u',
  'sleep 30; cd /repo; git log --oneline | head -3; ps -eo pid,args | grep hstack',
  'sleep 1m && tail -5 run.log',
  'for i in $(seq 1 20); do sleep 5; done; ps -eo pid,args | grep live2 | head -5',
];
const allowed = [
  ['until grep -q "^EXIT" run.log; do sleep 5; done; tail -5 run.log'],
  ['for i in $(seq 40); do grep -q active state || break; sleep 5; done; cat state'],
  ['node press.mjs save; sleep 5; cat result.json'],
  ['curl -s localhost:1/start; sleep 10; curl -s localhost:1/health'],
  ['sleep 1; cat run.log'],
  ["cat >> notes.md <<'X'\nlanded\nX\nsleep 5; tail -2 notes.md"],
  ['sleep 600; cat run.log', { run_in_background: true }],
  ['git commit -m "sleep 30; cat"'],
];

test('a foreground command that only waits and looks is refused with the way that wakes the agent once', () => {
  for (const command of refused) {
    const result = run(command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /run_in_background/);
  }
});

test('waiting for a condition, for the effect of an action or in the background stays possible', () => {
  for (const [command, input] of allowed) assert.equal(run(command, input).status, 0, command);
});
