import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { collectPolicyReport, resolvePolicyExitCode, runTestPolicy } from './validateTestPolicy.ts';

test('the terminal cleanup step of test:policy runs without ripgrep', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-policy-no-ripgrep-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const fence = 'packages/tests/src/testkit/terminal/cleanupFence.ts';
  for (const file of [fence, 'scripts/testing/migrations/lib/collectFileInventory.ts']) {
    mkdirSync(dirname(join(rootDir, file)), { recursive: true });
    copyFileSync(new URL(`../../${file}`, import.meta.url), join(rootDir, file));
  }
  const emptyPath = join(rootDir, 'bin');
  mkdirSync(emptyPath);
  const ignoredOutput = join(rootDir, 'packages/plugins/fixture/dist');
  mkdirSync(ignoredOutput, { recursive: true });
  writeFileSync(join(ignoredOutput, 'index.js'), 'ctx.terminal;\n');

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  const run = () => spawnSync(process.execPath, ['--experimental-strip-types', join(rootDir, fence)], {
    cwd: rootDir,
    env: { ...env, PATH: emptyPath },
    encoding: 'utf8',
  });
  const result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);

  const explicitSource = join(rootDir, 'packages/protocol/src/index.ts');
  mkdirSync(dirname(explicitSource), { recursive: true });
  writeFileSync(explicitSource, 'export const terminalPty = 1;\n');
  const sdkSource = join(rootDir, 'packages/plugin-sdk/src/ui/build/index.ts');
  mkdirSync(dirname(sdkSource), { recursive: true });
  writeFileSync(sdkSource, 'ctx.terminal;\n');
  const rejected = run();
  assert.ifError(rejected.error);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /packages\/protocol\/src\/index\.ts:1 \[duplicate-owner\]/);
  assert.match(rejected.stderr, /packages\/plugin-sdk\/src\/ui\/build\/index\.ts:1 \[plugin-transport-exposure\]/);
});

test('CLI rejects a new internal-module mock and reports its package, count and file', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-internal-mock-policy-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'apps/cli/src'), { recursive: true });
  writeFileSync(join(rootDir, 'apps/cli/src/new-mock.test.ts'), "vi.mock('./domainOwner');\n");
  const command = fileURLToPath(new URL('./validateTestPolicy.ts', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-strip-types', command], { cwd: rootDir, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /apps\/cli: 1 internal-module vi\.mock call\(s\) in 1 file\(s\)/);
  assert.match(result.stderr, /apps\/cli\/src\/new-mock\.test\.ts/);
});

test('advisory CLI output is opt-in without changing the policy verdict', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-policy-output-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'apps/ui/sources'), { recursive: true });
  writeFileSync(join(rootDir, 'apps/ui/sources/advisory.test.ts'), "it.skip('pending', () => {});\n");
  const command = fileURLToPath(new URL('./validateTestPolicy.ts', import.meta.url));
  const results = [[], ['--report-only']].map((args) => spawnSync(
    process.execPath, ['--experimental-strip-types', command, ...args],
    { cwd: rootDir, encoding: 'utf8' },
  ));
  for (const result of results) {
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.doesNotMatch(results[0]!.stdout, /advisory\.test\.ts/);
  assert.match(results[1]!.stdout, /advisory\.test\.ts/);
});

test('resolvePolicyExitCode ignores report-only findings', () => {
  const report = collectPolicyReport([
    {
      filePath: 'apps/ui/sources/example.test.tsx',
      content: "import { testUiMocks } from '@/dev/testkit/testUiMocks';",
    },
  ]);

  assert.equal(report.enforcedFindings.length, 0);
  assert.equal(report.reportOnlyFindings.length, 1);
  assert.equal(resolvePolicyExitCode(report), 0);
});

test('resolvePolicyExitCode fails when enforced findings exist', () => {
  const report = collectPolicyReport([
    {
      filePath: 'apps/ui/sources/example.test.tsx',
      content: "it.only('focus', () => {});",
    },
  ]);

  assert.equal(report.enforcedFindings.length, 1);
  assert.equal(resolvePolicyExitCode(report), 1);
});

test('resolvePolicyExitCode rejects a new internal mock even with a canonical UI fixture factory', () => {
  const report = collectPolicyReport([
    {
      filePath: 'apps/ui/sources/example.test.tsx',
      content: `
        vi.mock('@/modal', async () => {
          const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
          return createModalModuleMock().module;
        });
      `,
    },
  ]);

  assert.equal(report.enforcedFindings.length, 1);
  assert.equal(report.reportOnlyFindings.length, 1);
  assert.equal(resolvePolicyExitCode(report), 1);
});

function createRatchetFixture(t: TestContext) {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-test-policy-extension-import-boundary-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const source = 'apps/cli/src/policy-ratchet.test.ts';
  const extension = 'packages/plugins/acme/src/index.ts';
  mkdirSync(join(rootDir, 'apps/cli/src'), { recursive: true });
  mkdirSync(join(rootDir, 'packages/plugins/acme/src'), { recursive: true });
  const sourceBody = "vi.mock('./domainOwner');\nconst maybeTest = enabled ? it : it.skip;\n";
  const extensionBody = "import { something } from '@/api/types';\nexport const ok = true;\n";
  writeFileSync(join(rootDir, source), sourceBody);
  writeFileSync(join(rootDir, extension), extensionBody);
  const options = {
    rootDir,
    baseline: [
      {
        ruleId: 'no-new-internal-module-mocks',
        filePath: source,
        signature: '1 internal-module vi.mock call(s), baseline 0; replace internal mocks with composed tests.',
      },
      { ruleId: 'no-hidden-skip-alias', filePath: source, signature: 'Hidden skip aliases are forbidden in test files.' },
      { ruleId: 'extension-import:forbidden-alias', filePath: extension, signature: '@/api/types' },
    ],
  };
  return { options, source, sourceBody, extension, extensionBody };
}

test('test:policy accepts the recorded source and extension findings', async (t) => {
  const { options, extension } = createRatchetFixture(t);
  const report = await runTestPolicy(options);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.policy.enforcedFindings, []);
  assert.deepEqual(report.extensionImportBoundaries.violations, []);

  writeFileSync(join(options.rootDir, extension), 'export const ok = true;\n');
  const afterFix = await runTestPolicy(options);
  assert.equal(afterFix.exitCode, 0);
  assert.deepEqual(afterFix.staleBaseline.map(({ filePath }) => filePath), [extension]);
});

test('test:policy rejects a new source violation in a file with recorded debt', async (t) => {
  const { options, source, sourceBody } = createRatchetFixture(t);
  writeFileSync(join(options.rootDir, source), `${sourceBody}vi.mock('./anotherOwner');\n`);

  const report = await runTestPolicy(options);
  assert.equal(report.exitCode, 1);
  assert.equal(report.extensionImportBoundaries.ok, true);
  assert.deepEqual(report.policy.enforcedFindings.map(({ ruleId, filePath }) => [ruleId, filePath]), [
    ['no-new-internal-module-mocks', source],
  ]);
});

test('test:policy rejects a new extension import in a file with recorded debt', async (t) => {
  const { options, extension, extensionBody } = createRatchetFixture(t);
  writeFileSync(join(options.rootDir, extension), `${extensionBody}import '@/api/other';\n`);

  const report = await runTestPolicy(options);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.policy.enforcedFindings, []);
  assert.equal(report.extensionImportBoundaries.ok, false);
  assert.deepEqual(report.extensionImportBoundaries.violations.map(({ specifier }) => specifier), ['@/api/other']);
});

test('test:policy rejects another occurrence of a baselined file-level violation', async (t) => {
  const { options, source, sourceBody } = createRatchetFixture(t);
  writeFileSync(join(options.rootDir, source), `${sourceBody}const anotherTest = enabled ? it : it.skip;\n`);

  const report = await runTestPolicy(options);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.policy.enforcedFindings.map(({ ruleId }) => ruleId), ['no-hidden-skip-alias']);
});

test('test:policy enforces the FSL boundary for MIT production inputs with the FSL trees absent', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-test-policy-fsl-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const files = {
    'apps/cli/src/index.ts': "import '@happier-dev/server';",
    'apps/ui/sources/index.tsx': "export type { Server } from '../../server/sources/types';",
    'packages/sdk/src/index.ts': "export const load = () => import('@happier-dev/relay-server/runtime');",
    'packages/sdk/package.json': JSON.stringify({
      optionalDependencies: { '@happier-dev/relay-server': 'workspace:*' },
      devDependencies: { '@happier-dev/server': 'workspace:*' },
    }),
    'apps/cli/src/action.composed.child.ts': "import '@happier-dev/server';",
    'apps/ui/sources/account.composed.fixture.ts': "import '@happier-dev/server';",
    'apps/cli/src/index.test.ts': "import '@happier-dev/server';",
    'apps/ui/sources/dev/testkit/harness/server.ts': "import '@happier-dev/server';",
    'apps/stack/scripts/server.mjs': "import '@happier-dev/server';",
    'packages/tests/src/server.ts': "import '@happier-dev/relay-server';",
    'packages/sdk/src/serverClient.ts': "import '@happier-dev/server-client';",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(rootDir, file)), { recursive: true });
    writeFileSync(join(rootDir, file), content);
  }

  const report = await runTestPolicy({ rootDir, baseline: [] });

  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.extensionImportBoundaries.violations.map(({ filePath, specifier }) => [filePath, specifier]), [
    ['apps/cli/src/index.ts', '@happier-dev/server'],
    ['apps/ui/sources/index.tsx', '../../server/sources/types'],
    ['packages/sdk/package.json', '@happier-dev/relay-server'],
    ['packages/sdk/src/index.ts', '@happier-dev/relay-server/runtime'],
  ]);
});
