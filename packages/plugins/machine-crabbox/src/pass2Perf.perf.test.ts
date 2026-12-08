import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCrabboxPreparation } from './machine/preparation.js';
import { createCrabboxCloudPreparation } from './machine/cloudPreparation.js';
import { crabboxLeaseId } from './machine/provider.js';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';

const okResult = (stdout = ''): PluginProcessResult => ({
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
  stdout: new TextEncoder().encode(stdout),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('machine-crabbox Pass 2 perf cost contracts', () => {
  it('memoizes container runtime executable resolution across commands in local preparation.build()', async () => {
    let depLookups = 0;
    let built = false;
    const imageId = 'sha256:' + 'a'.repeat(64);
    const context = {
      signal: new AbortController().signal,
      services: {
        managedServices: {
          dependencies: {
            status: async () => {
              depLookups++;
              return { state: 'ready', executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.crabbox', localId: 'docker' } } };
            },
          },
        },
        exec: {
          run: async ({ args }: { args: readonly string[] }) => {
            if (args[0] === 'image' && args[1] === 'ls') return okResult(built ? `${imageId}\n` : '');
            if (args[0] === 'build') { built = true; return okResult(''); }
            if (args[0] === 'image' && args[1] === 'inspect') {
              return okResult(JSON.stringify([{
                Id: imageId,
                Config: { Labels: { 'happier.prepared-operation': 'op-1', 'happier.prepared-provider': 'happier.machine.crabbox/crabbox' } },
              }]));
            }
            return okResult('');
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const prep = createCrabboxPreparation(context);
    const result = await prep.build('op-1', {
      launch: {
        provider: { pluginId: 'happier.machine.crabbox', localId: 'crabbox' },
        schemaVersion: 1,
        choices: { backendId: 'local-container', transport: 'direct', localContainerRuntime: 'docker', nativeImageId: 'ubuntu:24.04' },
      },
      cli: {
        identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
        installScript: 'mkdir -p /opt/happier/bin && cp bin/cli /opt/happier/bin/happier',
        files: [{ path: 'bin/cli', contentsBase64: Buffer.from('x').toString('base64') }],
      },
    });
    expect(result.kind).toBe('ready');
    expect(depLookups).toBe(1);
  });

  it('avoids duplicate checkpoint and lease GETs in cold cloud build()', async () => {
    const opId = 'cloud-op-1';
    const hash = computeSha256HexDigest(opId);
    const checkpointId = 'chk_' + hash;
    const leaseId = crabboxLeaseId('prepare:' + opId);
    const name = 'happier-prepared-' + hash;

    let checkpointGets = 0;
    let leaseGets = 0;
    let leaseState: 'absent' | 'active' | 'released' = 'absent';

    const checkpointObj = {
      id: checkpointId, leaseID: leaseId, name, provider: 'aws', target: 'linux',
      strategy: 'image', state: 'ready', image: { id: 'ami-123', kind: 'aws-ami', architecture: 'amd64' },
    };

    const http = async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && parsed.pathname === `/v1/checkpoints/${checkpointId}`) {
        if (parsed.searchParams.get('verify') === 'true') {
          return json({ checkpoint: checkpointObj, image: { id: 'ami-123', state: 'available' } });
        }
        checkpointGets++;
        return json({}, 404);
      }
      if (method === 'GET' && parsed.pathname === `/v1/leases/${leaseId}`) {
        leaseGets++;
        if (leaseState === 'absent') return json({}, 404);
        if (leaseState === 'active') return json({ lease: { id: leaseId, provider: 'aws', org: 'org-1', state: 'active' } });
        return json({
          lease: {
            id: leaseId, provider: 'aws', org: 'org-1', state: 'released',
            cleanupStatus: 'complete', cleanupCompletedAt: '2026-12-06T00:00:00Z',
          },
        });
      }
      if (method === 'POST' && parsed.pathname === '/v1/checkpoints') {
        return json({ checkpoint: checkpointObj });
      }
      if (method === 'POST' && parsed.pathname === `/v1/leases/${leaseId}/release`) {
        leaseState = 'released';
        return json({
          lease: {
            id: leaseId, provider: 'aws', org: 'org-1', state: 'released',
            cleanupStatus: 'complete', cleanupCompletedAt: '2026-12-06T00:00:00Z',
          },
        });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    };

    const context = {
      signal: new AbortController().signal,
      services: {
        managedServices: {
          dependencies: {
            status: async () => ({ state: 'ready', executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.crabbox', localId: 'crabbox-cli' } } }),
          },
        },
        exec: {
          run: async ({ args }: { args: readonly string[] }) => {
            if (args[0] === 'warmup') leaseState = 'active';
            return okResult('');
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const prep = createCrabboxCloudPreparation(context, {
      connection: { endpoint: 'https://coord.example', token: 'tok', namespace: 'org-1' },
      http,
    } as never);

    const result = await prep.build(opId, {
      launch: {
        provider: { pluginId: 'happier.machine.crabbox', localId: 'crabbox-coordinator' },
        schemaVersion: 1,
        choices: {
          backendId: 'aws', transport: 'coordinator', namespace: 'org-1', target: 'linux',
          nativeImageId: 'ami-base', nativeSizeId: 't3.medium', ttlSeconds: 3600, idleTimeoutSeconds: 600,
        },
      },
      cli: {
        identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
        installScript: 'mkdir -p /opt/happier/bin && cp bin/cli /opt/happier/bin/happier',
        files: [{ path: 'bin/cli', contentsBase64: Buffer.from('x').toString('base64') }],
      },
    });
    expect(result.kind).toBe('ready');
    expect(checkpointGets).toBe(1);
    expect(leaseGets).toBeLessThanOrEqual(2);
  });
});
