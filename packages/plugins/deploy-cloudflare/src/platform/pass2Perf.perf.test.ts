import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { ExecService, PluginExecSpawnRequest, PluginProcessHandle } from '@happier-dev/plugin-sdk/exec';
import { reconcileOwnedCloudflareRoutes, type CloudflareRouteRequest } from './cloudflareRoutes.js';
import { runCloudflareBuild } from './cloudflareBuild.js';

const accountId = '023e105f4ecef8ad9ca31a8372d0c353';
const zoneId = '023e105f4ecef8ad9ca31a8372d0c354';
const tunnelId = 'f70ff985-a4ef-4643-bbbc-4a0ed4fc8415';
const hostname = 'app.example.com';
const service = 'http://127.0.0.1:4100';
const tunnelRoot = `https://api.cloudflare.com/client/v4/accounts/${accountId}/cfd_tunnel/${tunnelId}`;
const dnsRoot = `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`;
const credentialBindings = {
  GET: { kind: 'connectedAccountPurpose', purpose: 'tunnel.manage', origin: 'https://api.cloudflare.com', method: 'GET', headerNames: ['authorization'] },
  PUT: { kind: 'connectedAccountPurpose', purpose: 'tunnel.manage', origin: 'https://api.cloudflare.com', method: 'PUT', headerNames: ['authorization'] },
  POST: { kind: 'connectedAccountPurpose', purpose: 'tunnel.manage', origin: 'https://api.cloudflare.com', method: 'POST', headerNames: ['authorization'] },
  DELETE: { kind: 'connectedAccountPurpose', purpose: 'tunnel.manage', origin: 'https://api.cloudflare.com', method: 'DELETE', headerNames: ['authorization'] },
} as const satisfies CloudflareRouteRequest['credentialBindings'];

describe('deploy-cloudflare Pass 2 performance contracts', () => {
  it('overlaps tunnel configuration GET and DNS record preflight GETs concurrently', async () => {
    let inFlight = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let waitingOnGate = 0;

    const http = createPluginHttpFixture({
      async request(req) {
        const isPreflightRead = req.method === 'GET'
          && (req.url === `${tunnelRoot}/configurations` || req.url.startsWith(`${dnsRoot}?`));
        if (isPreflightRead) {
          inFlight++;
          peak = Math.max(peak, inFlight);
          waitingOnGate++;
          if (waitingOnGate >= 2) release();
          await Promise.race([gate, new Promise<void>(resolve => setTimeout(resolve, 40))]);
          inFlight--;
        }
        if (req.method === 'GET' && req.url === tunnelRoot) {
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              success: true,
              result: { id: tunnelId, name: 'owned-tunnel', account_tag: accountId, config_src: 'cloudflare', deleted_at: null },
            })),
          };
        }
        if (req.method === 'GET' && req.url === `${tunnelRoot}/configurations`) {
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              success: true,
              result: { version: 1, config: { ingress: [{ hostname, service }, { service: 'http_status:404' }] } },
            })),
          };
        }
        if (req.method === 'GET' && req.url.startsWith(`${dnsRoot}?`)) {
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              success: true,
              result: [{ id: 'record-owned', type: 'CNAME', name: hostname, content: `${tunnelId}.cfargotunnel.com`, proxied: true }],
              result_info: { page: 1, per_page: 20, total_count: 1 },
            })),
          };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      },
    });

    const result = await reconcileOwnedCloudflareRoutes({
      http,
      credentialBindings,
      accountId,
      zoneId,
      tunnelId,
      owned: [{ hostname, expectedService: service }],
      desired: [{ hostname, service }],
      dnsOwnership: [{ hostname, recordId: 'record-owned' }],
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      kind: 'verified',
      tunnelId,
      dnsOwnership: [{ hostname, recordId: 'record-owned' }],
    });
    expect(peak).toBeGreaterThanOrEqual(2);
  });

  it('overlaps docker tool resolution with project staging and preserves exclusion rules', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'cf-build-perf-'));
    try {
      await writeFile(join(rootPath, 'package.json'), '{"name":"app"}');
      await writeFile(join(rootPath, '.env.local'), 'SECRET=excluded');
      await writeFile(join(rootPath, '.npmrc'), 'token=excluded');
      await mkdir(join(rootPath, '.git'));
      await writeFile(join(rootPath, '.git', 'HEAD'), 'ref: refs/heads/main');
      for (let i = 0; i < 8; i++) {
        await mkdir(join(rootPath, `dir-${i}`));
        await writeFile(join(rootPath, `dir-${i}`, 'index.ts'), `export const v = ${i};`);
      }

      const initialEntries = new Set(await readdir(rootPath));
      let stagedDuringDockerResolve = false;
      const resolve = vi.fn<ExecService['systemTools']['resolve']>(async () => {
        // Wait briefly for concurrent staging to create the temp namespace inside rootPath.
        for (let attempt = 0; attempt < 40; attempt++) {
          const entries = await readdir(rootPath);
          if (entries.some(name => !initialEntries.has(name))) {
            stagedDuringDockerResolve = true;
            break;
          }
          await new Promise<void>(r => setTimeout(r, 5));
        }
        return { executable: { kind: 'systemTool', id: 'docker' }, executablePath: '/native/docker' };
      });

      let stagedProjectEntries: string[] = [];
      const spawn = vi.fn(async (request: PluginExecSpawnRequest): Promise<PluginProcessHandle> => {
        const mount = request.args?.find(arg => arg.startsWith('type=bind,'));
        const scratch = mount?.slice('type=bind,source='.length).split(',target=')[0] ?? '';
        stagedProjectEntries = await readdir(join(scratch, 'project'));
        return {
          async waitForExit() { return { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } }; },
          async wait() {
            return {
              termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
              stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
            };
          },
          async dispose() {},
          async write() {},
          async closeStdin() {},
          onOutput: () => ({ dispose() {} }),
        };
      });

      const result = await runCloudflareBuild(
        { rootPath, actionOperationId: 'perf-overlap-op' },
        { exec: { spawn, systemTools: { resolve } }, signal: new AbortController().signal },
        'pages',
        'process.exit(0);',
        async () => 'ok',
      );

      expect(result).toBe('ok');
      expect(stagedDuringDockerResolve).toBe(true);
      expect(stagedProjectEntries).toContain('package.json');
      expect(stagedProjectEntries).toContain('dir-0');
      expect(stagedProjectEntries).toContain('dir-7');
      expect(stagedProjectEntries).not.toContain('.env.local');
      expect(stagedProjectEntries).not.toContain('.npmrc');
      expect(stagedProjectEntries).not.toContain('.git');
    } finally {
      await rm(rootPath, { recursive: true, force: true });
    }
  });
});
