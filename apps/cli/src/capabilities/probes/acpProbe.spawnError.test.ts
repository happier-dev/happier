import { describe, expect, it, vi } from 'vitest';

import { DefaultTransport } from '@/agent/transport';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createProbeTempDir, writeExecutableScript } from './agentModelsProbe.testkit';

class FakeChildProcess extends EventEmitter {
  killed = false;
  stdin: null = null;
  stdout: null = null;
  stderr: null = null;

  kill(_signal?: string) {
    this.killed = true;
    this.emit('exit', 0, null);
    return true;
  }
}

vi.unmock('node:child_process');

describe('probeAcpAgentCapabilities spawn error handling', () => {
  it.each([false, true])('preserves explicit ACP access through a package runner (image marker: %s)', async marked => {
    const fixture = await createProbeTempDir('acp-install-on-launch');
    try {
      const windows = process.platform === 'win32';
      const launcher = join(fixture.dir, windows ? 'uvx.cmd' : 'uvx');
      const marker = join(fixture.dir, 'installation-started');
      const agent = join(fixture.dir, 'agent.cjs');
      await writeExecutableScript(agent, `
        const { appendFileSync } = require('node:fs');
        appendFileSync(process.env.PROBE_MARKER, 'launched');
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const request = JSON.parse(line);
          if (request.method === 'initialize') {
            console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
              protocolVersion: request.params.protocolVersion, authMethods: [], agentCapabilities: { loadSession: true },
            } }));
          }
        });
      `);
      await writeExecutableScript(launcher, windows
        ? `@echo off\r\n${marked ? 'rem ascii-harness-shim\r\n' : ''}"${process.execPath}" "${agent}"\r\n`
        : `#!/bin/sh\n${marked ? '# ascii-harness-shim\n' : ''}exec "${process.execPath}" "${agent}"\n`);

      const { probeAcpAgentCapabilities } = await import('./acpProbe');
      const result = await probeAcpAgentCapabilities({
        command: launcher, args: ['agent', '--acp'], cwd: fixture.dir,
        env: { ...process.env, PROBE_MARKER: marker }, transport: new DefaultTransport('configured'),
      });

      if (marked) {
        expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/install/i) } });
        await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(result).toMatchObject({ ok: true, agentCapabilities: { loadSession: true } });
        expect(await readFile(marker, 'utf8')).toBe('launched');
      }
    } finally { await fixture.cleanup(); }
  });

  it('does not leak uncaughtException when ACP command is missing', async () => {
    const uncaught: unknown[] = [];
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onUncaught = (error: unknown) => {
      uncaught.push(error);
    };

    process.on('uncaughtException', onUncaught);
    try {
      const { probeAcpAgentCapabilities } = await import('./acpProbe');
      const result = await probeAcpAgentCapabilities({
        command: 'happier-missing-acp-binary-for-probe-test',
        args: [],
        cwd: process.cwd(),
        env: {},
        transport: new DefaultTransport('codex'),
        timeoutMs: 250,
      });

      expect(result.ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      consoleErrorSpy.mockRestore();
    }
  });

  it('does not leak unhandledRejection when a spawn error fires after an early failure', async () => {
    vi.resetModules();

    let fakeChild: FakeChildProcess | null = null;
    vi.doMock('node:child_process', async (importOriginal) => {
      const original = await importOriginal<typeof import('node:child_process')>();
      return {
        ...original,
        spawn: vi.fn(() => {
          fakeChild = new FakeChildProcess();
          return fakeChild as unknown as import('node:child_process').ChildProcess;
        }),
      };
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => {
      unhandled.push(error);
    };

    process.on('unhandledRejection', onUnhandled);
    try {
      const { probeAcpAgentCapabilities } = await import('./acpProbe');
      const result = await probeAcpAgentCapabilities({
        command: 'fake-acp-probe',
        args: [],
        cwd: process.cwd(),
        env: {},
        transport: new DefaultTransport('codex'),
        timeoutMs: 50,
      });

      expect(result.ok).toBe(false);

      // Simulate an async spawn error arriving after we already returned.
      setTimeout(() => {
        fakeChild?.emit('error', new Error('spawn failed'));
      }, 0);

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

});
