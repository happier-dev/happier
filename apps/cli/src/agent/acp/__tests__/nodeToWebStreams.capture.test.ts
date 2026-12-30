import { describe, expect, it } from 'vitest';

import { statSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { nodeToWebStreams } from '../nodeToWebStreams';
import { resolveAcpRawIoCapture } from '../connection/resolveAcpRawIoCapture';
import {
  createAcpSubprocessEnvScope,
  waitForFileToContain,
} from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('nodeToWebStreams (ACP IO capture)', () => {
  it.each(['1', 'true'])('captures stdin/stdout bytes with HAPPIER_ACP_CAPTURE_IO=%s', async flag => {
    await withTempDir('happier-acp-io-', async (dir) => {
      const traceFile = join(dir, 'tooltrace.jsonl');
      const envScope = createAcpSubprocessEnvScope();
      envScope.patch({
        HAPPIER_ACP_CAPTURE_IO: flag,
        HAPPIER_STACK_TOOL_TRACE_FILE: traceFile,
      });

      try {
        const stdin = new PassThrough();
        const stdout = new PassThrough();

        const { writable, readable } = nodeToWebStreams(stdin, stdout, resolveAcpRawIoCapture().bytesDirectory);

        const encoder = new TextEncoder();
        const stdinPayload = '{"jsonrpc":"2.0","method":"ping"}\n';
        const stdoutPayload = '{"jsonrpc":"2.0","id":1,"result":{}}\n';

        const writer = writable.getWriter();
        await writer.write(encoder.encode(stdinPayload));
        await writer.close();

        stdout.write(Buffer.from(stdoutPayload, 'utf8'));
        stdout.end();

        // Drain the stream so all stdout chunks are processed before assertions.
        const reader = readable.getReader();
        // eslint-disable-next-line no-constant-condition
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }

        const capturedInPath = join(dir, 'acp.stdin.raw')
        const capturedOutPath = join(dir, 'acp.stdout.raw')
        await waitForFileToContain(capturedInPath, stdinPayload, { timeoutMs: 2_000, intervalMs: 10 })
        await waitForFileToContain(capturedOutPath, stdoutPayload, { timeoutMs: 2_000, intervalMs: 10 })
        if (process.platform !== 'win32') {
          expect(statSync(capturedInPath).mode & 0o777).toBe(0o600);
          expect(statSync(capturedOutPath).mode & 0o777).toBe(0o600);
        }
      } finally {
        envScope.restore();
      }
    });
  });
});
