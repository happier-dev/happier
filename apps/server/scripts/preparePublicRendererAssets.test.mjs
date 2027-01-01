import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

async function backdate(filePath) {
  const past = new Date(Date.now() - 5_000);
  await utimes(filePath, past, past);
}

async function createRendererFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'prepare-public-renderer-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const serverDir = join(root, 'apps', 'server');
  const scriptsDir = join(serverDir, 'scripts');
  const inputFile = join(root, 'viewer-input.ts');
  const profileInputFile = join(root, 'profile-input.ts');
  const countFile = join(root, 'counts.json');
  const shareOutput = join(serverDir, 'viewer.generated.ts');
  const profileOutput = join(serverDir, 'profile.generated.mjs');

  await mkdir(scriptsDir, { recursive: true });
  await writeFile(inputFile, 'v1', 'utf8');
  await writeFile(profileInputFile, 'p1', 'utf8');
  await writeFile(countFile, JSON.stringify({ share: 0, profile: 0 }), 'utf8');
  await writeFile(join(serverDir, 'package.json'), '{"name":"fixture-server"}\n', 'utf8');
  await writeFile(join(serverDir, 'tsconfig.json'), '{}\n', 'utf8');
  await writeFile(join(serverDir, 'tsconfig.publicViewer.json'), '{}\n', 'utf8');
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8');
  await writeFile(
    join(scriptsDir, 'publicRendererAssetPaths.mjs'),
    "export const PUBLIC_RENDERER_ASSET_PATHS = { share: 'viewer.generated.ts', profile: 'profile.generated.mjs' };\n",
    'utf8',
  );
  await copyFile(
    new URL('./preparePublicRendererAssets.mjs', import.meta.url),
    join(scriptsDir, 'preparePublicRendererAssets.mjs'),
  );
  await writeFile(join(scriptsDir, 'buildPublicShareViewer.mjs'), `
    import { readFile, writeFile } from 'node:fs/promises';
    export async function buildPublicShareViewerBundle() {
      const counts = JSON.parse(await readFile(${JSON.stringify(countFile)}, 'utf8'));
      counts.share += 1;
      await writeFile(${JSON.stringify(countFile)}, JSON.stringify(counts), 'utf8');
      const body = await readFile(${JSON.stringify(inputFile)}, 'utf8');
      await writeFile(${JSON.stringify(shareOutput)}, 'share:' + body, 'utf8');
      return { inputPaths: [${JSON.stringify(inputFile)}] };
    }
  `, 'utf8');
  await writeFile(join(scriptsDir, 'buildPublicProfileRenderer.mjs'), `
    import { readFile, writeFile } from 'node:fs/promises';
    export async function buildPublicProfileRenderer({ sourcePrefix }) {
      const counts = JSON.parse(await readFile(${JSON.stringify(countFile)}, 'utf8'));
      counts.profile += 1;
      await writeFile(${JSON.stringify(countFile)}, JSON.stringify(counts), 'utf8');
      const profileInputs = [${JSON.stringify(profileInputFile)}];
      const prefix = await sourcePrefix?.(profileInputs) ?? '';
      await writeFile(${JSON.stringify(profileOutput)}, prefix + 'export const profile = 1;\\n', 'utf8');
      return { inputPaths: profileInputs };
    }
  `, 'utf8');

  // Backdate static fixture inputs so startedAt guard treats them as settled before the first run.
  for (const path of [
    inputFile,
    profileInputFile,
    join(serverDir, 'package.json'),
    join(serverDir, 'tsconfig.json'),
    join(serverDir, 'tsconfig.publicViewer.json'),
    join(root, 'pnpm-lock.yaml'),
    join(scriptsDir, 'publicRendererAssetPaths.mjs'),
    join(scriptsDir, 'preparePublicRendererAssets.mjs'),
    join(scriptsDir, 'buildPublicShareViewer.mjs'),
    join(scriptsDir, 'buildPublicProfileRenderer.mjs'),
  ]) {
    await backdate(path);
  }

  const readCounts = async () => JSON.parse(await readFile(countFile, 'utf8'));
  return {
    root,
    serverDir,
    scriptPath: join(scriptsDir, 'preparePublicRendererAssets.mjs'),
    profileBuilderPath: join(scriptsDir, 'buildPublicProfileRenderer.mjs'),
    inputFile,
    profileInputFile,
    shareOutput,
    profileOutput,
    readCounts,
  };
}

test('CLI and default preparePublicRendererAssets reuse currentness on warm unchanged inputs, rebuild on edit or missing outputs, and keep exact tracing', async (t) => {
  const fixture = await createRendererFixture(t);

  // Pre-import buildPublicProfileRenderer in-process (like buildRuntime.ts) before running
  // preparePublicRendererAssets so its builder script is already in Node's ESM cache.
  await import(pathToFileURL(fixture.profileBuilderPath).href);
  const mod = await import(`${pathToFileURL(fixture.scriptPath).href}?t=${Date.now()}`);

  // Cold in-process run builds once and records currentness metadata (including pre-imported builders).
  await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 1, profile: 1 });
  assert.equal(await readFile(fixture.shareOutput, 'utf8'), 'share:v1');

  // Warm unchanged CLI and API runs skip both builders completely.
  await execFileAsync(process.execPath, [fixture.scriptPath], { cwd: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 1, profile: 1 });
  assert.deepEqual(await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir }), []);
  assert.deepEqual(await fixture.readCounts(), { share: 1, profile: 1 });

  // Editing a share input invalidates currentness and triggers an in-process rebuild.
  await writeFile(fixture.inputFile, 'v2-edited', 'utf8');
  await backdate(fixture.inputFile);
  await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 2, profile: 2 });
  assert.equal(await readFile(fixture.shareOutput, 'utf8'), 'share:v2-edited');

  // Editing a pre-imported builder script still invalidates currentness on the next warm run.
  const prevBuilder = await readFile(fixture.profileBuilderPath, 'utf8');
  await writeFile(fixture.profileBuilderPath, `${prevBuilder}\n// touched\n`, 'utf8');
  await backdate(fixture.profileBuilderPath);
  await execFileAsync(process.execPath, [fixture.scriptPath], { cwd: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 3, profile: 3 });

  // Editing a profile-only input invalidates currentness and rebuilds.
  await writeFile(fixture.profileInputFile, 'p2-edited', 'utf8');
  await backdate(fixture.profileInputFile);
  await execFileAsync(process.execPath, [fixture.scriptPath], { cwd: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 4, profile: 4 });

  // Removing share output invalidates currentness and rebuilds both.
  await unlink(fixture.shareOutput);
  await execFileAsync(process.execPath, [fixture.scriptPath], { cwd: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 5, profile: 5 });
  assert.equal(await readFile(fixture.shareOutput, 'utf8'), 'share:v2-edited');

  // Removing profile output invalidates currentness and rebuilds both.
  await unlink(fixture.profileOutput);
  await execFileAsync(process.execPath, [fixture.scriptPath], { cwd: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 6, profile: 6 });

  // Explicit incremental: false forces a full rebuild even on warm unchanged inputs.
  await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir, incremental: false });
  assert.deepEqual(await fixture.readCounts(), { share: 7, profile: 7 });

  // Re-establish metadata, then verify traceInputs: true (even with incremental: true) returns full traced inputs.
  await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir });
  assert.deepEqual(await fixture.readCounts(), { share: 8, profile: 8 });
  const traced = await mod.preparePublicRendererAssets({ projectDir: fixture.serverDir, traceInputs: true, incremental: true });
  assert.deepEqual(await fixture.readCounts(), { share: 9, profile: 9 });
  assert.ok(traced.includes(fixture.inputFile));
  assert.ok(traced.includes(fixture.profileInputFile));
});
