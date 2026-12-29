import { execFile, spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { expect, it } from 'vitest';
import { MACOS_ORGANIZATION_POLICY_DOMAIN, MACOS_ORGANIZATION_POLICY_KEY } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { withTempDir } from '../testkit/fs/tempDir';

it.skipIf(process.platform === 'win32').each([false, true])('leaves a closed policy stdout pipe quietly (json: %s)', async (json) => {
  const repo = resolve(import.meta.dirname, '../../../..');
  await withTempDir('happier-policy-pipe-', async (home) => {
    const result = await new Promise<{ code: number | string; stderr: string }>((done) => {
      execFile('bash', ['-c', 'set -o pipefail; "$@" | true', 'bash', process.execPath,
        '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
        resolve(repo, 'apps/cli/src/index.ts'), 'policy', 'show', ...(json ? ['--json'] : []),
      ], { cwd: repo, env: { ...process.env, HAPPIER_HOME_DIR: home, NODE_DISABLE_COMPILE_CACHE: '1' } },
      (error, _stdout, stderr) => done({ code: error?.code ?? 0, stderr }));
    });
    expect(result).toEqual({ code: 0, stderr: '' });
  });
}, 30_000);

it('inspects installed and draft policy offline and writes an overwrite-protected macOS profile', async () => {
  const repo = resolve(import.meta.dirname, '../../../..');
  await withTempDir('happier-policy-cli-', async (directory) => {
    const home = join(directory, 'home');
    await mkdir(home);
    const run = (...args: string[]) => new Promise<Readonly<{ code: number | string; stdout: string; stderr: string }>>((done) => {
      execFile(process.execPath, [
        '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
        resolve(repo, 'apps/cli/src/index.ts'), ...args,
      ], { cwd: repo, env: {
        ...process.env, HAPPIER_HOME_DIR: home,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:1', HAPPIER_CLI_RUNTIME_DISABLE: '1',
        // Node's own compile cache would be the only thing in the Home folder; the policy commands must leave it empty.
        NODE_DISABLE_COMPILE_CACHE: '1',
        HAPPIER_CLI_UPDATE_CHECK: '0', TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json'),
      } }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
    });

    expect(await run('--version')).toMatchObject({ code: 0 });
    const installed = await run('policy', 'show', '--json');
    expect(installed).toMatchObject({ code: 0 });
    expect(JSON.parse(installed.stdout)).toMatchObject({ ok: true, kind: 'policy_show', data: { status: 'absent' } });

    const draft = join(directory, 'draft.json');
    for (const [schemaVersion, extra] of [
      [1, {}], [2, { sessionDefaults: { locked: true, values: {} } }],
      [3, { limits: { permissionCeiling: 'default' } }],
    ] as const) {
      await writeFile(draft, JSON.stringify({ schemaVersion, organization: 'Research & Operations', ...extra }));
      const checked = await run('policy', 'check', '--file', draft, '--json');
      expect(checked).toMatchObject({ code: 0 });
      expect(JSON.parse(checked.stdout)).toMatchObject({ ok: true, data: { status: 'loaded', source: { kind: 'draft' }, policy: { schemaVersion } } });
    }

    const stdoutTemplate = await run('policy', 'templates', '--format', 'mobileconfig', '--file', draft);
    expect(stdoutTemplate).toMatchObject({ code: 0 });
    expect(stdoutTemplate.stdout).toContain('Research &amp; Operations');
    expect(stdoutTemplate.stdout).toContain('OrganizationPolicy');
    if (process.platform === 'darwin') {
      const converted = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
        input: stdoutTemplate.stdout, encoding: 'utf8',
      });
      expect(converted.status).toBe(0);
      const profile = JSON.parse(converted.stdout);
      expect(profile.PayloadScope).toBe('System');
      const preferences = profile.PayloadContent[0].PayloadContent[MACOS_ORGANIZATION_POLICY_DOMAIN].Forced[0].mcx_preference_settings;
      const roundTripDraft = join(directory, 'round-trip-policy.json');
      await writeFile(roundTripDraft, preferences[MACOS_ORGANIZATION_POLICY_KEY]);
      const checked = await run('policy', 'check', '--file', roundTripDraft, '--json');
      expect(checked.code).toBe(0);
      expect(JSON.parse(checked.stdout)).toMatchObject({ ok: true, data: { status: 'loaded',
        policy: { schemaVersion: 3, organization: 'Research & Operations', limits: { permissionCeiling: 'default' } },
      } });
    }
    const output = join(directory, 'output');
    await mkdir(output);
    expect(await run('policy', 'templates', '--format', 'mobileconfig', '--file', draft, '--output-dir', output)).toMatchObject({ code: 0 });
    const [name] = await readdir(output);
    expect(name).toMatch(/\.mobileconfig$/u);
    expect(await readFile(join(output, name), 'utf8')).toBe(stdoutTemplate.stdout);
    const windows = await run('policy', 'templates', '--format', 'admx', '--json');
    expect(windows.code).toBe(1);
    expect(JSON.parse(windows.stdout)).toMatchObject({ ok: false, error: { code: 'windows_policy_format_unverified' } });
    expect(await run('policy', 'templates', '--format', 'mobileconfig', '--output-dir', output)).toMatchObject({ code: 1 });
    expect(await readFile(join(output, name), 'utf8')).toBe(stdoutTemplate.stdout);

    await writeFile(draft, '{"schemaVersion":3,"organization":"Example","limits":{"permissionCeiling":"private-invalid-value"}}');
    const invalid = await run('policy', 'check', '--file', draft, '--json');
    expect(invalid).toMatchObject({ code: 1 });
    expect(JSON.parse(invalid.stdout)).toMatchObject({ ok: false, error: { path: 'limits.permissionCeiling', issueCode: 'invalid_value' } });
    expect(`${invalid.stdout}${invalid.stderr}`).not.toContain('private-invalid-value');
    expect(await readdir(home)).toEqual([]);
  });
}, 120_000);
