import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { resolveUiE2eShards, selectAffectedUiE2eSpecs } from './select-affected-ui-e2e-specs.mjs';

const SPECS = 'packages/tests/suites/ui-e2e';

function fixture(t, files) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'affected-ui-e2e-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), text);
  }
  return (...changedPaths) => selectAffectedUiE2eSpecs({ repoRoot, changedPaths }).map((path) => path.slice(SPECS.length + 1));
}

const files = {
  'apps/ui/sources/terminal/Pane.tsx': `import { move } from './docking';\nexport const Pane = () => <View testID="terminal-pane" />;`,
  'apps/ui/sources/terminal/docking.ts': 'export const move = () => 1;',
  'apps/ui/sources/list/Row.tsx': 'export const Row = ({ id }) => <View testID={`session-row-${id}`} />;',
  'apps/ui/sources/shell/Composer.tsx': `export const Composer = () => <View testID="composer-input" />;`,
  [`${SPECS}/smoke.spec.ts`]: `test('sends @smoke', () => page.getByTestId('composer-input'));`,
  [`${SPECS}/terminal.spec.ts`]: `page.getByTestId('composer-input'); page.getByTestId('terminal-pane');`,
  [`${SPECS}/list.spec.ts`]: `page.locator('[data-testid="session-row-first"]');`,
  [`${SPECS}/drafts.spec.ts`]: `page.getByTestId('composer-input');`,
};

test('selects the specs that use an element of the changed file or of a file importing it', (t) => {
  const select = fixture(t, files);
  assert.deepEqual(select('apps/ui/sources/terminal/Pane.tsx'), ['terminal.spec.ts']);
  assert.deepEqual(select('apps/ui/sources/terminal/docking.ts'), ['terminal.spec.ts']);
});

test('matches elements whose id is completed at run time', (t) => {
  assert.deepEqual(fixture(t, files)('apps/ui/sources/list/Row.tsx'), ['list.spec.ts']);
});

test('leaves elements the smoke specs already exercise to the smoke run', (t) => {
  assert.deepEqual(fixture(t, files)('apps/ui/sources/shell/Composer.tsx'), []);
});

test('runs changed specs and ignores removed files and other areas', (t) => {
  const select = fixture(t, files);
  assert.deepEqual(select(`${SPECS}/drafts.spec.ts`, `${SPECS}/removed.spec.ts`, 'apps/server/sources/main.ts'), ['drafts.spec.ts']);
});

test('adds shards only when a wide change selects many specs', () => {
  assert.deepEqual(resolveUiE2eShards(0), [1, 2, 3, 4]);
  assert.deepEqual(resolveUiE2eShards(33), [1, 2, 3, 4, 5]);
});
