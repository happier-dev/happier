import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { resolveGeminiAcpFlag } from './resolution.js';

describe('W20-L perf contract: Gemini --help ACP flag binary-stat cache', () => {
  it('caches gemini --help probe by resolved executable stat and invalidates when binary changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w20l-gemini-bin-'));
    const binPath = join(dir, 'gemini');
    try {
      await writeFile(binPath, '#!/bin/sh\necho "Usage: gemini --acp"\n', 'utf8');
      const run = vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('Usage: gemini --acp\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      }));
      const exec = {
        systemTools: {
          resolve: vi.fn(async () => ({
            executablePath: binPath,
            executable: { kind: 'systemTool' as const, id: 'gemini-cli' },
          })),
        },
        run,
      };

      const t0 = performance.now();
      for (let i = 0; i < 10; i += 1) {
        await expect(resolveGeminiAcpFlag(exec as never, { env: { GEMINI_CLI_HOME: '/tmp/g' } })).resolves.toBe('--acp');
      }
      const elapsedMs = performance.now() - t0;

      // eslint-disable-next-line no-console
      console.log(
        `[W20-L-BENCH] gemini resolveGeminiAcpFlag 10 opens: ${elapsedMs.toFixed(2)}ms (subprocess runs=${run.mock.calls.length})`,
      );

      // Cost contract: only 1 subprocess launch for 10 session opens against the same binary.
      expect(run).toHaveBeenCalledTimes(1);

      // Binary update invalidates cache and re-probes.
      await writeFile(binPath, '#!/bin/sh\necho "Usage: gemini --experimental-acp updated"\n', 'utf8');
      run.mockResolvedValueOnce({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('Usage: gemini --experimental-acp\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      });
      await expect(resolveGeminiAcpFlag(exec as never, { env: { GEMINI_CLI_HOME: '/tmp/g' } })).resolves.toBe('--experimental-acp');
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
