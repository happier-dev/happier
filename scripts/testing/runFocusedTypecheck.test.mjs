import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runFocusedTypecheck } from './runFocusedTypecheck.mjs';

const error = (line, text, code = 2322) => ({ file: 'src/a.ts', line, column: 1, code, text });

// The worker compile is the boundary: each tree's errors, or undefined when the compiler did not finish.
async function check(compiled) {
  const trees = [];
  const lines = [];
  const status = await runFocusedTypecheck('/lane', 'packages/protocol', {
    capture: async () => ({ base: 'BASE', tree: 'LANE' }),
    compileOne: async (_repo, _component, tree) => { trees.push(tree); return compiled[tree]; },
    log: line => lines.push(line),
  });
  return { status, trees, output: lines.join('\n') };
}

test('a clean change passes without compiling its base', async () => {
  const { status, trees, output } = await check({ LANE: [] });
  assert.equal(status, 0);
  assert.deepEqual(trees, ['LANE']);
  assert.match(output, /OK: no type errors/u);
});

test('only errors the change adds fail it', async () => {
  const old = [error(4, 'old'), error(9, 'old')];
  const moved = await check({ LANE: [error(14, 'old'), error(19, 'old')], 'BASE^{tree}': old });
  assert.equal(moved.status, 0, moved.output);
  assert.match(moved.output, /adds 0 error\(s\); 2 were already on base BASE/u);

  const added = await check({ LANE: [...old, error(30, 'old'), error(31, 'new')], 'BASE^{tree}': old });
  assert.equal(added.status, 1);
  assert.match(added.output, /packages\/protocol\/src\/a\.ts\(31,1\): error TS2322: new/u);
  assert.match(added.output, /adds 2 error\(s\)/u);
});

test('an unfinished compile is not run, never a pass', async () => {
  for (const compiled of [{}, { LANE: [error(1, 'x')] }]) {
    const { status, output } = await check(compiled);
    assert.equal(status, 75);
    assert.match(output, /NOT RUN/u);
  }
});
