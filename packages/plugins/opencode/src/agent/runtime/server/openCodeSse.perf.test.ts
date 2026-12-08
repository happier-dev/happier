import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { resolveOpenCodeManagedServerDialect } from './managedServerDialect.js';
import { subscribeSseJson } from './openCodeSse.js';

describe('W20-L perf contract: OpenCode binary-stat dialect caching & O(N) SSE framing', () => {
  it('caches opencode --version probe by executable path+stat and invalidates when binary changes on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w20l-opencode-bin-'));
    const binPath = join(dir, 'opencode');
    try {
      await writeFile(binPath, '#!/bin/sh\necho v2.0.15\n', 'utf8');
      const run = vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 } },
        stdout: new TextEncoder().encode('v2.0.15\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      }));
      const exec = {
        systemTools: {
          resolve: async () => ({
            executablePath: binPath,
            executable: { kind: 'systemTool' as const, id: 'opencode-cli' },
          }),
        },
        run,
      };

      const t0 = performance.now();
      for (let i = 0; i < 10; i += 1) {
        const result = await resolveOpenCodeManagedServerDialect({
          exec: exec as never,
          systemToolId: 'opencode-cli',
        });
        expect(result).toMatchObject({ dialect: 'v2', healthPath: '/api/info' });
      }
      const elapsedMs = performance.now() - t0;

      // eslint-disable-next-line no-console
      console.log(
        `[W20-L-BENCH] opencode managedServerDialect 10 resolves: ${elapsedMs.toFixed(2)}ms (subprocess runs=${run.mock.calls.length})`,
      );

      // Cost contract: only 1 subprocess probe for 10 opens against the same unchanged binary!
      expect(run).toHaveBeenCalledTimes(1);

      // Modifying the binary on disk (different size/mtime) MUST invalidate the cache and re-probe.
      await writeFile(binPath, '#!/bin/sh\necho "opencode v1.4.0 upgraded binary"\n', 'utf8');
      run.mockResolvedValueOnce({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 } },
        stdout: new TextEncoder().encode('1.4.0\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      });
      const updated = await resolveOpenCodeManagedServerDialect({
        exec: exec as never,
        systemToolId: 'opencode-cli',
      });
      expect(updated).toMatchObject({ dialect: 'v1', healthPath: '/global/health' });
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('scans multi-chunk SSE frames in O(N) without rescanning from index 0 on every chunk', async () => {
    const chunkCount = 1_500;
    const chunkText = 'a'.repeat(512);
    const fullPayload = `data: {"text":"${chunkText.repeat(chunkCount)}"}\n\n`;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(fullPayload);
    const sliceSize = 512;

    let totalCharsScanned = 0;
    const origIndexOf = String.prototype.indexOf;
    const indexOfSpy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, search: string, pos?: number) {
      if (search === '\n\n') {
        const start = pos ?? 0;
        totalCharsScanned += Math.max(0, this.length - start);
      }
      return origIndexOf.call(this, search, pos);
    });

    const received: unknown[] = [];
    const controller = new AbortController();
    const t0 = performance.now();
    const sub = await subscribeSseJson<{ text: string }>({
      url: 'http://127.0.0.1/event',
      signal: controller.signal,
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        start(ctrl) {
          for (let offset = 0; offset < bytes.byteLength; offset += sliceSize) {
            ctrl.enqueue(bytes.subarray(offset, Math.min(bytes.byteLength, offset + sliceSize)));
          }
          ctrl.close();
        },
      }), { status: 200 }) as never,
      onMessage: (msg) => { received.push(msg); },
    });
    await sub.done;
    const elapsedMs = performance.now() - t0;
    indexOfSpy.mockRestore();

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] opencode SSE 768KB frame across ${Math.ceil(bytes.byteLength / sliceSize)} chunks: ${elapsedMs.toFixed(2)}ms (charsScanned=${totalCharsScanned})`,
    );

    expect(received).toHaveLength(1);
    expect((received[0] as { text: string }).text.length).toBe(chunkCount * 512);
    // Cost contract: O(N) SSE framing scans at most ~2x payload bytes total (vs O(C^2) ~576MB before).
    expect(totalCharsScanned).toBeLessThan(bytes.byteLength * 2);
  });
});
