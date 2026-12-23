import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { createDaytonaNativeClient } from './nativeClient.js';

function delay(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
function summarize(times: number[]) {
  const s = [...times].sort((a, b) => a - b);
  return { median: Number(s[Math.floor(s.length / 2)]!.toFixed(2)), min: Number(s[0]!.toFixed(2)), max: Number(s[s.length - 1]!.toFixed(2)) };
}

describe('W84-P3 Daytona cloud sandbox putFile cost contract', () => {
  it('putFile <= 48 KiB stages privately in 3 toolbox requests with exact bytes & mode, and uploads in place > 48 KiB', async () => {
    const home = mkdtempSync(join(tmpdir(), 'w84-daytona-'));
    try {
      const makeVendor = (latencyMs: number) => {
        const calls: string[] = [];
        const request: typeof fetch = async (input, init) => {
          const url = new URL(String(input));
          calls.push(url.pathname);
          if (latencyMs > 0) await delay(latencyMs);
          if (url.pathname.endsWith('/files/upload-v2')) {
            writeFileSync(url.searchParams.get('path')!, new Uint8Array(await new Response(init?.body).arrayBuffer()));
            return Response.json({ path: url.searchParams.get('path') });
          }
          if (url.pathname.endsWith('/process/execute')) {
            const body = JSON.parse(String(init?.body));
            const out = spawnSync('sh', ['-c', body.command], { env: { ...process.env, HOME: home } });
            return Response.json({ exitCode: out.status, result: out.stdout.toString() + out.stderr.toString() });
          }
          return Response.json({ id: 'sbx-1', name: 'happier-mm-1', state: 'started', organizationId: 'org-1', toolboxProxyUrl: 'https://proxy.app.daytona.io/toolbox', labels: {} });
        };
        return { calls, client: createDaytonaNativeClient(request, undefined, Date.now()) };
      };

      const resource = {
        sandboxId: 'sbx-1',
        name: 'happier-mm-1',
        managedId: 'mm-1',
        organizationId: 'org-1',
        toolboxProxyUrl: 'https://proxy.app.daytona.io/toolbox',
      };
      const payload = new Uint8Array([0, 1, 2, 255, 128, 10, 65, 66]);
      const guestPath = join(home, "private 'file.bin");

      const v1 = makeVendor(0);
      const res = await v1.client.putFile({ resource, guestPath, bytesBase64: Buffer.from(payload).toString('base64'), mode: 0o600 });
      expect(res).toEqual({ kind: 'confirmed' });
      // The bytes travel in the upload, never in a command: private folder, upload, write.
      expect(v1.calls.map(path => path.split('/').at(-1))).toEqual(['execute', 'upload-v2', 'execute']);
      expect(new Uint8Array(readFileSync(guestPath))).toEqual(payload);
      expect(statSync(guestPath).mode & 0o777).toBe(0o600);

      // Large payload > 48 KiB uses /files/upload-v2 + chmod (2 calls)
      const bigPath = join(home, 'big.bin');
      const bigPayload = Buffer.alloc(48 * 1024 + 1, 0x42);
      const v2 = makeVendor(0);
      const bigRes = await v2.client.putFile({ resource, guestPath: bigPath, bytesBase64: bigPayload.toString('base64'), mode: 0o640 });
      expect(bigRes).toEqual({ kind: 'confirmed' });
      expect(v2.calls).toHaveLength(2);
      expect(readFileSync(bigPath).byteLength).toBe(bigPayload.byteLength);

      // Paired N=5 benchmark at 20ms simulated remote RTT
      const times: number[] = [];
      for (let t = 0; t < 5; t++) {
        const vb = makeVendor(20);
        const t0 = performance.now();
        await vb.client.putFile({ resource, guestPath: join(home, `bench-${t}.bin`), bytesBase64: Buffer.from(payload).toString('base64'), mode: 0o600 });
        times.push(performance.now() - t0);
      }
      console.log('W84_PLUGIN_DAYTONA_PUTFILE_JSON=' + JSON.stringify(summarize(times)));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
