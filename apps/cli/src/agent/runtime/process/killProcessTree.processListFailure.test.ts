import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { killProcessTree } from './killProcessTree';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive, spawnInlineNodeParentWithChild, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { logger } from '@/ui/logger';

describe('killProcessTree process-list failure', () => {
  const spawnedPids = new Set<number>();

  afterEach(() => {
    for (const pid of spawnedPids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    spawnedPids.clear();
  });

  it('terminates the known root but rejects and records unverified descendant cleanup when process enumeration fails', async () => {
    if (process.platform === 'win32') return; // The survivor falsifier uses POSIX subtree semantics.
    const { parent, childPid } = await spawnInlineNodeParentWithChild();
    spawnedPids.add(parent.pid!);
    spawnedPids.add(childPid);
    logger.flushSync();
    const before = existsSync(logger.getLogPath()) ? readFileSync(logger.getLogPath(), 'utf8') : '';

    const enumerate = async () => {
      throw Object.assign(new Error('process listing unavailable: private-native-value'), {
        code: 'ENOENT',
        path: '/private-native-value/fastlist.exe',
        spawnargs: ['private-native-value'],
        stderr: 'private-native-value',
      });
    };
    await expect(killProcessTree(parent, { graceMs: 250 }, enumerate)).rejects.toMatchObject({
      code: 'process_tree_termination_incomplete',
      discoveryFailed: true,
      discoveryErrorCode: 'ENOENT',
      probeFailed: false,
      signallingFailed: false,
    });
    await expect(waitForProcessExit(parent.pid!, { timeoutMs: 3_000 })).resolves.toBe(true);
    expect(isPidAlive(childPid)).toBe(true);
    logger.flushSync();
    const diagnostic = readFileSync(logger.getLogPath(), 'utf8').slice(before.length);
    expect(diagnostic).toContain('process_tree_termination_incomplete');
    expect(diagnostic).toMatch(/"discoveryFailed":\s*true/);
    expect(diagnostic).toMatch(/"discoveryErrorCode":\s*"ENOENT"/);
    expect(diagnostic).toMatch(/"probeFailed":\s*false/);
    expect(diagnostic).toMatch(/"signallingFailed":\s*false/);
    expect(diagnostic).not.toContain('private-native-value');
  });

  it.skipIf(process.platform !== 'linux').each(['PS_PERSONALITY', 'CMD_ENV'])(
    'reads ancestry under an inherited BSD %s setting',
    variable => {
      const modulePath = fileURLToPath(new URL('../../../../scripts/process_tree.cjs', import.meta.url));
      const script = 'require(process.argv[1]).listProcessAncestry().then(rows => { if (!rows.some(row => row.pid === process.pid)) process.exitCode = 1; });';
      expect(() => execFileSync(process.execPath, ['-e', script, modulePath], {
        env: { ...process.env, [variable]: 'bsd' },
      })).not.toThrow();
    },
  );

  it.skipIf(process.platform === 'win32')('waits for a slow ancestry read before releasing the root', async () => {
    await withTempDir('process-tree-slow-census-', async directory => {
      const readyPath = join(directory, 'ready');
      const stoppedPath = join(directory, 'stopped');
      const { parent, childPid } = await spawnInlineNodeParentWithChild(`
        const fs = require('node:fs');
        process.on('SIGTERM', () => {
          fs.writeFileSync(${JSON.stringify(stoppedPath)}, '');
          process.exit(0);
        });
        fs.writeFileSync(${JSON.stringify(readyPath)}, '');
        setInterval(() => {}, 1000);
      `);
      spawnedPids.add(parent.pid!);
      spawnedPids.add(childPid);
      await vi.waitFor(() => expect(existsSync(readyPath)).toBe(true));
      const enumerate = async () => {
        // The former discovery deadline was one second, even with a short signal grace.
        await new Promise(resolve => setTimeout(resolve, 1_100));
        return [{ pid: childPid, ppid: parent.pid! }];
      };
      await expect(killProcessTree(parent, { graceMs: 250 }, enumerate)).resolves.toEqual({ rootObservedAlive: true });
      expect(existsSync(stoppedPath)).toBe(true);
    });
  });

  it.each([
    { code: 'ERR_MODULE_NOT_FOUND', expectedCode: 'ERR_MODULE_NOT_FOUND' },
    { code: 1, expectedCode: 1 },
    { code: 'private-native-value', expectedCode: undefined },
  ])('retains only a recognized discovery error code ($code)', async ({ code, expectedCode }) => {
    const enumerate = async () => { throw Object.assign(new Error('private-native-value'), { code }); };
    const root = spawnInlineNodeTestProcess('setInterval(() => {}, 1000)');
    spawnedPids.add(root.pid!);
    logger.flushSync();
    const before = existsSync(logger.getLogPath()) ? readFileSync(logger.getLogPath(), 'utf8') : '';

    await expect(killProcessTree(root, { graceMs: 25 }, enumerate)).rejects.toMatchObject({
      code: 'process_tree_termination_incomplete',
      discoveryFailed: true,
      discoveryErrorCode: expectedCode,
    });
    await expect(waitForProcessExit(root.pid!, { timeoutMs: 3_000 })).resolves.toBe(true);
    logger.flushSync();
    const diagnostic = readFileSync(logger.getLogPath(), 'utf8').slice(before.length);
    if (expectedCode !== undefined) {
      expect(diagnostic).toMatch(new RegExp(`"discoveryErrorCode":\\s*${JSON.stringify(expectedCode)}`));
    } else {
      expect(diagnostic).not.toContain('discoveryErrorCode');
    }
    expect(diagnostic).not.toContain('private-native-value');
  });
});
