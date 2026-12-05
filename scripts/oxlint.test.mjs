import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

import { createTempFixture } from '../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../apps/stack/scripts/testkit/core/run_node_capture.mjs';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const oxlint = join(repoRoot, 'node_modules/oxlint/bin/oxlint');

async function copyLintConfig(fixture) {
  await mkdir(fixture.path('scripts'), { recursive: true });
  await Promise.all(['.oxlintrc.json', 'scripts/request-origin-lint.mjs'].map(file =>
    copyFile(join(repoRoot, file), fixture.path(file))));
}

test('UI and package sources import protocol subpaths and shared presentation imports SDK leaves', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'happier-protocol-import-policy-' });
  await copyLintConfig(fixture);
  const files = {
    // Flagged: value or type imports of the protocol root from UI sources.
    'apps/ui/sources/root.ts': "import { Value } from '@happier-dev/protocol';\nexport { Value };\n",
    'apps/ui/sources/types.ts': "import type { Value } from '@happier-dev/protocol';\nexport type { Value };\n",
    'apps/ui/sources/leaf.ts': "export { Value } from '@happier-dev/protocol/example';\n",
    // Package sources may name root types (erased) but not load root values.
    'packages/example/root.ts': "export { Value } from '@happier-dev/protocol';\n",
    'packages/example/types.ts': "import type { Value } from '@happier-dev/protocol';\nexport type { Value };\n",
    'packages/example/leaf.ts': "export { Value } from '@happier-dev/protocol/example';\n",
    'packages/example/root.test.ts': "export { Value } from '@happier-dev/protocol';\n",
    'packages/protocol/src/self.ts': "export { Value } from '@happier-dev/protocol';\n",
    // Shared presentation keeps the package rule and loads SDK values only from leaves.
    'packages/plugin-ui/src/presentation/protocolRoot.ts': "export { Value } from '@happier-dev/protocol';\n",
    'packages/plugin-ui/src/presentation/sdkRoot.ts': "import { Value } from '@happier-dev/plugin-sdk';\nexport { Value };\n",
    'packages/plugin-ui/src/presentation/sdkUi.ts': "import { THEME_SURFACE_REGISTRY } from '@happier-dev/plugin-sdk/ui';\nexport { THEME_SURFACE_REGISTRY };\n",
    'packages/plugin-ui/src/presentation/sdkTypes.ts': "import type { SurfaceId } from '@happier-dev/plugin-sdk/ui';\nexport type { SurfaceId };\n",
    'packages/plugin-ui/src/presentation/sdkLeaf.ts': "import { THEME_SURFACE_REGISTRY } from '@happier-dev/plugin-sdk/ui/theme-surfaces';\nexport { THEME_SURFACE_REGISTRY };\n",
    'packages/plugin-ui/src/components/sdkUi.ts': "import { THEME_SURFACE_REGISTRY } from '@happier-dev/plugin-sdk/ui';\nexport { THEME_SURFACE_REGISTRY };\n",
  };
  for (const [file, source] of Object.entries(files)) {
    await mkdir(dirname(fixture.path(file)), { recursive: true });
    await writeFile(fixture.path(file), source);
  }
  const result = await runNodeCapture([oxlint, '--format=json'], { cwd: fixture.root });
  const diagnostics = JSON.parse(result.stdout).diagnostics;
  assert.deepEqual([...new Set(diagnostics.map(diagnostic => diagnostic.filename))].sort(), [
    'apps/ui/sources/root.ts', 'apps/ui/sources/types.ts',
    'packages/example/root.ts',
    'packages/plugin-ui/src/presentation/protocolRoot.ts',
    'packages/plugin-ui/src/presentation/sdkRoot.ts',
    'packages/plugin-ui/src/presentation/sdkUi.ts',
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
});

test('CLI settings stores use the currentness reader through the read owner', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'happier-currentness-import-policy-' });
  await mkdir(fixture.path('apps/cli/src/settings/prompts'), { recursive: true });
  await copyLintConfig(fixture);
  const sources = {
    'apps/cli/src/settings/prompts/promptLibraryStore.ts': [
      "import { fetchAccountEncryptionCurrentness as read } from '@/api/client/accountEncryptionCurrentness';",
      "import { fetchAccountEncryptionCurrentnessFromServer } from '../../api/client/connectedServiceCredentialApi.js';",
      "import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';",
      "import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';",
    ].join('\n'),
    'apps/cli/src/settings/prompts/writePrompt.ts':
      "import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';\n",
  };
  await Promise.all(Object.entries(sources).map(([file, source]) => writeFile(fixture.path(file), source)));
  const result = await runNodeCapture([oxlint, '--format=json'], { cwd: fixture.root });
  const diagnostics = JSON.parse(result.stdout).diagnostics;
  assert.deepEqual(diagnostics.map(row => [row.filename, row.labels[0].span.line]), [
    ['apps/cli/src/settings/prompts/promptLibraryStore.ts', 1],
    ['apps/cli/src/settings/prompts/promptLibraryStore.ts', 2],
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
});

test('root lint policy catches defects in authored code and both UI contribution paths', async (t) => {
  const fixture = await createTempFixture(t, {
    prefix: 'happier-oxlint-policy-',
  });
  await copyLintConfig(fixture);
  await mkdir(fixture.path('apps/ui/sources'), { recursive: true });
  await mkdir(fixture.path('scripts/build'), { recursive: true });
  await mkdir(fixture.path('packages/plugins/example/src/ui'), {
    recursive: true,
  });
  const broken = `import { useState, useMemo } from 'react';
export function Example() {
  const [value, setValue] = useState(0);
  setValue(value + 1);
  useMemo(() => { console.log(value); }, []);
  return <div>{value}</div>;
}`;
  for (const file of [
    'apps/ui/sources/example.tsx',
    'packages/plugins/example/src/ui/example.tsx',
  ]) {
    await writeFile(fixture.path(file), broken);
  }
  await writeFile(
    fixture.path('defects.js'),
    'debugger; const obj = { key: 1, key: 2 }; if (typeof obj === "null") console.log(obj);',
  );
  await writeFile(fixture.path('scripts/build/authored.js'), 'debugger;');
  const result = await runNodeCapture([oxlint, '--format=json'], {
    cwd: fixture.root,
  });
  assert.equal(result.code, 1, result.stdout + result.stderr);
  const diagnostics = JSON.parse(result.stdout).diagnostics;
  for (const file of [
    'apps/ui/sources/example.tsx',
    'packages/plugins/example/src/ui/example.tsx',
  ]) {
    for (const code of ['react(set-state-in-render)', 'react(void-use-memo)']) {
      assert.ok(
        diagnostics.some(
          (diagnostic) =>
            diagnostic.filename === file && diagnostic.code === code,
        ),
        `${file}: ${code}\n${result.stdout}`,
      );
    }
  }
  for (const code of [
    'eslint(no-debugger)',
    'eslint(no-dupe-keys)',
    'eslint(valid-typeof)',
  ]) {
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.code === code),
      code,
    );
  }
  assert.ok(
    diagnostics.some((diagnostic) => diagnostic.filename === 'apps/ui/sources/example.tsx'
      && diagnostic.code === 'react-hooks(exhaustive-deps)' && diagnostic.severity === 'warning'),
    'UI stale closures must be reported as warnings',
  );
  assert.ok(
    diagnostics.some(
      (diagnostic) =>
        diagnostic.filename === 'scripts/build/authored.js' &&
        diagnostic.code === 'eslint(no-debugger)',
    ),
    'authored build code must be linted',
  );

  const valid = `import { useState, useMemo } from 'react';
export function Example() {
  const [value, setValue] = useState(0);
  const label = useMemo(() => value + 1, [value]);
  return <button onClick={() => setValue(value + 1)}>{label}</button>;
}`;
  for (const file of [
    'apps/ui/sources/example.tsx',
    'packages/plugins/example/src/ui/example.tsx',
  ]) {
    await writeFile(fixture.path(file), valid);
  }
  await writeFile(
    fixture.path('defects.js'),
    'const obj = { key: 1 }; if (typeof obj === "object") console.log(obj);',
  );
  await writeFile(
    fixture.path('scripts/build/authored.js'),
    'export const authored = true;',
  );
  const green = await runNodeCapture([oxlint, '--format=json'], {
    cwd: fixture.root,
  });
  assert.equal(green.code, 0, green.stdout + green.stderr);
  assert.deepEqual(JSON.parse(green.stdout).diagnostics, []);
});

// Focus on the owners that discard warm projections, walk the Follow corpus, and decode batch reads.
const syncFallbackOwners = [
  'domains/session/listing/sessionListQueryController.ts',
  'domains/state/browserRecordStorage.ts',
  'domains/state/warmCachePersistence.ts',
  'runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority.ts',
];

function findSilentSyncCatches(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const hits = [];
  function signalsFailure(node) {
    if (ts.isThrowStatement(node)) return true;
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (['console.warn', 'console.error', 'reject', 'warnBrowserFollowCoverageFailure',
        'warnDerivedCacheDropped', 'reportHomeLayoutCacheDrop'].includes(callee)) {
        return true;
      }
    }
    return !ts.isFunctionLike(node) && ts.forEachChild(node, signalsFailure);
  }
  function visit(node) {
    let handler;
    if (ts.isCatchClause(node)) handler = node.block;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'catch') {
      const callback = node.arguments[0];
      if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) handler = callback.body;
    }
    if (handler) {
      const start = node.getStart(source);
      const fullText = node.getFullText(source);
      if (!/\/\/ fallback: \S/.test(fullText) && !signalsFailure(handler)) {
        hits.push(source.getLineAndCharacterOfPosition(start).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return hits;
}

test('sync fallback check distinguishes silent empty returns from reported recovery and propagation', () => {
  const hits = findSilentSyncCatches('fixture.ts', [
    'try {} catch { return undefined; }',
    'read().catch(() => null);',
    'try {} catch { console.warn("read failed"); return undefined; }',
    'try {} catch (error) { throw error; }',
    'try {} catch { // fallback: this cancel leaves retained state untouched',
    '  return;',
    '}',
  ].join('\n'));
  assert.deepEqual(hits, [1, 2]);
});

test('sync fallback owners report failures or explain why their recovery is observable or lossless', async () => {
  const findings = [];
  for (const owner of syncFallbackOwners) {
    const path = `apps/ui/sources/sync/${owner}`;
    const content = await readFile(join(repoRoot, path), 'utf8');
    for (const line of findSilentSyncCatches(path, content)) findings.push(`${path}:${line}`);
  }
  assert.deepEqual(findings, [], 'report these fallbacks or add a reasoned // fallback: annotation');
});

test('warns when canonical Home HTTP calls omit a purpose declaration', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-request-origin-policy-' });
  await copyLintConfig(fixture);
  await mkdir(fixture.path('apps/ui/sources'), { recursive: true });
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('apps/ui/sources/fetch.ts'), [
    "import { serverFetch as read } from '@/sync/http/client';",
    "void read('/v2/changes');",
    "void read('/v2/changes', {}, { requestOrigin: CHANGE_PAGE });",
  ].join('\n'));
  await writeFile(fixture.path('apps/cli/src/fetch.ts'), [
    "import home from '@/api/client/credentialAxios';",
    "void home.get('/v2/changes');",
    "void home.get('/v2/changes', { headers: { ...requestOriginHeaders(CHANGE_PAGE) } });",
  ].join('\n'));
  const result = await runNodeCapture([oxlint, '--format=json'], { cwd: fixture.root });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const diagnostics = JSON.parse(result.stdout).diagnostics;
  assert.equal(diagnostics.length, 2);
  assert.ok(diagnostics.every(row => row.code === 'request-origin(declared-purpose)' && row.severity === 'warning'));
});
