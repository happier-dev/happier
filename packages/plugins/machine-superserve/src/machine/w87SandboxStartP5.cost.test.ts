import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSuperserveNativeClient } from './nativeClient.js';

function createGuestVendor() {
  const home = mkdtempSync(join(tmpdir(), 'superserve-w87-'));
  const guestCalls: Array<{ pathname: string; method: string }> = [];
  const dto = () => ({
    id: 'ssb_w87',
    name: 'happier-managed',
    status: 'active',
    vcpu_count: 1,
    memory_mib: 1024,
    created_at: '2026-11-01T00:00:00Z',
    metadata: { 'happier-managed-id': 'managed' },
    access_token: 'guest-token',
    routing_hint: 'route-hint',
  });
  const request: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const body = req.headers.get('content-type') === 'application/json' && bytes.length
      ? JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
      : undefined;
    if (url.origin === 'https://sandbox.superserve.ai') {
      guestCalls.push({ pathname: url.pathname, method: req.method });
      if (url.pathname === '/files') {
        const path = url.searchParams.get('path')!;
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
        return Response.json({ path, size: bytes.length });
      }
      if (url.pathname === '/exec') {
        const output = spawnSync(String(body!.command), body!.args as string[], {
          env: { ...process.env, HOME: home, ...(body!.env as Record<string, string> ?? {}) },
        });
        return Response.json({
          stdout: output.stdout.toString(),
          stderr: output.stderr.toString(),
          exit_code: output.status,
        });
      }
    }
    if (url.pathname === '/sandboxes' && req.method === 'POST') return Response.json(dto(), { status: 201 });
    if (url.pathname.endsWith('/activate')) return Response.json(dto());
    return Response.json(dto());
  };
  return { request, guestCalls, home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

describe('W87 Superserve putFile RTT cost contract', () => {
  it('stages small files (<= 48 KiB) privately in 3 guest requests while preserving binary bytes and mode', async () => {
    const v = createGuestVendor();
    try {
      const client = createSuperserveNativeClient(v.request);
      const acquired = await client.acquire({ template: 'superserve/base' }, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Expected bound');
      const targetPath = join(v.home, 'nested dir', "cred '\u96ea.bin");
      const payload = Buffer.from([0, 1, 2, 255, 128, 10, 0, 42]);
      const before = v.guestCalls.length;
      const result = await client.putFile({
        resource: acquired.resource.value,
        guestPath: targetPath,
        bytesBase64: payload.toString('base64'),
        mode: 0o640,
      });
      expect(result).toEqual({ kind: 'confirmed' });
      // The bytes travel in the upload, never in a command: private folder, upload, write.
      expect(v.guestCalls.slice(before).map((c) => c.pathname)).toEqual(['/exec', '/files', '/exec']);
      expect(readFileSync(targetPath)).toEqual(payload);
      expect(statSync(targetPath).mode & 0o777).toBe(0o640);
    } finally {
      v.cleanup();
    }
  });

  it('uses /files + chmod (2 guest HTTP RTTs) for payloads larger than 48 KiB', async () => {
    const v = createGuestVendor();
    try {
      const client = createSuperserveNativeClient(v.request);
      const acquired = await client.acquire({ template: 'superserve/base' }, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Expected bound');
      const targetPath = join(v.home, 'large.bin');
      const payload = Buffer.alloc(50 * 1024, 0xab);
      const before = v.guestCalls.length;
      const result = await client.putFile({
        resource: acquired.resource.value,
        guestPath: targetPath,
        bytesBase64: payload.toString('base64'),
        mode: 0o600,
      });
      expect(result).toEqual({ kind: 'confirmed' });
      expect(v.guestCalls.slice(before).map((c) => c.pathname)).toEqual(['/files', '/exec']);
      expect(readFileSync(targetPath)).toEqual(payload);
      expect(statSync(targetPath).mode & 0o777).toBe(0o600);
    } finally {
      v.cleanup();
    }
  });
});
