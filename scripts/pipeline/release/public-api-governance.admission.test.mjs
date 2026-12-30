import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import {
  analyzeCurrentPublicApiForEditorial,
  preparePublicApiGovernance,
  runRepositoryApiGovernance,
  resolvePreviousPublishedApiInventory,
} from './public-api-governance.mjs';

function inventory(symbols) {
  return {
    schemaVersion: 1,
    packageName: '@happier-dev/example',
    symbols,
  };
}

function declarations(alpha = 'value?: string') {
  return [
    '# Example API',
    '',
    '### `.` — `Alpha` (type)',
    '',
    '```ts',
    `type Alpha = { ${alpha}; };`,
    '```',
    '',
  ].join('\n');
}

test('release preparation derives the exact candidate channel and passes only a previous published tarball inventory into the canonical governance owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-prepare-'));
  let cleanupCalls = 0;
  try {
    const packageRoot = join(root, 'package');
    const previousRoot = join(root, 'previous');
    await mkdir(packageRoot, { recursive: true });
    await mkdir(previousRoot, { recursive: true });
    const previousInventoryPath = join(previousRoot, 'api-surface.json');
    const previousDeclarationsPath = join(previousRoot, 'api-declarations.md');
    await writeFile(
      join(packageRoot, 'api-surface.json'),
      `${JSON.stringify(inventory([{ specifier: '.', exportName: 'Alpha', kind: 'type' }]))}\n`,
    );
    await writeFile(join(packageRoot, 'api-declarations.md'), declarations());
    await writeFile(previousInventoryPath, `${JSON.stringify(inventory([]))}\n`);
    await writeFile(previousDeclarationsPath, declarations());

    for (const [candidateVersion, expectedReleaseChannel] of [
      ['0.1.0', 'stable'],
      ['0.1.0-preview.2', 'preview'],
      ['0.1.0-dev.2', 'publicdev'],
    ]) {
      const report = await preparePublicApiGovernance({
        profileId: 'example',
        packageName: '@happier-dev/example',
        packageRoot,
        candidateVersion,
        resolvePreviousPublishedInventoryImpl: async (input) => {
          assert.equal(input.releaseChannel, expectedReleaseChannel);
          return {
            previousVersion: '0.1.0-preview.1',
            previousInventoryPath,
            previousDeclarationsPath,
            cleanup: async () => {
              cleanupCalls += 1;
            },
          };
        },
        runApiGovernanceImpl: async (input) => {
          assert.deepEqual(input, {
            profileId: 'example',
            packageRoot,
            packageRootKind: 'source-complete-publication-sandbox',
            write: true,
            publishedVersion: candidateVersion,
            previousPublishedInventoryPath: previousInventoryPath,
          });
          return { status: 'current' };
        },
      });

      assert.equal(report.status, 'comparison');
      assert.deepEqual(report.facts.addedSymbols, ['.:Alpha']);
    }
    assert.equal(cleanupCalls, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the API check runs in a process of its own, with its memory budget and the packages staged by then', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-staged-'));
  try {
    const packageRoot = join(root, 'package');
    const dependency = join(packageRoot, 'node_modules', '@fixture', 'protocol');
    const ownerDir = join(root, 'scripts', 'api-governance');
    await mkdir(dependency, { recursive: true });
    await mkdir(ownerDir, { recursive: true });
    await writeFile(join(packageRoot, 'candidate.mjs'), `
      export const prime = () => import('@fixture/protocol/earlier');
      export const staged = () => import('@fixture/protocol/current');
    `);
    // The packing process has looked the package up before its files were staged.
    const { prime } = await import(pathToFileURL(join(packageRoot, 'candidate.mjs')).href);
    await assert.rejects(prime, { code: 'ERR_MODULE_NOT_FOUND' });
    await writeFile(join(dependency, 'package.json'), JSON.stringify({ exports: { './*': './dist/*.mjs' } }));
    await mkdir(join(dependency, 'dist'));
    await writeFile(join(dependency, 'dist', 'current.mjs'), 'export const name = "Alpha";');
    await writeFile(join(ownerDir, 'apiGovernance.mjs'), `
      import { getHeapStatistics } from 'node:v8';
      import { staged } from '../../package/candidate.mjs';
      export async function runApiGovernance(options) {
        if (options.fail) throw new Error('declaration graph is broken');
        const { name } = await staged();
        return { status: 'drift', name, options, heapGiB: getHeapStatistics().heap_size_limit / 2 ** 30 };
      }
    `);
    const options = { profileId: 'example', packageRoot, check: true };
    const report = await runRepositoryApiGovernance({ repositoryRoot: root, options });
    assert.equal(report.status, 'drift');
    assert.equal(report.name, 'Alpha');
    assert.deepEqual(report.options, options);
    assert.ok(report.heapGiB >= 8, `heap limit is ${report.heapGiB} GiB`);
    await assert.rejects(
      async () => runRepositoryApiGovernance({ repositoryRoot: root, options: { ...options, fail: true } }),
      /declaration graph is broken/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('editorial API analysis verifies source records and compares them before a candidate version is selected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-editorial-'));
  try {
    const packageRoot = join(root, 'package');
    const previousRoot = join(root, 'previous');
    await mkdir(packageRoot, { recursive: true });
    await mkdir(previousRoot, { recursive: true });
    const previousInventoryPath = join(previousRoot, 'api-surface.json');
    const previousDeclarationsPath = join(previousRoot, 'api-declarations.md');
    await writeFile(previousInventoryPath, `${JSON.stringify(inventory([]))}\n`);
    await writeFile(previousDeclarationsPath, declarations());

    // The candidate records are not committed: the analysis must have the
    // generator materialize them before it reads them.
    const analysis = await analyzeCurrentPublicApiForEditorial({
      profileId: 'example',
      packageName: '@happier-dev/example',
      packageRoot,
      sourceVersion: '0.1.0-preview.2',
      releaseChannel: 'preview',
      resolvePreviousPublishedInventoryImpl: async (input) => {
        assert.equal(input.candidateVersion, null, 'editorial analysis must not pretend a human-selected candidate version exists');
        assert.equal(input.releaseChannel, 'preview');
        return {
          previousVersion: '0.1.0-preview.1',
          previousInventoryPath,
          previousDeclarationsPath,
          cleanup: async () => {},
        };
      },
      runApiGovernanceImpl: async (input) => {
        assert.deepEqual(input, {
          profileId: 'example',
          packageRoot,
          packageRootKind: 'source-complete-publication-sandbox',
          check: true,
          writeGenerated: true,
        });
        await writeFile(
          join(packageRoot, 'api-surface.json'),
          `${JSON.stringify(inventory([{ specifier: '.', exportName: 'Alpha', kind: 'type' }]))}\n`,
        );
        await writeFile(join(packageRoot, 'api-declarations.md'), declarations());
        return { status: 'current' };
      },
    });

    assert.equal(analysis.sourceVersion, '0.1.0-preview.2');
    assert.equal(analysis.comparison.status, 'comparison');
    assert.deepEqual(analysis.comparison.facts.addedSymbols, ['.:Alpha']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('trusted release admission still generates the API records but tolerates committed-record drift', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-admission-'));
  try {
    const packageRoot = join(root, 'package');
    await mkdir(packageRoot, { recursive: true });
    const analysis = await analyzeCurrentPublicApiForEditorial({
      profileId: 'example',
      packageName: '@happier-dev/example',
      packageRoot,
      sourceVersion: '0.1.0-preview.2',
      releaseChannel: 'preview',
      verifyCurrentRecords: false,
      resolvePreviousPublishedInventoryImpl: async () => ({
        previousVersion: null,
        previousInventoryPath: null,
        previousDeclarationsPath: null,
        cleanup: async () => {},
      }),
      runApiGovernanceImpl: async (input) => {
        assert.equal(input.writeGenerated, true);
        await writeFile(join(packageRoot, 'api-surface.json'), `${JSON.stringify(inventory([]))}\n`);
        await writeFile(join(packageRoot, 'api-declarations.md'), declarations());
        // The exact-SHA CI check already owns committed-census currentness.
        return { status: 'drift' };
      },
    });
    assert.equal(analysis.comparison.status, 'dormant_pre_baseline');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('previous-publication resolver chooses the latest published tarball and rejects no history only as pre-baseline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-baseline-'));
  let extractedRoot = '';
  try {
    const baseline = await resolvePreviousPublishedApiInventory({
      packageName: '@happier-dev/example',
      candidateVersion: '0.1.0-preview.3',
      releaseChannel: 'preview',
      repositoryRoot: root,
      queryPublicationTimesImpl: async () => ({
        created: '2026-01-01T00:00:00.000Z',
        '0.1.0-preview.1': '2026-01-02T00:00:00.000Z',
        '0.1.0-preview.2': '2026-01-03T00:00:00.000Z',
        '0.1.0-preview.3': '2026-01-04T00:00:00.000Z',
      }),
      downloadPublishedTarballImpl: async ({ packageName, version, destinationDir }) => {
        assert.equal(packageName, '@happier-dev/example');
        assert.equal(version, '0.1.0-preview.2');
        const tarballPath = join(destinationDir, 'example.tgz');
        await writeFile(tarballPath, 'fixture tarball');
        return tarballPath;
      },
      extractArchivePayloadToDirectoryImpl: async ({ extractDir }) => {
        extractedRoot = extractDir;
        await mkdir(join(extractDir, 'package'), { recursive: true });
        await writeFile(
          join(extractDir, 'package', 'package.json'),
          JSON.stringify({ name: '@happier-dev/example', version: '0.1.0-preview.2' }),
        );
        await writeFile(join(extractDir, 'package', 'api-surface.json'), `${JSON.stringify(inventory([]))}\n`);
        await writeFile(join(extractDir, 'package', 'api-declarations.md'), declarations());
      },
    });

    assert.equal(baseline.previousVersion, '0.1.0-preview.2');
    assert.match(baseline.previousInventoryPath, /package\/api-surface\.json$/u);
    assert.match(baseline.previousDeclarationsPath, /package\/api-declarations\.md$/u);
    await baseline.cleanup();
    await assert.rejects(() => import('node:fs/promises').then(({ lstat }) => lstat(extractedRoot)), /ENOENT/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('previous-publication resolver keeps preview and stable history independent from newer dev publications', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-api-governance-channel-baseline-'));
  try {
    const publicationTimes = {
      created: '2026-01-01T00:00:00.000Z',
      '0.1.0': '2026-01-02T00:00:00.000Z',
      '0.1.0-preview.4': '2026-01-03T00:00:00.000Z',
      '0.1.0-dev.99': '2026-01-04T00:00:00.000Z',
    };
    const selectedVersions = [];
    const resolveBaseline = (releaseChannel) => resolvePreviousPublishedApiInventory({
      packageName: '@happier-dev/example',
      candidateVersion: null,
      releaseChannel,
      repositoryRoot: root,
      queryPublicationTimesImpl: async () => publicationTimes,
      downloadPublishedTarballImpl: async ({ version, destinationDir }) => {
        selectedVersions.push(version);
        const tarballPath = join(destinationDir, 'example.tgz');
        await writeFile(tarballPath, 'fixture tarball');
        return tarballPath;
      },
      extractArchivePayloadToDirectoryImpl: async ({ extractDir }) => {
        const version = selectedVersions.at(-1);
        await mkdir(join(extractDir, 'package'), { recursive: true });
        await writeFile(
          join(extractDir, 'package', 'package.json'),
          JSON.stringify({ name: '@happier-dev/example', version }),
        );
        await writeFile(join(extractDir, 'package', 'api-surface.json'), `${JSON.stringify(inventory([]))}\n`);
        await writeFile(join(extractDir, 'package', 'api-declarations.md'), declarations());
      },
    });

    const preview = await resolveBaseline('preview');
    assert.equal(preview.previousVersion, '0.1.0-preview.4');
    await preview.cleanup();

    const stable = await resolveBaseline('stable');
    assert.equal(stable.previousVersion, '0.1.0');
    await stable.cleanup();

    const dev = await resolveBaseline('dev');
    assert.equal(dev.previousVersion, '0.1.0-dev.99');
    await dev.cleanup();

    assert.deepEqual(selectedVersions, ['0.1.0-preview.4', '0.1.0', '0.1.0-dev.99']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('release preparation detects an ABI change against a slim published SDK tarball', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-slim-sdk-release-history-'));
  try {
    const packageRoot = join(root, 'candidate');
    const manifest = {
      name: '@happier-dev/sdk',
      version: '0.3.0-preview.2',
      exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    };
    async function writePackage(packageDir, version, type) {
      await mkdir(join(packageDir, 'dist'), { recursive: true });
      await writeFile(join(packageDir, 'package.json'), JSON.stringify({ ...manifest, version }));
      await writeFile(join(packageDir, 'dist/index.d.ts'), `export interface Example { value: ${type} }\n`);
    }
    await writePackage(packageRoot, manifest.version, 'number');
    const report = await preparePublicApiGovernance({
      profileId: 'sdk',
      packageName: manifest.name,
      packageRoot,
      candidateVersion: manifest.version,
      releaseChannel: 'preview',
      repositoryRoot: join(import.meta.dirname, '../../..'),
      resolvePreviousPublishedInventoryImpl: (input) => resolvePreviousPublishedApiInventory({
        ...input,
        queryPublicationTimesImpl: async () => ({ '0.3.0-preview.1': '2026-01-01T00:00:00Z' }),
        downloadPublishedTarballImpl: async ({ destinationDir }) => join(destinationDir, 'previous.tgz'),
        extractArchivePayloadToDirectoryImpl: async ({ extractDir }) => {
          await writePackage(join(extractDir, 'package'), '0.3.0-preview.1', 'string');
        },
      }),
    });
    assert.equal(report.status, 'comparison');
    assert.deepEqual(report.facts.unchangedSymbols, ['.:Example']);
    assert.deepEqual(report.facts.changedDeclarationBlocks, ['. — Example (type)']);
    assert.equal(report.disposition.humanReviewRequired, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
