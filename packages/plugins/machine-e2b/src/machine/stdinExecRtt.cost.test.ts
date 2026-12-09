import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createE2bNativeClient } from './nativeClient.js';

const resource = { sandboxId: 'sandbox-stdin-rtt', managedId: 'managed-stdin-rtt', timeoutSeconds: 300 };
const native = {
  sandboxID: resource.sandboxId,
  state: 'running' as const,
  endAt: '2026-12-10T00:00:00Z',
  envdAccessToken: 'ephemeral-envd-token',
  metadata: { 'happier-managed-id': resource.managedId },
};

function connectFrame(value: unknown, flag = 0) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(5 + json.length);
  bytes[0] = flag;
  new DataView(bytes.buffer).setUint32(1, json.length);
  bytes.set(json, 5);
  return bytes;
}

function connectOutput(stdout: Uint8Array, exitCode = 0, stderr: Uint8Array = new Uint8Array()) {
  return new Uint8Array(Buffer.concat([
    connectFrame({ event: { start: { pid: 42 } } }),
    connectFrame({ event: { data: { stdout: encodeBase64(stdout), stderr: encodeBase64(stderr) } } }),
    connectFrame({ event: { end: { exited: true, exitCode } } }),
    connectFrame({}, 2),
  ]));
}

type CapturedProcessStart = Readonly<{
  cmd: string;
  args: string[];
  envs?: Record<string, string>;
}>;

function decodeStartBody(bytes: Uint8Array): CapturedProcessStart {
  const length = new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0);
  const parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(5, 5 + length))) as {
    process: CapturedProcessStart;
  };
  return parsed.process;
}

describe('machine-e2b stdin exec RTT cost contract (W46-D)', () => {
  it('delivers small/medium stdin inline in <=2 cold / 1 warm HTTP RTTs without putting stdin in argv', async () => {
    const calls: Array<{ method: string; path: string }> = [];
    const starts: CapturedProcessStart[] = [];
    const uploads: Array<{ path: string; byteLength: number }> = [];

    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      calls.push({ method: req.method, path: url.pathname });
      if (url.pathname === `/sandboxes/${resource.sandboxId}`) {
        return Response.json(native);
      }
      if (url.pathname === '/files') {
        const body = new Uint8Array(await req.arrayBuffer());
        uploads.push({ path: url.searchParams.get('path') ?? '', byteLength: body.byteLength });
        return new Response('[]');
      }
      if (url.pathname === '/process.Process/Start') {
        const proc = decodeStartBody(new Uint8Array(await req.arrayBuffer()));
        starts.push(proc);
        if (proc.cmd === 'mktemp') {
          return new Response(connectOutput(new TextEncoder().encode('/tmp/e2b-fallback-dir\n')), {
            headers: { 'content-type': 'application/connect+json' },
          });
        }
        return new Response(connectOutput(new TextEncoder().encode('ok\n')), {
          headers: { 'content-type': 'application/connect+json' },
        });
      }
      throw new Error(`Unexpected request: ${req.method} ${url.href}`);
    };

    const client = createE2bNativeClient(request, new AbortController().signal, 1000);
    const secretPayload = JSON.stringify({ secret: 'super-secret-bootstrap-token', body: 'x'.repeat(2048) });
    const inputBase64 = encodeBase64(new TextEncoder().encode(secretPayload));

    // Cold stdin exec: before = 4 HTTP calls (GET sandbox + mktemp + /files + cmd). After = 2 (GET sandbox + cmd).
    await client.exec({ resource, argv: ['cat'], inputBase64 });
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(uploads).toHaveLength(0);
    expect(starts).toHaveLength(1);
    expect(starts[0]!.cmd).toBe('sh');
    expect(starts[0]!.args.join(' ')).not.toContain(secretPayload);
    expect(starts[0]!.args.join(' ')).not.toContain(inputBase64);
    expect(starts[0]!.envs?.HAPPIER_E2B_STDIN_B64).toBe(inputBase64);

    // Warm stdin exec: before = 3 HTTP calls (mktemp + /files + cmd). After = 1 (cmd only).
    const beforeWarm = calls.length;
    await client.exec({ resource, argv: ['cat'], inputBase64 });
    expect(calls.length - beforeWarm).toBe(1);
    expect(uploads).toHaveLength(0);

    // Empty stdin: 1 warm RTT, zero /files uploads, no env var needed.
    const beforeEmpty = calls.length;
    await client.exec({ resource, argv: ['cat'], inputBase64: '' });
    expect(calls.length - beforeEmpty).toBe(1);
    expect(starts.at(-1)?.envs).toBeUndefined();

    // Boundary: exact 48 KiB stays inline (1 warm RTT); 48 KiB + 1 byte falls back to mktemp + /files (3 warm RTTs).
    const maxInline = encodeBase64(new Uint8Array(48 * 1024).fill(0x61));
    const beforeBoundary = calls.length;
    await client.exec({ resource, argv: ['cat'], inputBase64: maxInline });
    expect(calls.length - beforeBoundary).toBe(1);
    expect(uploads).toHaveLength(0);

    const overBoundary = encodeBase64(new Uint8Array(48 * 1024 + 1).fill(0x62));
    const beforeOver = calls.length;
    await client.exec({ resource, argv: ['cat'], inputBase64: overBoundary });
    expect(calls.length - beforeOver).toBe(3);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.byteLength).toBe(48 * 1024 + 1);
  });

  it.skipIf(process.platform === 'win32')('delivers binary stdin, preserves exit code, and unsets env before child executes in real /bin/sh', async () => {
    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === `/sandboxes/${resource.sandboxId}`) return Response.json(native);
      if (url.pathname === '/process.Process/Start') {
        const proc = decodeStartBody(new Uint8Array(await req.arrayBuffer()));
        try {
          const stdout = execFileSync(proc.cmd, proc.args, {
            env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(proc.envs ?? {}) },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return new Response(connectOutput(new Uint8Array(stdout), 0), {
            headers: { 'content-type': 'application/connect+json' },
          });
        } catch (error) {
          const failed = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
          return new Response(connectOutput(
            new Uint8Array(failed.stdout ?? []),
            failed.status ?? 1,
            new Uint8Array(failed.stderr ?? []),
          ), { headers: { 'content-type': 'application/connect+json' } });
        }
      }
      throw new Error(`Unexpected request: ${req.method} ${url.href}`);
    };

    const client = createE2bNativeClient(request, new AbortController().signal, 1000);
    const binaryPayload = Uint8Array.from([0x00, 0x01, 0xfe, 0xff, ...new TextEncoder().encode('secret-value\n')]);

    const echoed = await client.exec({
      resource,
      argv: ['sh', '-c', 'cat; exit 17'],
      inputBase64: encodeBase64(binaryPayload),
    });
    if (!('stdoutBase64' in echoed)) throw new Error('Expected command output');
    expect(decodeBase64(echoed.stdoutBase64)).toEqual(binaryPayload);
    expect(echoed.termination.observed).toEqual({ kind: 'exit', exitCode: 17 });

    const envCheck = await client.exec({
      resource,
      argv: ['sh', '-c', 'env'],
      inputBase64: encodeBase64(new TextEncoder().encode('do-not-leak-to-child-env')),
    });
    if (!('stdoutBase64' in envCheck)) throw new Error('Expected command output');
    const childEnv = new TextDecoder().decode(decodeBase64(envCheck.stdoutBase64));
    expect(childEnv).not.toContain('HAPPIER_E2B_STDIN_B64');
    expect(childEnv).not.toContain('__h_in');
    expect(childEnv).not.toContain('do-not-leak-to-child-env');

    const ignoredStdin = await client.exec({
      resource,
      argv: ['true'],
      inputBase64: encodeBase64(new Uint8Array(48 * 1024).fill(0x7a)),
    });
    if (!('stdoutBase64' in ignoredStdin)) throw new Error('Expected command output');
    expect(ignoredStdin.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });

    const emptyStdin = await client.exec({
      resource,
      argv: ['cat'],
      inputBase64: '',
    });
    if (!('stdoutBase64' in emptyStdin)) throw new Error('Expected command output');
    expect(decodeBase64(emptyStdin.stdoutBase64).byteLength).toBe(0);
  });
});
