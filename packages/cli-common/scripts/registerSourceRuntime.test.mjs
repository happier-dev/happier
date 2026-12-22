import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('registers the source runtime through Vitest SSR without import.meta.resolve', async () => {
  expect(import.meta.resolve).toBeUndefined();
  await expect(import('../registerSourceRuntime.mjs')).resolves.toBeDefined();
});

it('keeps application preloads out of the synchronous transform worker', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-source-preload-'));
  try {
    const source = join(directory, 'source.cts');
    const application = join(directory, 'application.cjs');
    const entry = join(directory, 'entry.cjs');
    await writeFile(source, 'enum Value { Answer = 42 }; module.exports = Value.Answer;');
    await writeFile(application, `
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { isMainThread } = require('node:worker_threads');
writeFileSync(join(__dirname, isMainThread ? 'application-preloaded' : 'unexpected-worker-preload'), '');
`);
    await writeFile(entry, `
const { equal } = require('node:assert/strict');
const nodeOptions = process.env.NODE_OPTIONS;
console.log('entry ready:', require('./source.cts'));
equal(process.env.NODE_OPTIONS, nodeOptions);
`);
    const loader = new URL('../registerSourceRuntime.mjs', import.meta.url);
    const env = {
      ...process.env,
      HAPPIER_STACK_TOOLING_PACKAGES: 'live',
      NODE_OPTIONS: `--require=${JSON.stringify(application)} --import=${loader.href}`,
    };
    delete env.ESBUILD_WORKER_THREADS;
    const { stdout } = await promisify(execFile)(process.execPath, [entry], { env });
    expect(stdout.trim()).toBe('entry ready: 42');
    const files = await readdir(directory);
    expect(files).toContain('application-preloaded');
    expect(files).not.toContain('unexpected-worker-preload');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
