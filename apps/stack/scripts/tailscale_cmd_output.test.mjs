import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildStackFixtureEnv } from './testkit/core/env_scope.mjs';

function runNode(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += String(d)));
    proc.stderr.on('data', (d) => (stderr += String(d)));
    proc.on('error', reject);
    proc.on('exit', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal, stdout, stderr }));
  });
}

function stripAnsi(s) {
  return String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
}

test('tailscale enable output includes stack context + upstream', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir); // apps/stack
  const repoRoot = dirname(dirname(packageRoot)); // repo root

  const tmp = mkdtempSync(join(tmpdir(), 'happier-tailscale-test-'));
  try {
    const binDir = join(tmp, 'bin');
    mkdirSync(binDir, { recursive: true });
    const tailscaleBin = join(binDir, 'tailscale');
    const internalPort = 55555;
    const httpsUrl = 'https://happier-test.ts.net';

    // Fake tailscale CLI: enough behavior for `tailscale serve --bg <upstream>` + `tailscale serve status`.
    writeFileSync(
      tailscaleBin,
      [
        '#!/usr/bin/env node',
        'const args = process.argv.slice(2);',
        "if (args[0] === 'serve' && args[1] === 'status') {",
        `  process.stdout.write('${httpsUrl}\\n');`,
        `  process.stdout.write('|-- / proxy http://127.0.0.1:${internalPort}\\n');`,
        '  process.exit(0);',
        '}',
        "if (args[0] === 'serve' && args.includes('--bg')) {",
        '  process.exit(0);',
        '}',
        "if (args[0] === 'serve' && args[1] === 'reset') {",
        '  process.exit(0);',
        '}',
        'process.exit(0);',
        '',
      ].join('\n')
    );
    chmodSync(tailscaleBin, 0o755);

    const envPath = join(tmp, 'stack.env');
    writeFileSync(envPath, '');

    const res = await runNode([join(packageRoot, 'scripts', 'tailscale.mjs'), 'enable'], {
      cwd: repoRoot,
      env: buildStackFixtureEnv({
        homeDir: join(tmp, 'home'),
        storageDir: join(tmp, 'storage'),
        stackName: 'repo-test-1234',
        envPath,
        stripStackEnv: true,
        extraEnv: {
          HAPPIER_TAILSCALE_BIN: tailscaleBin,
          HAPPIER_STACK_SERVER_PORT: String(internalPort),
          HAPPIER_STACK_SANDBOX_ALLOW_GLOBAL: '1',
        },
      }),
    });

    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const out = stripAnsi(res.stdout);
    assert.match(out, /tailscale serve enabled/i);
    assert.match(out, new RegExp(`\\b${httpsUrl.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`));
    assert.match(out, /\bstack:\s+repo-test-1234\b/i);
    assert.match(out, new RegExp(`\\bupstream:\\s+http://127\\.0\\.0\\.1:${internalPort}\\b`, 'i'));
    assert.match(out, new RegExp(`\\benv:\\s+${envPath.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('tailscale url returns the relay-comparable ts.net URL when multiple serve entries exist', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const repoRoot = dirname(dirname(packageRoot));

  const tmp = mkdtempSync(join(tmpdir(), 'happier-tailscale-url-test-'));
  try {
    const binDir = join(tmp, 'bin');
    mkdirSync(binDir, { recursive: true });
    const tailscaleBin = join(binDir, 'tailscale');
    const relayPort = 35555;
    const otherUrl = 'https://other-service.ts.net';
    const relayUrl = 'https://relay-service.ts.net';

    writeFileSync(
      tailscaleBin,
      [
        '#!/usr/bin/env node',
        'const args = process.argv.slice(2);',
        "if (args[0] === 'serve' && args[1] === 'status') {",
        `  process.stdout.write('${otherUrl}\\n');`,
        '  process.stdout.write("|-- / proxy http://127.0.0.1:8080\\n");',
        `  process.stdout.write('${relayUrl}\\n');`,
        `  process.stdout.write('|-- / proxy http://127.0.0.1:${relayPort}\\n');`,
        `  process.stdout.write('|-- /relay proxy http://127.0.0.1:${relayPort}\\n');`,
        '  process.exit(0);',
        '}',
        'process.exit(0);',
        '',
      ].join('\n')
    );
    chmodSync(tailscaleBin, 0o755);

    const envPath = join(tmp, 'stack.env');
    writeFileSync(envPath, '');
    const env = buildStackFixtureEnv({
      homeDir: join(tmp, 'home'),
      storageDir: join(tmp, 'storage'),
      envPath,
      stripStackEnv: true,
      extraEnv: {
        HAPPIER_TAILSCALE_BIN: tailscaleBin,
        HAPPIER_STACK_SERVER_PORT: String(relayPort),
        HAPPIER_STACK_SANDBOX_ALLOW_GLOBAL: '1',
      },
    });
    const res = await runNode([join(packageRoot, 'scripts', 'tailscale.mjs'), 'url'], {
      cwd: repoRoot,
      env,
    });

    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.equal(stripAnsi(res.stdout).trim(), relayUrl);

    const overridden = await runNode([join(packageRoot, 'scripts', 'tailscale.mjs'), 'url', '--upstream=8080'], {
      cwd: repoRoot,
      env,
    });
    assert.equal(overridden.code, 0, overridden.stderr);
    assert.equal(stripAnsi(overridden.stdout).trim(), otherUrl);

    const mounted = await runNode([join(packageRoot, 'scripts', 'tailscale.mjs'), 'url', '--path=relay'], {
      cwd: repoRoot,
      env,
    });
    assert.equal(mounted.code, 0, mounted.stderr);
    assert.equal(stripAnsi(mounted.stdout).trim(), `${relayUrl}/relay`);

    const unmatched = await runNode([join(packageRoot, 'scripts', 'tailscale.mjs'), 'url'], {
      cwd: repoRoot,
      env: { ...env, HAPPIER_STACK_SERVER_PORT: '3555' },
    });

    assert.equal(unmatched.code, 1);
    assert.equal(unmatched.stdout, '');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
