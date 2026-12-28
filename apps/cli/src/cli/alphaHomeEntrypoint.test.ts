import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const cliEntry = new URL('../index.ts', import.meta.url).href;
const sourceLoader = fileURLToPath(new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));

it.skipIf(process.platform === 'win32')('resolves a member Agent from alpha and an independently installed stable child from stable', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'happier-member-release-ring-'));
  const memberHome = join(temp, 'member');
  const runtimeSpec = {
    id: 'release-fixture', title: 'Release fixture', binaryName: 'release-fixture', sourcePreferenceDefault: 'managed-first',
    manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
    managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/agent', binaryName: 'release-fixture' },
  };
  const loader = ['--conditions=happier-source', '--import', sourceLoader];
  const operation = JSON.stringify({ kind: 'resolve', runtimeSpec }) + '\n';
  const env = { HOME: memberHome, USERPROFILE: memberHome, PATH: process.env.PATH, NODE_DISABLE_COMPILE_CACHE: '1' };

  async function write(path: string, value: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value, { mode: 0o755 });
  }

  try {
    const stableTool = join(memberHome, '.happier', 'tools', 'providers', runtimeSpec.id, 'current', 'bin', 'release-fixture');
    const alphaTool = stableTool.replace('/.happier/', '/.happier-alpha/');
    await write(stableTool, '#!/bin/sh\necho stable\n');
    await write(alphaTool, '#!/bin/sh\necho alpha\n');

    const stableEntry = join(temp, 'stable-program', 'index.mjs');
    const alphaEntry = join(temp, 'alpha-program', 'index.mjs');
    const previewEntry = join(temp, 'preview-program', 'index.mjs');
    await write(join(dirname(stableEntry), 'public-release-ring.id'), 'stable\n');
    await write(join(dirname(alphaEntry), 'public-release-ring.id'), 'alpha\n');
    await write(stableEntry, `await import(${JSON.stringify(cliEntry)});\n`);
    await write(join(dirname(previewEntry), 'public-release-ring.id'), 'preview\n');
    await write(previewEntry, `await import(${JSON.stringify(cliEntry)});\n`);
    await write(alphaEntry, `
      import { execFileSync } from 'node:child_process';
      await import(${JSON.stringify(cliEntry)});
      const output = execFileSync(process.execPath, ${JSON.stringify([...loader, stableEntry, 'agent-install-effect'])}, {
        input: ${JSON.stringify(operation)}, encoding: 'utf8',
      });
      console.log(JSON.stringify({ child: JSON.parse(output) }));
    `);

    const records = execFileSync(process.execPath, [...loader, alphaEntry, 'agent-install-effect'], {
      env, input: operation, encoding: 'utf8', timeout: 30_000,
    }).trim().split('\n').map((line) => JSON.parse(line));
    expect(records).toContainEqual({ child: expect.objectContaining({ t: 'resolved', launch: expect.objectContaining({ resolvedPath: stableTool }) }) });
    expect(records).toContainEqual(expect.objectContaining({ t: 'resolved', launch: expect.objectContaining({ resolvedPath: alphaTool }) }));
    const preview = execFileSync(process.execPath, [...loader, previewEntry, 'agent-install-effect'], {
      env, input: operation, encoding: 'utf8', timeout: 30_000,
    });
    expect(JSON.parse(preview)).toMatchObject({ t: 'resolved', launch: { resolvedPath: stableTool } });
    expect(await readFile(stableTool, 'utf8')).toBe('#!/bin/sh\necho stable\n');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
