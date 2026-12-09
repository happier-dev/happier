import { describe, expect, it } from 'vitest';
import { createE2bNativeClient } from './nativeClient.js';

const resource = { sandboxId: 'sandbox-perf', managedId: 'managed-perf', timeoutSeconds: 300 };

function frame(value: unknown, flag = 0) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(5 + json.length);
  bytes[0] = flag;
  new DataView(bytes.buffer).setUint32(1, json.length);
  bytes.set(json, 5);
  return bytes;
}

function output(stdout: string, exitCode = 0) {
  return new Uint8Array(Buffer.concat([
    frame({ event: { start: { pid: 42 } } }),
    frame({ event: { data: { stdout, stderr: '' } } }),
    frame({ event: { end: { exited: true, exitCode } } }),
    frame({}, 2),
  ]));
}

describe('machine-e2b W25-B cost contracts', () => {
  it('coalesces and reuses envd guest session across exec/putFile calls (N -> 1 metadata GETs), refreshes on 401, and evicts on power', async () => {
    let metadataReads = 0;
    let envdAuthFailuresRemaining = 0;
    let tokenVersion = 1;
    let state: 'running' | 'paused' = 'running';

    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === '/process.Process/Start') {
        if (envdAuthFailuresRemaining > 0) {
          envdAuthFailuresRemaining--;
          tokenVersion++;
          return new Response(null, { status: 401 });
        }
        expect(req.headers.get('x-access-token')).toBe(`token-v${tokenVersion}`);
        return new Response(output(Buffer.from('ok\n').toString('base64')), {
          headers: { 'content-type': 'application/connect+json' },
        });
      }
      if (url.pathname === '/files') {
        expect(req.headers.get('x-access-token')).toBe(`token-v${tokenVersion}`);
        return new Response('[]');
      }
      if (url.pathname.endsWith('/pause')) {
        state = 'paused';
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith('/connect')) {
        state = 'running';
        return Response.json({ sandboxID: resource.sandboxId }, { status: 201 });
      }
      if (url.pathname === `/sandboxes/${resource.sandboxId}`) {
        metadataReads++;
        return Response.json({
          sandboxID: resource.sandboxId,
          state,
          endAt: '2026-12-08T00:00:00Z',
          envdAccessToken: `token-v${tokenVersion}`,
          metadata: { 'happier-managed-id': resource.managedId },
        });
      }
      throw new Error(`Unexpected request: ${req.method} ${url.href}`);
    };

    const client = createE2bNativeClient(request, new AbortController().signal, 1000);
    await Promise.all([
      client.exec({ resource, argv: ['true'] }),
      client.exec({ resource, argv: ['true'] }),
      client.putFile({ resource, guestPath: '/tmp/a', bytesBase64: 'QQ==', mode: 0o600 }),
    ]);
    await client.exec({ resource, argv: ['true'] });
    // Before: 4 GET /sandboxes/{id}. After: 1 shared session lookup.
    expect(metadataReads).toBe(1);

    // Expired envd token refreshes once automatically.
    envdAuthFailuresRemaining = 1;
    await client.exec({ resource, argv: ['true'] });
    expect(metadataReads).toBe(2);

    // Power transition evicts cached session so next exec re-observes state.
    await client.power(resource, 'suspend');
    await client.power(resource, 'resume');
    const readsAfterPower = metadataReads;
    await client.exec({ resource, argv: ['true'] });
    expect(metadataReads).toBe(readsAfterPower + 1);
  });
});
