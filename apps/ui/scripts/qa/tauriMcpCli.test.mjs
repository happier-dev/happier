import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';

import {
  buildTauriMcpCliCommand,
  isTauriMcpCliErrorText,
  runTauriMcpCli,
  throwIfTauriMcpCliError,
} from './tauriMcpCli.mjs';

test('isTauriMcpCliErrorText detects Error-prefixed output', () => {
  assert.equal(isTauriMcpCliErrorText('Error: something went wrong'), true);
  assert.equal(isTauriMcpCliErrorText('  Error: something went wrong'), true);
  assert.equal(isTauriMcpCliErrorText('error: something went wrong'), true);
  assert.equal(isTauriMcpCliErrorText('OK'), false);
  assert.equal(isTauriMcpCliErrorText(''), false);
});

test('throwIfTauriMcpCliError throws when stdout contains an error prefix', () => {
  assert.throws(
    () => throwIfTauriMcpCliError({ stdout: 'Error: Timeout waiting for selector', stderr: '' }),
    /Timeout waiting for selector/,
  );
});

test('throwIfTauriMcpCliError throws when stdout contains an MCP JSON error envelope', () => {
  assert.throws(
    () => throwIfTauriMcpCliError({
      stdout: JSON.stringify({
        text: 'Error: Failed to get backend state: Unknown error',
        markdown: null,
        structuredContent: null,
        content: [{ type: 'text', text: 'Error: Failed to get backend state: Unknown error' }],
        files: [],
      }),
      stderr: '',
    }),
    /Failed to get backend state: Unknown error/u,
  );
});

test('throwIfTauriMcpCliError is a no-op for successful output', () => {
  assert.doesNotThrow(() => throwIfTauriMcpCliError({ stdout: 'Ready', stderr: '' }));
});

test('buildTauriMcpCliCommand invokes tauri-mcp through the workspace pnpm script', () => {
  assert.deepEqual(
    buildTauriMcpCliCommand(['driver-session', 'status', '--port', '9223']),
    {
      command: 'pnpm',
      args: ['--silent', 'run', 'tauri:mcp:cli', 'driver-session', 'status', '--port', '9223'],
    },
  );
});

test('runTauriMcpCli kills the spawned process tree when the command times out', async () => {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.kill = () => {
    child.emit('close', null, 'SIGKILL');
    return true;
  };

  let killCalls = 0;
  const spawnImpl = () => child;
  const killProcessTree = () => {
    killCalls += 1;
    child.emit('close', null, 'SIGKILL');
  };

  const resultPromise = runTauriMcpCli(['driver-session', 'status', '--port', '9223'], {
    timeoutMs: 1,
    spawnImpl,
    killProcessTree,
  });

  await assert.rejects(resultPromise, (error) => error.code === 'ETIMEDOUT');
  assert.equal(killCalls, 1);
});

test('webview scripts reach the CLI transport only over stdin, including on failure', async () => {
  const secret = 'FAKE-QA-RESTORE-SECRET-1204';
  const script = `document.querySelector('input').value = ${JSON.stringify(secret)}`;
  let receivedInput = '';
  let spawnedArgs;
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end(input) { receivedInput = input; } };
  const result = runTauriMcpCli(['webview-execute-js', '--script', script, '--app-identifier', 'qa-app', '--json'], {
    spawnImpl(_command, args, options) {
      spawnedArgs = args;
      assert.equal(options.stdio[0], 'pipe');
      queueMicrotask(() => child.emit('close', 1, null));
      return child;
    },
  });
  await assert.rejects(result, error => {
    assert.equal(String(error).includes(secret), false);
    assert.equal(error.code, 1);
    return true;
  });
  assert.equal(spawnedArgs.join(' ').includes(secret), false);
  assert.equal(JSON.parse(receivedInput).script, script);
});

test('CLI exit and timeout errors omit command arguments', async () => {
  for (const timeout of [false, true]) {
    const secret = 'FAKE-QA-ARGUMENT-1204';
    const child = new EventEmitter();
    const result = runTauriMcpCli(['webview-keyboard', '--text', secret], {
      timeoutMs: timeout ? 1 : 90_000,
      spawnImpl() {
        if (!timeout) queueMicrotask(() => child.emit('close', 1, null));
        return child;
      },
      killProcessTree() { child.emit('close', null, 'SIGKILL'); },
    });
    await assert.rejects(result, error => {
      assert.equal(String(error).includes(secret), false);
      assert.equal(error.code, timeout ? 'ETIMEDOUT' : 1);
      return true;
    });
  }
});

test('stdin runner calls the existing MCP transport in process and keeps thrown input private', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tauri-stdin-test-'));
  try {
    const modules = join(root, 'node_modules');
    await mkdir(join(modules, '.bin'), { recursive: true });
    await mkdir(join(modules, '@hypothesi/tauri-mcp-cli'), { recursive: true });
    await mkdir(join(modules, 'mcporter'), { recursive: true });
    await writeFile(join(modules, '@hypothesi/tauri-mcp-cli/package.json'), JSON.stringify({ main: 'index.js' }));
    await writeFile(join(modules, '@hypothesi/tauri-mcp-cli/index.js'), '');
    await writeFile(join(modules, 'mcporter/package.json'), JSON.stringify({ type: 'module', exports: { '.': { import: './cli.js' }, './cli': { import: './cli.js' } } }));
    // The third-party MCP transport is the system boundary; no host is contacted.
    await writeFile(join(modules, 'mcporter/cli.js'), `
      import assert from 'node:assert/strict';
      export async function runCli(args) {
        const payload = JSON.parse(args[args.indexOf('--args') + 1]);
        assert.equal(process.argv.join(' ').includes(payload.script), false);
        assert.equal(payload.appIdentifier, 'qa-app');
        assert.equal(payload.windowId, 'main');
        assert.equal(args.includes('tauri-mcp-server.webview_execute_js'), true);
        if (payload.script.includes('FAIL')) throw new Error(payload.script);
        if (payload.script === 'STRING') { console.log('/settings/desktop'); return; }
        console.log(JSON.stringify({ ok: true, length: payload.script.length }));
      }
    `);
    for (const script of ['FAKE-RESTORE-1204', 'STRING', 'FAIL-FAKE-RESTORE-1204']) {
      const result = runTauriMcpCli(['webview-execute-js', '--script', script, '--app-identifier', 'qa-app', '--window-id', 'main', '--json'], {
        spawnImpl(_command, args, options) {
          return spawn(process.execPath, [args.at(-1)], {
            ...options,
            env: { ...process.env, PATH: join(modules, '.bin') + delimiter + process.env.PATH },
          });
        },
      });
      if (script.startsWith('FAIL')) {
        await assert.rejects(result, error => {
          assert.equal(JSON.stringify({ message: error.message, stdout: error.stdout, stderr: error.stderr }).includes(script), false);
          return true;
        });
      } else if (script === 'STRING') {
        assert.deepEqual(JSON.parse((await result).stdout), { text: '/settings/desktop' });
      } else {
        assert.deepEqual(JSON.parse(JSON.parse((await result).stdout).text), { ok: true, length: script.length });
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
