import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createAgent37NativeClient } from './nativeClient.js';

const resource = { instanceId: 'ab12cd34ef', managedId: 'managed-w25b', kind: 'vm' as const, size: '2-4' as const, region: 'us' as const };

describe('machine-agent37 W25-B cost contracts', () => {
  it.runIf(process.platform === 'linux')('writes single-chunk putFile() in 1 atomic /exec RTT instead of 3', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent37-w25b-'));
    try {
      const targetPath = join(dir, "private file's.bin");
      const payload = Uint8Array.from({ length: 4096 }, (_, index) => (index * 31) % 256);
      let execCalls = 0;

      const request: typeof fetch = async (input, init) => {
        execCalls++;
        const rawBody = await new Request(input, init).text();
        expect(Buffer.byteLength(rawBody)).toBeLessThanOrEqual(128 * 1024);
        const body = JSON.parse(rawBody) as { command: string };
        const result = await promisify(execFile)('sh', ['-c', body.command]);
        return Response.json({ exit_code: 0, stdout: result.stdout, stderr: result.stderr, truncated: false });
      };

      const client = createAgent37NativeClient(request, new AbortController().signal, 1000);
      const result = await client.putFile({
        resource,
        guestPath: targetPath,
        bytesBase64: encodeBase64(payload),
        mode: 0o600,
      });
      expect(result).toEqual({ kind: 'confirmed' });
      // Before: 3 sequential /exec calls (mktemp -> printf | base64 -d -> chmod && mv). After: 1.
      expect(execCalls).toBe(1);
      expect(new Uint8Array(await readFile(targetPath))).toEqual(payload);
      expect((await stat(targetPath)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
