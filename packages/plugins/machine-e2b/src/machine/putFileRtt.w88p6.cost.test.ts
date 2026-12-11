import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createE2bNativeClient } from './nativeClient.js';

function connectFrame(value: unknown, flag = 0): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(5 + json.length);
  bytes[0] = flag;
  new DataView(bytes.buffer).setUint32(1, json.length, false);
  bytes.set(json, 5);
  return bytes;
}

function connectEnd(exitCode = 0): Uint8Array {
  return new Uint8Array(Buffer.concat([
    connectFrame({ event: { start: { pid: 42 } } }),
    connectFrame({ event: { end: { exited: true, exitCode } } }),
    connectFrame({}, 2),
  ]));
}

type CapturedProcessStart = Readonly<{ cmd: string; args: string[]; envs?: Record<string, string> }>;
function decodeStartBody(bytes: Uint8Array): CapturedProcessStart {
  const length = new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0);
  const parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(5, 5 + length))) as { process: CapturedProcessStart };
  return parsed.process;
}

describe('machine-e2b putFile RTT cost contract (W88-P6 W1)', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('delivers small/empty files in 1 warm guest HTTP RTT (2 -> 1) without leaking file bytes into argv, and retains upload+chmod for >48KiB', async () => {
    const resource = {
      managedId: 'e2b-w88p6-putfile',
      sandboxId: 'sbx-w88p6',
      timeoutSeconds: 300,
    };
    const native = {
      sandboxID: resource.sandboxId,
      state: 'running' as const,
      endAt: '2026-12-10T00:00:00Z',
      envdAccessToken: 'tok-w88p6',
      metadata: { 'happier-managed-id': resource.managedId },
    };
    const seen: Array<{ path: string; proc?: CapturedProcessStart }> = [];
    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === `/sandboxes/${resource.sandboxId}`) {
        seen.push({ path: url.pathname });
        return Response.json(native);
      }
      if (url.pathname === '/files') {
        seen.push({ path: url.pathname });
        return new Response('[]');
      }
      if (url.pathname === '/process.Process/Start') {
        const proc = decodeStartBody(new Uint8Array(await req.arrayBuffer()));
        seen.push({ path: url.pathname, proc });
        return new Response(connectEnd(0), { headers: { 'content-type': 'application/connect+json' } });
      }
      throw new Error(`Unexpected request: ${req.method} ${url.href}`);
    };

    const client = createE2bNativeClient(request, new AbortController().signal, 1000);

    const smallBytes = new Uint8Array([0, 1, 2, 255, 65, 66, 67, 10]);
    const smallB64 = encodeBase64(smallBytes);
    expect(await client.putFile({ resource, guestPath: '/root/secret.bin', bytesBase64: smallB64, mode: 0o600 }))
      .toEqual({ kind: 'confirmed' });
    const coldGuestCalls = seen.filter(s => !s.path.startsWith('/sandboxes/'));
    expect(coldGuestCalls).toHaveLength(1);
    expect(coldGuestCalls[0]!.path).toBe('/process.Process/Start');
    expect(JSON.stringify(coldGuestCalls[0]!.proc?.args ?? [])).not.toContain(smallB64);

    // Execute the exact guest command locally on real /bin/sh to verify binary fidelity & mode
    const dir = mkdtempSync(join(tmpdir(), 'e2b-putfile-w88p6-'));
    tempDirs.push(dir);
    const localTarget = join(dir, 'secret.bin');
    const proc = coldGuestCalls[0]!.proc!;
    const rewrittenArgs = proc.args.map(arg => arg === '/root/secret.bin' ? localTarget : arg);
    execFileSync(proc.cmd, rewrittenArgs, { env: { ...process.env, ...(proc.envs ?? {}) } });
    expect(new Uint8Array(readFileSync(localTarget))).toEqual(smallBytes);
    expect(statSync(localTarget).mode & 0o777).toBe(0o600);

    // Warm empty putFile: strictly 1 HTTP RTT total
    seen.length = 0;
    expect(await client.putFile({ resource, guestPath: '/root/empty.bin', bytesBase64: '', mode: 0o640 }))
      .toEqual({ kind: 'confirmed' });
    expect(seen).toHaveLength(1);
    const emptyTarget = join(dir, 'empty.bin');
    const emptyProc = seen[0]!.proc!;
    execFileSync(emptyProc.cmd, emptyProc.args.map(arg => arg === '/root/empty.bin' ? emptyTarget : arg), {
      env: { ...process.env, ...(emptyProc.envs ?? {}) },
    });
    expect(new Uint8Array(readFileSync(emptyTarget))).toEqual(new Uint8Array());
    expect(statSync(emptyTarget).mode & 0o777).toBe(0o640);

    // Large (>48 KiB) putFile retains streaming upload + chmod (2 guest RTTs)
    seen.length = 0;
    const largeBytes = new Uint8Array(49 * 1024);
    largeBytes.fill(0x5a);
    expect(await client.putFile({ resource, guestPath: '/root/large.bin', bytesBase64: encodeBase64(largeBytes), mode: 0o600 }))
      .toEqual({ kind: 'confirmed' });
    expect(seen).toHaveLength(2);
    expect(seen[0]!.path).toBe('/files');
    expect(seen[1]!.path).toBe('/process.Process/Start');
  });
});
