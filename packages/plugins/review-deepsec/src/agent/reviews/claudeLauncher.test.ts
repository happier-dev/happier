import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { buildDeepSecClaudeLauncherSource, DEEPSEC_CLAUDE_ROUTE_ENV_KEYS, findDeepSecBundledClaude } from './claudeLauncher.js';

const roots: string[] = [];
async function temp(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'deepsec-launcher-'));
  roots.push(root);
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('DeepSec nested Claude launcher', () => {
  it('layers the admitted route over every settings value the caller passed, as the last --settings', async () => {
    const root = await temp();
    // The Claude binary is the OS boundary: a script that reports the argv and settings it was started with.
    const claude = join(root, 'claude.mjs');
    await writeFile(claude, `import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const at = args.lastIndexOf('--settings');
console.log(JSON.stringify({ args, count: args.filter(arg => arg === '--settings').length, settings: JSON.parse(readFileSync(args[at + 1], 'utf8')) }));
`);
    const launcher = join(root, 'launcher.mjs');
    await writeFile(launcher, buildDeepSecClaudeLauncherSource({ executable: process.execPath }));
    const callerSettings = JSON.stringify({ sandbox: { enabled: true }, env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18702', KEEP: 'yes' } });
    const output = await new Promise<string>((resolve, reject) => {
      // The environment is what DeepSec passed: the admitted route, plus a competing saved-looking key it did not set.
      const child = spawn(process.execPath, [launcher, claude, '--model=probe', '--setting-sources', 'user,project,local', '--setting-sources=local', '--settings', callerSettings], { stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18701', ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key' } });
      let text = '';
      child.stdout.on('data', chunk => { text += String(chunk); });
      child.on('error', reject);
      child.on('exit', code => code === 0 ? resolve(text) : reject(new Error(`launcher exited ${code}`)));
    });
    const seen = JSON.parse(output) as { args: string[]; count: number; settings: { sandbox: unknown; env: Record<string, string> } };
    expect(seen.count).toBe(1);
    // A reviewed repository's project and local settings carry hooks that would run with the route in their environment.
    expect(seen.args.filter(arg => arg.startsWith('--setting-sources'))).toEqual(['--setting-sources']);
    expect(seen.args[seen.args.indexOf('--setting-sources') + 1]).toBe('user');
    expect(seen.args).not.toContain('user,project,local');
    expect(seen.args).toContain('--model=probe');
    expect(seen.settings.sandbox).toEqual({ enabled: true });
    expect(seen.settings.env).toMatchObject({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18701', ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key',
      ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '', KEEP: 'yes' });
    expect(seen.args.join(' ')).not.toContain('admitted-dummy-key');
  });

  it.each([
    ["starts a selected route with its own key only", { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18701', ANTHROPIC_API_KEY: 'admitted-dummy-key' }, '', ''],
    ["keeps the user's key command and cloud without a selected route", {}, undefined, undefined],
  ])('%s', async (_name, route, helper, cloud) => {
    const root = await temp();
    const claude = join(root, 'claude.mjs');
    await writeFile(claude, `import { readFileSync } from 'node:fs';
console.log(readFileSync(process.argv.at(-1), 'utf8'));
`);
    const launcher = join(root, 'launcher.mjs');
    await writeFile(launcher, buildDeepSecClaudeLauncherSource({ executable: process.execPath }));
    await writeFile(join(root, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_SAVED_CLOUD: '1', CLAUDE_CODE_USE_COWORK_PLUGINS: '1' } }));
    const { stdout } = await promisify(execFile)(process.execPath, [launcher, claude, '--settings', JSON.stringify({ env: { CLAUDE_CODE_USE_CCR_V2: '1' } })], { env: { ...process.env,
      // Names that a later Claude may bring, exported and saved.
      CLAUDE_CONFIG_DIR: root, CLAUDE_CODE_USE_EXPORTED_CLOUD: '1', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
      ...Object.fromEntries(DEEPSEC_CLAUDE_ROUTE_ENV_KEYS.map(key => [key, ''])), ...route } });
    const settings = JSON.parse(stdout);
    expect(settings.apiKeyHelper).toBe(helper);
    expect(['BEDROCK', 'VERTEX', 'FOUNDRY', 'MANTLE', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'GATEWAY', 'GATEWAY_AUTH', 'EXPORTED_CLOUD', 'SAVED_CLOUD']
      .map(name => settings.env[`CLAUDE_CODE_USE_${name}`])).toEqual(Array(10).fill(cloud));
    expect(settings.env.CLAUDE_CODE_USE_CCR_V2).toBe('1');
    expect(settings.env).not.toHaveProperty('CLAUDE_CODE_USE_POWERSHELL_TOOL');
    expect(settings.env).not.toHaveProperty('CLAUDE_CODE_USE_COWORK_PLUGINS');
  });

  it.each([
    ['the Happier-managed layout', 'managed'],
    ['a hoisted install resolved through the executable symlink', 'hoisted'],
  ] as const)('finds the Claude binary DeepSec bundles in %s', async (_name, layout) => {
    const root = await temp();
    const binary = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const scope = layout === 'managed'
      ? join(root, 'deepsec/current/workspace/node_modules/.pnpm/@anthropic-ai+claude-agent-sdk-linux-x64@1/node_modules/@anthropic-ai/claude-agent-sdk-' + `${process.platform}-${process.arch}`)
      : join(root, 'lib/node_modules/deepsec/node_modules/@anthropic-ai/claude-agent-sdk-' + `${process.platform}-${process.arch}`);
    await mkdir(scope, { recursive: true });
    await writeFile(join(scope, binary), '');
    let executable: string;
    if (layout === 'managed') {
      await mkdir(join(root, 'deepsec/current/bin'), { recursive: true });
      executable = join(root, 'deepsec/current/bin/deepsec');
      await writeFile(executable, '#!/bin/sh\n');
    } else {
      await mkdir(join(root, 'lib/node_modules/deepsec/dist'), { recursive: true });
      await mkdir(join(root, 'bin'), { recursive: true });
      await writeFile(join(root, 'lib/node_modules/deepsec/dist/cli.mjs'), '');
      executable = join(root, 'bin/deepsec');
      await symlink(join(root, 'lib/node_modules/deepsec/dist/cli.mjs'), executable);
    }
    expect(await findDeepSecBundledClaude(executable)).toBe(join(scope, binary));
  });

  it('reports no binary when the install bundles none', async () => {
    const root = await temp();
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(join(root, 'bin/deepsec'), '');
    expect(await findDeepSecBundledClaude(join(root, 'bin/deepsec'))).toBeNull();
  });
});
