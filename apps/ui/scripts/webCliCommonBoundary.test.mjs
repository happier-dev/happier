import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { Script } from 'node:vm';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildProductionProofPageBundle } from '../tools/iroh/buildProductionProofPageBundle.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(scriptsDir, '..');
const require = createRequire(import.meta.url);
const runtimeControlSource = resolve(
  uiDir,
  'sources/components/settings/server/localControl/PersonalHomeRuntimeControlSection.tsx',
);
const repoRoot = resolve(uiDir, '..', '..');

test('the web cli-common boundary refuses explicit Node imports even when a resolver supplies a file', () => {
  const { createNodeBuiltinBoundary } = require('./metroNodeBuiltinBoundary.cjs');
  const repoRoot = resolve(uiDir, '../..');
  const check = createNodeBuiltinBoundary({ repoRoot, stubDirectory: join(uiDir, 'sources/platform/nodeShims') });
  const context = { originModulePath: join(repoRoot, 'packages/cli-common/src/accountService/index.ts') };
  const resolution = { type: 'sourceFile', filePath: join(repoRoot, 'node_modules/fs-polyfill/index.js') };
  assert.throws(() => check(context, 'node:fs', 'web', resolution), { type: 'NotFoundError' });
  assert.equal(check(context, 'fs', 'web', resolution), resolution);
  assert.equal(check(context, 'node:fs', 'ios', resolution), resolution);
});

test('the web UI runtime-path helper stays on a browser-safe cli-common leaf graph', async () => {
  const source = readFileSync(runtimeControlSource, 'utf8');
  const importMatch = source.match(
    /import\s*\{\s*isHappierRuntimePathWithinRoot\s*\}\s*from\s*['"]([^'"]+)['"]/u,
  );
  assert.ok(importMatch, 'the Personal Home runtime controls must import the canonical path predicate');

  const generatedDir = resolve(uiDir, '.expo', `web-cli-common-boundary-${process.pid}`);
  const outputDir = mkdtempSync(join(tmpdir(), 'happier-web-cli-common-boundary-'));
  const entryFile = join(generatedDir, 'entry.ts');
  try {
    mkdirSync(generatedDir, { recursive: true });
    writeFileSync(
      entryFile,
      `import { isHappierRuntimePathWithinRoot } from ${JSON.stringify(importMatch[1])};\n`
        + `globalThis.__happierRuntimePathBoundary = isHappierRuntimePathWithinRoot('/runtime/bin', '/runtime');\n`,
      'utf8',
    );

    const built = await buildProductionProofPageBundle({
      entryFile,
      outFile: join(outputDir, 'boundary.js'),
      minify: false,
    });
    const normalizedGraph = built.graphFiles.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      normalizedGraph.some((file) => file.endsWith('/packages/cli-common/src/happierRuntime/runtimePathMatching.ts')),
      'Metro must resolve the canonical cli-common runtime-path owner',
    );
    assert.equal(
      normalizedGraph.some((file) => (
        file.includes('/packages/cli-common/src/firstPartyRuntime/withFirstPartyPayloadMutationLock.')
        || file.includes('/node_modules/proper-lockfile/')
      )),
      false,
      'the browser graph must not reach the Node-only first-party payload lock',
    );

    const bundle = readFileSync(built.bundleFile, 'utf8');
    assert.doesNotThrow(() => new Script(bundle), 'the emitted classic-script bundle must parse');
    for (const forbidden of ['node:module', 'node:fs', 'proper-lockfile']) {
      assert.equal(bundle.includes(forbidden), false, `the emitted web bundle must not contain ${forbidden}`);
    }
  } finally {
    rmSync(generatedDir, { recursive: true, force: true });
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('boot schemas and shell presentation primitives stay outside the protocol action catalog graph', async () => {
  // The Account settings schema is read during app boot, and the shared Pressable backs every
  // shell control. Each must reach only the leaf schemas and values it uses; the action catalog
  // and the external action API are tens of megabytes of source that the boot path would
  // otherwise carry. One graph holds every root, so an anchor absent from it is absent from
  // each root's own closure.
  const roots = [
    'packages/protocol/src/account/settings/accountSettings.ts',
    'packages/plugin-ui/src/presentation/interaction/Pressable.tsx',
  ];
  const catalogAnchors = [
    'packages/protocol/src/actions/actionSpecs.ts',
    'packages/protocol/src/actions/externalActionApi.ts',
  ];

  const generatedDir = resolve(uiDir, '.expo', `web-boot-graph-boundary-${process.pid}`);
  const outputDir = mkdtempSync(join(tmpdir(), 'happier-web-boot-graph-boundary-'));
  const entryFile = join(generatedDir, 'entry.ts');
  try {
    mkdirSync(generatedDir, { recursive: true });
    writeFileSync(
      entryFile,
      roots.map((root, index) => `import * as root${index} from ${JSON.stringify(relative(generatedDir, resolve(repoRoot, root)).replaceAll('\\', '/'))};\n`).join('')
        + `globalThis.__happierBootGraphBoundary = [${roots.map((_, index) => `root${index}`).join(', ')}];\n`,
      'utf8',
    );

    const built = await buildProductionProofPageBundle({
      entryFile,
      outFile: join(outputDir, 'boundary.js'),
      minify: false,
    });
    const normalizedGraph = built.graphFiles.map((file) => file.replaceAll('\\', '/'));
    for (const root of roots) {
      assert.ok(normalizedGraph.some((file) => file.endsWith(`/${root}`)), `Metro must resolve ${root}`);
    }
    assert.deepEqual(
      catalogAnchors.filter((anchor) => normalizedGraph.some((file) => file.endsWith(`/${anchor}`))),
      [],
      'boot schemas and shell presentation primitives must not reach the protocol action catalog',
    );
  } finally {
    rmSync(generatedDir, { recursive: true, force: true });
    rmSync(outputDir, { recursive: true, force: true });
  }
});
