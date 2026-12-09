import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { DOCKER_ACCOUNT_SERVICE } from '../machine/dockerAccount.js';
import { endpointCredentialFixture, sandboxFixture } from './fixtures.js';
import { createCloudClient, type CloudContext } from './nativeClient.js';

const runSh = promisify(execFile);
const resource = { sandboxName: sandboxFixture.name };
const json = (value: unknown, status = 200) => ({
  status,
  body: new TextEncoder().encode(JSON.stringify(value)),
  headers: { 'content-type': 'application/json' },
});

function createCostHarness(guestRoot: string) {
  const requests: HttpRequest[] = [];
  const credentialRequests: string[][] = [];
  let fileUploads = 0;
  let guestExecs = 0;
  let mktempCalls = 0;
  let mktempCounter = 0;

  const http = vi.fn(async (request: HttpRequest): Promise<HttpResponse> => {
    requests.push(request);
    const url = new URL(request.url);
    if (url.hostname === 'hub.docker.com') {
      return { ...json({ access_token: 'mgmt-token' }), finalUrl: request.url };
    }
    if (url.pathname.endsWith('/endpoint-credentials')) {
      const parsed = JSON.parse(new TextDecoder().decode(request.body)) as { permissions: string[] };
      credentialRequests.push(parsed.permissions);
      return {
        ...json({
          ...endpointCredentialFixture,
          token: `scoped-${parsed.permissions.join(',')}`,
          permissions: parsed.permissions,
          expireTime: new Date(Date.now() + 60_000).toISOString(),
        }),
        finalUrl: request.url,
      };
    }
    if (url.hostname === 'sandbox.invalid') {
      if (url.pathname.endsWith('/files/content')) {
        fileUploads += 1;
        const guestPath = url.searchParams.get('path') ?? '';
        if (guestPath.startsWith(guestRoot) && request.body) {
          await mkdir(dirname(guestPath), { recursive: true });
          await writeFile(guestPath, request.body);
        }
        return { status: 204, headers: {}, body: new Uint8Array(), finalUrl: request.url };
      }
      guestExecs += 1;
      const body = JSON.parse(new TextDecoder().decode(request.body)) as { cmd: string[]; env?: Record<string, string> };
      if (body.cmd[0] === 'mktemp') {
        mktempCalls += 1;
        const dir = join(guestRoot, `stdin-${++mktempCounter}`);
        await mkdir(dir, { recursive: true });
        return {
          ...json({ exitCode: 0, stdout: Buffer.from(`${dir}\n`).toString('base64'), stderr: '', incomplete: false }),
          finalUrl: request.url,
        };
      }
      if (process.platform === 'linux' && body.cmd[0] === 'sh' && body.cmd[1] === '-c') {
        const result = await runSh('sh', ['-c', body.cmd[2]!], {
          env: { ...process.env, ...(body.env ?? {}) },
          encoding: 'buffer',
          maxBuffer: 2 * 1024 * 1024,
        });
        return {
          ...json({
            exitCode: 0,
            stdout: result.stdout.toString('base64'),
            stderr: result.stderr.toString('base64'),
            incomplete: false,
          }),
          finalUrl: request.url,
        };
      }
      return {
        ...json({ exitCode: 0, stdout: '', stderr: '', incomplete: false }),
        finalUrl: request.url,
      };
    }
    return { ...json(sandboxFixture), finalUrl: request.url };
  });

  const client = createCloudClient({
    signal: new AbortController().signal,
    invokedAtMs: 0,
    services: {
      http: { request: http },
      connectedAccounts: {
        getBinding: async () => ({ account: { service: DOCKER_ACCOUNT_SERVICE, accountId: 'acct' } }),
        materialize: async () => ({ kind: 'environment', env: { DOCKER_ID: 'u', DOCKER_PAT: 'p' } }),
      },
    } as unknown as CloudContext['services'],
  });

  return {
    client,
    requests,
    credentialRequests,
    stats: () => ({ totalRequests: requests.length, credentialRequests: credentialRequests.length, fileUploads, guestExecs, mktempCalls }),
  };
}

describe('Docker Cloud nativeClient W53-B stdin RTT cost contract', () => {
  it('inlines empty and small/medium stdin (<= 48 KiB) in 1 guest exec RTT reusing the warm exec credential', async () => {
    const guestRoot = await mkdtemp(join(tmpdir(), 'happier-w53b-docker-cloud-'));
    try {
      const h = createCostHarness(guestRoot);
      // Warm up the exec credential once.
      await h.client.exec({ resource, argv: ['true'] });
      const afterWarmup = h.stats();

      const smallBinary = Uint8Array.from({ length: 16 * 1024 }, (_, i) => (i * 31) & 0xff);
      const smallResult = await h.client.exec({
        resource,
        argv: ['sh', '-c', 'test -z "${HAPPIER_DOCKER_CLOUD_STDIN_B64+x}" && cat'],
        inputBase64: Buffer.from(smallBinary).toString('base64'),
      });
      const afterSmall = h.stats();
      const smallDeltaRequests = afterSmall.totalRequests - afterWarmup.totalRequests;

      const emptyResult = await h.client.exec({
        resource,
        argv: ['cat'],
        inputBase64: '',
      });
      const afterEmpty = h.stats();
      const emptyDeltaRequests = afterEmpty.totalRequests - afterSmall.totalRequests;

      // Cost contract: 5 -> 1 HTTP RTT on first small stdin after warm exec; 3 -> 1 on second stdin.
      expect(smallDeltaRequests).toBe(1);
      expect(emptyDeltaRequests).toBe(1);
      expect(afterEmpty.credentialRequests).toBe(1);
      expect(afterEmpty.fileUploads).toBe(0);
      expect(afterEmpty.mktempCalls).toBe(0);

      // Behavior parity: exact binary bytes echoed and transient env var unset before child runs.
      if (process.platform === 'linux') {
        expect(Buffer.from(smallResult.stdoutBase64, 'base64')).toEqual(Buffer.from(smallBinary));
        expect(Buffer.from(emptyResult.stdoutBase64, 'base64')).toEqual(Buffer.alloc(0));
      }
    } finally {
      await rm(guestRoot, { recursive: true, force: true });
    }
  });

  it('keeps staged file upload for large stdin (> 48 KiB)', async () => {
    const guestRoot = await mkdtemp(join(tmpdir(), 'happier-w53b-docker-cloud-large-'));
    try {
      const h = createCostHarness(guestRoot);
      const largeBinary = Uint8Array.from({ length: 48 * 1024 + 1 }, (_, i) => i & 0xff);
      const result = await h.client.exec({
        resource,
        argv: ['cat'],
        inputBase64: Buffer.from(largeBinary).toString('base64'),
      });
      const stats = h.stats();
      expect(stats.fileUploads).toBe(1);
      expect(stats.mktempCalls).toBe(1);
      expect(h.credentialRequests).toEqual([['sandboxesExec', 'sandboxesFilesWrite']]);
      if (process.platform === 'linux') {
        expect(Buffer.from(result.stdoutBase64, 'base64')).toEqual(Buffer.from(largeBinary));
      }
    } finally {
      await rm(guestRoot, { recursive: true, force: true });
    }
  });
});
