import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { expect, test } from 'vitest';

const owner = new URL('./hostProvidedModules.mjs', import.meta.url).href;

function derive(packageRoot, temporary) {
  const script = `const { deriveHostProvidedProtocolModules } = await import(${JSON.stringify(owner)});
await deriveHostProvidedProtocolModules({ packageRoot: ${JSON.stringify(packageRoot)}, publicSources: new Set(['a']), exports: {} });`;
  // These subprocesses model authoring before any build has been admitted.
  const env = { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary };
  delete env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  return once(child, 'close').then(([code]) => ({ code, stderr }));
}

function expectAnalyses(results, count) {
  const stderr = results.map(result => result.stderr).join('\n');
  expect(results.every(({ code }) => code === 0), stderr).toBe(true);
  expect(stderr.split('\n').filter(line => line.includes('[protocol-host-modules] analyzed'))).toHaveLength(count);
}

// 2026-11-16 19:30–20:00Z: concurrent test preparations each re-derived the same Protocol
// host-module graph (7–25 min each under load). A build then works in copies of the tree, and
// each copy derived it again. Equal inputs are analyzed once; the others adopt that result.
test('derivations over equal inputs, at once or in a copy, analyze the import graph once', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'protocol-host-single-flight-'));
  const [packageRoot, copy] = [join(temporary, 'one'), join(temporary, 'copy')];
  try {
    await mkdir(join(packageRoot, 'src/plugins/ui'), { recursive: true });
    await writeFile(join(packageRoot, 'src/a.ts'), 'export const a = 1;\n');
    expectAnalyses(await Promise.all([1, 2, 3].map(() => derive(packageRoot, temporary))), 1);
    await cp(packageRoot, copy, { recursive: true, filter: path => !path.endsWith('node_modules') });
    expectAnalyses([await derive(copy, temporary)], 0);
    await writeFile(join(copy, 'src/a.ts'), 'export const a = 2;\n');
    expectAnalyses([await derive(copy, temporary)], 1);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}, 120_000);
