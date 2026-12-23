import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive } from '@/testkit/process/spawn';
import { AcpBackend } from '../AcpBackend';
import { createAcpTestTransportHandler, writeAcpTestAgentScript } from '../testkit/subprocessHarness';

describe('AcpBackend.dispose', () => {
  it('stops the Agent process and the processes it started (posix)', async () => {
    if (process.platform === 'win32') return;
    await withTempDir('happier-acp-dispose-tree-', async (dir) => {
      const pids: number[] = [];
      const backend = new AcpBackend({
        agentName: 'test', cwd: dir, command: process.execPath,
        args: [writeAcpTestAgentScript({ dir, fileName: 'agent-with-child.mjs', source: `
          import { spawn } from 'node:child_process';
          import { writeFileSync } from 'node:fs';
          import { createInterface } from 'node:readline';
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
          writeFileSync(${JSON.stringify(join(dir, 'pids.json'))}, JSON.stringify([process.pid, child.pid]));
          createInterface({ input: process.stdin }).on('line', line => {
            const { id, method } = JSON.parse(line);
            if (id == null || !method) return;
            const result = method === 'initialize' ? { protocolVersion: 1, authMethods: [] }
              : method === 'session/new' ? { sessionId: 'owned' } : {};
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
          });
        ` })],
        transportHandler: createAcpTestTransportHandler({ idleTimeoutMs: 50 }),
      });
      try {
        await backend.startSession();
        pids.push(...JSON.parse(await readFile(join(dir, 'pids.json'), 'utf8')) as number[]);
        expect(pids.map(isPidAlive)).toEqual([true, true]);

        await backend.dispose();

        await expect.poll(() => pids.map(isPidAlive), { timeout: 3_000 }).toEqual([false, false]);
      } finally {
        await backend.dispose();
        for (const pid of pids) {
          try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
        }
      }
    });
  }, 15_000);
});
