import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it as test } from 'vitest';

import { assertHostCanExcludeBundledPlugin, createBundledPluginPublicationFailure, readBundledPluginPublicationFailures, readHostRequiredBundledPlugins, writeBundledPluginPublicationFailures } from '../../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';
import { BUNDLED_PLUGIN_PUBLICATION_DIAGNOSTIC_CODES, classifyBundledPluginPublicationFailures, parseBundledPluginPublicationFailures, readBundledPluginUiArtifactsDigest } from '../../../../packages/cli-common/bundledPluginPublicationPolicy.mjs';

test.each([
  ['cliproxyapi', 'happier.provider.cliproxyapi'],
  ['claude', 'happier.agent.claude'],
])('isolates %s publication failures after migrating its host imports', (packageId, pluginId) => {
  const packageName = `@happier-dev/plugins-${packageId}`;
  const failure = createBundledPluginPublicationFailure({
    repoRoot: '', packageName, pluginId,
    error: new Error('plugin publication failed'),
  });
  assert.deepEqual(failure, {
    packageName, pluginId,
    diagnostic: { code: 'plugin_package_build_failed', message: 'plugin publication failed' },
  });
});

test('a UI record carries the graph it evaluated and a later publication supersedes it', () => {
  const root = mkdtempSync(join(tmpdir(), 'happier-ui-record-scope-'));
  try {
    const pluginRoot = join(root, 'packages', 'plugins', 'codex');
    mkdirSync(join(root, 'apps', 'cli', 'src'), { recursive: true });
    writeFileSync(join(root, 'apps', 'cli', 'src', 'start.ts'), "import { start } from '@happier-dev/plugins-codex/start';\n");
    const created = createBundledPluginPublicationFailure({
      repoRoot: root, packageName: '@happier-dev/plugins-codex', pluginId: 'happier.agent.codex',
      code: 'plugin_ui_artifact_invalid', error: new Error('Bundled Plugin UI artifact manifest is missing'),
    });
    const [record] = parseBundledPluginPublicationFailures(JSON.stringify([created]));
    assert.equal(record!.uiArtifactsDigest, null);
    const classifyNow = () => classifyBundledPluginPublicationFailures([record!],
      () => readBundledPluginUiArtifactsDigest(pluginRoot));
    // Same graph: the required package is retained (reported), never withdrawn or fatal.
    assert.deepEqual(classifyNow(), { withdrawn: [], superseded: [], retained: [record] });
    mkdirSync(join(pluginRoot, 'dist', 'happier-plugin-ui'), { recursive: true });
    writeFileSync(join(pluginRoot, 'dist', 'happier-plugin-ui', 'ui-artifacts.json'), '{"version":2,"entries":[]}');
    assert.deepEqual(classifyNow(), { withdrawn: [], superseded: [record], retained: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('one publication diagnostic code set validates persisted failures', () => {
  assert.deepEqual(BUNDLED_PLUGIN_PUBLICATION_DIAGNOSTIC_CODES, [
    'plugin_package_build_failed', 'plugin_manifest_invalid', 'plugin_ui_artifact_invalid',
  ]);
  for (const code of BUNDLED_PLUGIN_PUBLICATION_DIAGNOSTIC_CODES) {
    assert.equal(parseBundledPluginPublicationFailures(JSON.stringify([{
      packageName: '@happier-dev/plugins-inspector', pluginId: 'happier.inspector',
      diagnostic: { code, message: 'failure' },
    }]))[0]!.diagnostic.code, code);
  }
});

test('a development build stops only for a plugin the CLI imports while it loads', () => {
  const root = mkdtempSync(join(tmpdir(), 'happier-required-plugin-'));
  const write = (path: string, source: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), source);
  };
  try {
    write('apps/cli/src/start.ts', [
      "// import '@happier-dev/plugins-comment';",
      "import type { A } from '@happier-dev/plugins-type';",
      "import { type B } from '@happier-dev/plugins-inline-type';",
      "import { value, type C } from '@happier-dev/plugins-value/facts';",
      "export const later = () => import('@happier-dev/plugins-later');",
    ].join('\n'));
    write('packages/cli-common/src/effect.ts', "import '@happier-dev/plugins-effect';\nexport { x } from '@happier-dev/plugins-reexport';\n");
    write('apps/cli/src/start.test.ts', "import '@happier-dev/plugins-test';\n");
    write('apps/cli/src/dev/testkit/fixture.ts', "import '@happier-dev/plugins-testkit';\n");
    write('apps/ui/sources/page.ts', "import '@happier-dev/plugins-app';\n");
    assert.deepEqual([...readHostRequiredBundledPlugins(root)].sort(), [
      '@happier-dev/plugins-effect', '@happier-dev/plugins-reexport', '@happier-dev/plugins-value']);
    const original = new Error('the package export is missing');
    assert.throws(
      () => createBundledPluginPublicationFailure({ repoRoot: root, packageName: '@happier-dev/plugins-value', error: original }),
      (error: unknown) => error instanceof Error && error.cause === original
        && /plugins-value' is required by host code: the package export is missing/.test(error.message),
    );
    const left = createBundledPluginPublicationFailure({ repoRoot: root, packageName: '@happier-dev/plugins-later', error: original });
    assert.equal(left.diagnostic.message, 'the package export is missing');
    assert.equal(left.requiredByHost, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scoped publication replaces only evaluated packages and preserves unrelated failures', () => {
  const root = mkdtempSync(join(tmpdir(), 'happier-scoped-failures-'));
  const failure = (id: string) => ({
    packageName: `@happier-dev/plugins-${id}`, pluginId: `happier.${id}`,
    diagnostic: { code: 'plugin_manifest_invalid' as const, message: `${id} cannot publish` },
  });
  try {
    writeBundledPluginPublicationFailures(root, [failure('a'), failure('b')]);
    writeBundledPluginPublicationFailures(root, [], ['@happier-dev/plugins-b']);
    assert.deepEqual(readBundledPluginPublicationFailures(root), [failure('a')]);
    writeBundledPluginPublicationFailures(root, [failure('b')], ['@happier-dev/plugins-b']);
    assert.deepEqual(readBundledPluginPublicationFailures(root), [failure('a'), failure('b')]);
    writeBundledPluginPublicationFailures(root, []);
    assert.deepEqual(readBundledPluginPublicationFailures(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the required plugins are read from this checkout', () => {
  const required = readHostRequiredBundledPlugins(fileURLToPath(new URL('../../../../', import.meta.url)));
  assert.ok(required.has('@happier-dev/plugins-claude'));
  assert.throws(() => assertHostCanExcludeBundledPlugin(
    fileURLToPath(new URL('../../../../', import.meta.url)), '@happier-dev/plugins-claude'), /required by host code/);
});
