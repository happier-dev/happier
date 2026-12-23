import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createTypescriptModuleInspectionSession,
  inspectTypescriptModule,
  withTypescriptModuleInspectionSession,
} from './typescriptModuleInspection.ts';

const fixtureRoots: string[] = [];
// Workers a test spawned and must retire if its assertion did not.
const spawnedWorkers: number[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const pid of spawnedWorkers.splice(0)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
  }
  await Promise.all(fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'happier-typescript-inspection-'));
  fixtureRoots.push(root);
  await mkdir(join(root, 'plug#in'), { recursive: true });
  return root;
}

describe('per-Plugin TypeScript inspection worker', () => {
  it('starts workers only for scopes that inspect authored modules and retires unused scopes', async () => {
    // A folder name that only survives as a file URL, as every path on Windows does.
    const root = join(await createFixture(), 'work#space');
    await mkdir(join(root, 'plug#in'), { recursive: true });
    const runtime = join(root, 'packages/cli-common');
    const starts = join(root, 'starts');
    const authored = join(root, 'plug#in', 'identity.mjs');
    await mkdir(runtime, { recursive: true });
    await writeFile(starts, '');
    // Record actual child starts at the captured workspace's preload boundary.
    await writeFile(join(runtime, 'registerSourceRuntime.mjs'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, '1');`);
    await writeFile(authored, 'export const pid = process.pid;');
    const options = { workspaceRoot: root };
    const inspect = () => inspectTypescriptModule(authored);
    let resume!: () => void;
    const released = new Promise<void>(resolve => { resume = resolve; });
    const { late } = await withTypescriptModuleInspectionSession(async () => ({
      late: released.then(inspect),
    }), options);
    resume();
    await expect(late).rejects.toThrow(/closed/u);
    expect(await readFile(starts, 'utf8')).toBe('');

    await withTypescriptModuleInspectionSession(async () => {
      const [first, second] = await Promise.all([inspect(), inspect()]);
      expect(second).toEqual(first);
      expect(await withTypescriptModuleInspectionSession(inspect, options)).not.toEqual(first);
      expect(await inspect()).toEqual(first);
    }, options);
    expect(await readFile(starts, 'utf8')).toBe('11');
  });

  // IMPL-01C 2026-11-17: the worker sat in futex wait beside a defunct esbuild
  // child. tsx's synchronous transform waits on esbuild's service thread with
  // no deadline; when that thread dies (here: a binary whose version does not
  // match the API), its esbuild process exits and nothing in the worker can
  // observe it. The esbuild executable is the process boundary.
  it.skipIf(process.platform === 'win32')('fails the session when its esbuild service exits instead of waiting forever', async () => {
    const root = await createFixture();
    const mismatched = join(root, 'esbuild-mismatched');
    await writeFile(mismatched, "#!/bin/sh\nprintf '\\006\\000\\000\\0000.0.0x'\nexec cat >/dev/null\n", { mode: 0o755 });
    const authored = join(root, 'plug#in', 'authored.mts');
    await writeFile(authored, 'export const READY: boolean = true;\n', 'utf8');
    vi.stubEnv('ESBUILD_BINARY_PATH', mismatched);
    const session = createTypescriptModuleInspectionSession({ onSpawn: pid => { if (pid) spawnedWorkers.push(pid); } });
    try {
      await expect(session.inspect(authored)).rejects.toThrow(/esbuild service exited/u);
      await expect(session.inspect(authored)).rejects.toThrow(/esbuild service exited/u);
    } finally {
      await session.close().catch(() => {});
    }
  }, 60_000);
  it('loads transitive workspace imports from the captured source', async () => {
    const root = await createFixture();
    const cliCommon = fileURLToPath(new URL('../../../../../packages/cli-common/', import.meta.url));
    const require = createRequire(import.meta.url);
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await symlink(dirname(require.resolve('tsx/package.json')), join(root, 'node_modules/tsx'),
      process.platform === 'win32' ? 'junction' : 'dir');
    await cp(cliCommon, join(root, 'packages/cli-common'), {
      recursive: true,
      filter: path => path === cliCommon || /\.(?:mjs|cjs)$/u.test(basename(path)),
    });
    await mkdir(join(root, 'packages/agents'), { recursive: true });
    await writeFile(join(root, 'packages/agents/package.json'), JSON.stringify({
      name: '@happier-dev/agents',
      exports: { './agent-ids': { 'happier-source': './agent-ids.mts' } },
    }));
    await writeFile(join(root, 'packages/agents/agent-ids.mts'), 'export const AGENT_IDS = ["captured"];');
    const authored = join(root, 'plug#in', 'authored.mts');
    await writeFile(authored, 'export { AGENT_IDS } from "@happier-dev/agents/agent-ids";');
    const session = createTypescriptModuleInspectionSession({ workspaceRoot: root });
    try {
      await expect(session.inspect(authored)).resolves.toMatchObject({ AGENT_IDS: ['captured'] });
    } finally {
      await session.close();
    }
  }, 120_000);

  it('shares one dependency graph within an inspection session and isolates the next session', async () => {
    const root = await createFixture();
    const shared = join(root, 'plug#in', 'shared.mts');
    const first = join(root, 'plug#in', 'first.mts');
    const second = join(root, 'plug#in', 'second.mts');
    await writeFile(shared, `
      globalThis.inspectionEvaluations = (globalThis.inspectionEvaluations ?? 0) + 1;
      export const evaluation = globalThis.inspectionEvaluations;
    `);
    for (const path of [first, second]) await writeFile(path, 'export { evaluation } from "./shared.mjs";');
    for (let invocation = 0; invocation < 2; invocation += 1) {
      const session = createTypescriptModuleInspectionSession();
      try {
        await expect(session.inspect(first)).resolves.toMatchObject({ evaluation: 1 });
        await expect(session.inspect(second)).resolves.toMatchObject({ evaluation: 1 });
      } finally { await session.close(); }
    }
  }, 120_000);
  it('closes after inspection even when the authored module retains a runtime timer', async () => {
    const root = await createFixture();
    const authored = join(root, 'plug#in', 'runtime-timer.mts');
    await writeFile(authored, 'setInterval(() => {}, 60_000);\nexport const READY = true;\n', 'utf8');
    let workerPid: number | undefined;
    let closed = false;
    const session = createTypescriptModuleInspectionSession({ onSpawn: pid => { workerPid = pid; } });
    try {
      await expect(session.inspect(authored)).resolves.toMatchObject({ READY: true });
      void session.close().then(() => { closed = true; });
      await vi.waitFor(() => expect(closed).toBe(true), { timeout: 2_000 });
    } finally {
      // Only this fixture's child is retired after a failing assertion.
      if (!closed && workerPid) process.kill(workerPid, 'SIGTERM');
      await session.close();
    }
  }, 120_000);
  it('lets the containing publication own elapsed time while valid inspection is pending', async () => {
    const root = await createFixture();
    const authored = join(root, 'plug#in', 'delayed.mts');
    await writeFile(authored, 'await new Promise(resolve => setTimeout(resolve, 50));\nexport const READY = true;\n', 'utf8');
    // The parent clock is a real system boundary. The isolated worker retains
    // its own clock and must be allowed to finish after the old local cutoff.
    vi.useFakeTimers();
    const session = createTypescriptModuleInspectionSession();
    try {
      const result = session.inspect(authored).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await vi.advanceTimersByTimeAsync(180_001);
      expect(await result).toMatchObject({ value: { READY: true } });
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  }, 120_000);
  it('loads several authored modules through one isolated process', async () => {
    const root = await createFixture();
    const first = join(root, 'plug#in', 'first.ts');
    const second = join(root, 'plug#in', 'second.ts');
    await writeFile(first, 'export const FIRST = { value: 1 };\n', 'utf8');
    await writeFile(second, 'export const SECOND = { value: 2 };\n', 'utf8');
    let spawnCount = 0;
    const session = createTypescriptModuleInspectionSession({ onSpawn: () => { spawnCount += 1; } });
    try {
      await expect(session.inspect(first)).resolves.toMatchObject({ FIRST: { value: 1 } });
      await expect(session.inspect(second)).resolves.toMatchObject({ SECOND: { value: 2 } });
      expect(spawnCount).toBe(1);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('inspects the Codex authored manifest within the worker heap budget', async () => {
    const manifestPath = fileURLToPath(new URL(
      '../../../../../packages/plugins/codex/src/manifest.ts',
      import.meta.url,
    ));
    const session = createTypescriptModuleInspectionSession();
    try {
      await expect(session.inspect(manifestPath)).resolves.toMatchObject({
        PLUGIN_MANIFEST: { id: 'happier.agent.codex' },
      });
    } finally {
      await session.close();
    }
  }, 120_000);

  it('inspects the required Claude authored manifest through canonical source resolution', async () => {
    const manifestPath = fileURLToPath(new URL(
      '../../../../../packages/plugins/claude/src/manifest.ts',
      import.meta.url,
    ));
    const session = createTypescriptModuleInspectionSession();
    try {
      await expect(session.inspect(manifestPath)).resolves.toMatchObject({
        PLUGIN_MANIFEST: { id: 'happier.agent.claude' },
      });
    } finally {
      await session.close();
    }
  }, 240_000);

  it('inspects canonical package source exports without compiler declaration aliases', async () => {
    const root = await createFixture();
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
    // A compiler declaration alias can point at installed bytes from an older SDK.
    // The source-tool worker must select the canonical source export instead.
    await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: {
      '@happier-dev/protocol/agents/antigravity/oauth-profile': ['./stale-profile.d.ts'],
    } } }), 'utf8');
    await writeFile(join(root, 'stale-profile.d.ts'), 'export { ANTIGRAVITY_OAUTH_PROFILE } from "./stale-profile.js";\n', 'utf8');
    await writeFile(join(root, 'stale-profile.js'), 'export const ANTIGRAVITY_OAUTH_PROFILE = {};\n', 'utf8');
    const sourceProfile = join(root, 'plug#in', 'source-profile.ts');
    await writeFile(sourceProfile, [
      "import { ANTIGRAVITY_OAUTH_PROFILE } from '@happier-dev/protocol/agents/antigravity/oauth-profile';",
      'export const SOURCE_PROFILE = { allowRawAuthorizationCode: ANTIGRAVITY_OAUTH_PROFILE.allowRawAuthorizationCode };',
    ].join('\n'), 'utf8');
    const ownerUrl = new URL('./typescriptModuleInspection.ts', import.meta.url).href;
    const sourceRuntimePath = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
    // The inspector must not inherit compiler-only aliases from the invoking cwd.
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', sourceRuntimePath, '--input-type=module', '-e',
      [
        `const { createTypescriptModuleInspectionSession } = await import(${JSON.stringify(ownerUrl)});`,
        'const session = createTypescriptModuleInspectionSession();',
        'try { console.log(JSON.stringify(await session.inspect(process.argv[1]))); } finally { await session.close(); }',
      ].join('\n'),
      sourceProfile,
    ], { cwd: root });
    expect(JSON.parse(stdout.trim())).toMatchObject({ SOURCE_PROFILE: { allowRawAuthorizationCode: true } });
  }, 120_000);

  it('carries a multi-byte character that straddles a stdout chunk boundary', async () => {
    // The worker answers over a pipe, and a pipe hands back chunks with no
    // regard for character boundaries. This is the real shape of a bundled
    // plugin manifest: its translations carry CJK, and a corrupted one is
    // published into `.happier-plugin/plugin.json` as mojibake with valid JSON
    // around it, so nothing downstream can notice.
    //
    // The split is unavoidable rather than aimed: every character here is three
    // bytes and the payload is far longer than one pipe chunk, so whatever
    // offset a chunk ends at, it lands mid-character unless it happens to be
    // divisible by three — and the next chunk boundary will not be. Aiming at a
    // single seam instead would depend on the response envelope's own length
    // and would silently stop testing anything.
    const root = await createFixture();
    const wide = join(root, 'plug#in', 'wide.ts');
    const value = '\u8be5'.repeat(80_000);
    await writeFile(
      wide,
      `export const WIDE = { value: ${JSON.stringify(value)} };\n`,
      'utf8',
    );
    const session = createTypescriptModuleInspectionSession();
    try {
      const inspected = await session.inspect(wide) as Readonly<{ WIDE: { value: string } }>;
      expect(inspected.WIDE.value).not.toContain('\ufffd');
      expect(inspected.WIDE.value).toBe(value);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('contains an authored module that terminates its worker process', async () => {
    const root = await createFixture();
    const terminating = join(root, 'plug#in', 'terminating.ts');
    await writeFile(terminating, 'process.exit(23);\n', 'utf8');
    const session = createTypescriptModuleInspectionSession();
    try {
      await expect(session.inspect(terminating)).rejects.toThrow(/worker exited/u);
      // A later request in the same session names the terminal cause, not only "closed".
      await expect(session.inspect(join(root, 'plug#in', 'later.ts'))).rejects.toThrow(/exited with status 23/u);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('inspects an answer larger than 4 MiB and keeps the session usable', async () => {
    const root = await createFixture();
    const oversized = join(root, 'plug#in', 'oversized.ts');
    await writeFile(oversized, "export const VALUE = 'x'.repeat(5 * 1024 * 1024);\n", 'utf8');
    const session = createTypescriptModuleInspectionSession();
    try {
      const inspected = await session.inspect(oversized) as Readonly<{ VALUE: string }>;
      expect(inspected.VALUE).toBe('x'.repeat(5 * 1024 * 1024));
      // A large answer must not take down the shared session for every other plugin.
      const small = join(root, 'plug#in', 'small.ts');
      await writeFile(small, "export const SMALL = 1;\n", 'utf8');
      await expect(session.inspect(small)).resolves.toEqual({ SMALL: 1 });
    } finally {
      await session.close();
    }
  }, 120_000);

  it('answers only the exports the caller reads', async () => {
    const root = await createFixture();
    const manifest = join(root, 'plug#in', 'manifest.ts');
    // An authored plugin object that embeds its manifest must not double the answer.
    await writeFile(manifest, [
      "export const PLUGIN_MANIFEST = { id: 'fixture', text: 'x'.repeat(3 * 1024 * 1024) };",
      'export const FIXTURE_PLUGIN = { manifest: PLUGIN_MANIFEST };',
      '',
    ].join('\n'), 'utf8');
    const session = createTypescriptModuleInspectionSession();
    try {
      const inspected = await session.inspect(manifest, { exports: ['PLUGIN_MANIFEST'] }) as Record<string, unknown>;
      expect(Object.keys(inspected).sort()).toEqual(['FIXTURE_PLUGIN', 'PLUGIN_MANIFEST']);
      expect(inspected.PLUGIN_MANIFEST).toMatchObject({ id: 'fixture' });
      expect(inspected.FIXTURE_PLUGIN).toBeUndefined();
    } finally {
      await session.close();
    }
  }, 120_000);

  it('rejects unanswered inspection even when the authored module exits successfully', async () => {
    const root = await createFixture();
    const terminating = join(root, 'plug#in', 'terminating-zero.ts');
    await writeFile(terminating, 'process.exit(0);\n', 'utf8');
    const session = createTypescriptModuleInspectionSession();
    const inspected = session.inspect(terminating).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await session.close();
    // Closure is the worker's terminal fact; it must settle every request.
    expect(await Promise.race([inspected, Promise.resolve({ unanswered: true })]))
      .toMatchObject({ error: expect.any(Error) });
  }, 120_000);
});
import { execFile } from 'node:child_process';
