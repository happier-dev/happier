import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { coderRuntime } from './machine/runtime.js';
import { createCoderClient } from './machine/nativeClient.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const resource = {
  workspaceId: 'ws-1', ownerId: 'user-1', ownerName: 'alice',
  workspaceName: 'hm-1', organizationId: 'org-1', templateId: 'tpl-1',
  agentName: 'main', managedId: 'm-1',
};

const workspacePayload = (transition = 'start', status = 'running', buildId = 'build-1') => ({
  id: resource.workspaceId, owner_id: resource.ownerId, owner_name: resource.ownerName,
  organization_id: resource.organizationId, template_id: resource.templateId, name: resource.workspaceName,
  latest_build: {
    id: buildId, workspace_id: resource.workspaceId, template_version_id: 'tv-1',
    transition, status, job: { status: status === 'running' ? 'succeeded' : 'running' },
    resources: [{ agents: [{ id: 'a-1', name: 'main', status: 'connected' }] }],
  },
});

describe('machine-coder Pass 2 perf cost contracts', () => {
  it('overlaps HTTP guest/check reads with coder-cli resolution in coderRuntime', async () => {
    let inFlight = 0;
    let peak = 0;
    const context = {
      signal: new AbortController().signal,
      invokedAtMs: 1000,
      services: {
        connectedAccounts: {
          getBinding: async () => ({ account: { service: { pluginId: 'happier.machine.coder', localId: 'coder-account' }, accountId: 'acc-1' } }),
          materialize: async () => ({
            kind: 'environment',
            env: { CODER_URL: 'https://coder.example', CODER_SESSION_TOKEN: 'tok' },
          }),
        },
        http: {
          request: async (req: { url: string }) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await tick();
            inFlight--;
            const body = req.url.endsWith('/api/v2/users/me')
              ? { id: resource.ownerId, username: resource.ownerName }
              : workspacePayload();
            return {
              finalUrl: req.url, status: 200, headers: { 'content-type': 'application/json' },
              body: new TextEncoder().encode(JSON.stringify(body)),
            };
          },
        },
        managedServices: {
          dependencies: {
            status: async () => {
              inFlight++;
              peak = Math.max(peak, inFlight);
              await tick();
              inFlight--;
              return { state: 'ready', executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.coder', localId: 'coder-cli' } } };
            },
          },
        },
        exec: {
          run: async () => ({
            termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
          }),
        },
        machineProvisioners: { waitForNativeObservation: async () => {} },
      },
    } as unknown as PluginInvocationContext;

    const runtime = await coderRuntime(context);
    await runtime.exec({ resource, argv: ['true'], allowWake: false });
    // The account check, the workspace read and the CLI lookup run side by side.
    expect(peak).toBe(3);
  });

  it('avoids duplicate workspace GET in destroy(acquireOp) and duplicate build GET in cleanup()', async () => {
    let workspaceGets = 0;
    let buildGets = 0;
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1000,
      waitForObservation: async () => {},
      request: async (path, init) => {
        const method = init?.method ?? 'GET';
        if (path === '/api/v2/users/me') return json({ id: resource.ownerId, username: resource.ownerName });
        if (method === 'GET' && path.startsWith('/api/v2/workspaces/ws-1')) {
          workspaceGets++;
          return json(workspacePayload('start', 'running', 'build-1'));
        }
        if (method === 'POST' && path === '/api/v2/workspaces/ws-1/builds') {
          return json({ id: 'build-del', workspace_id: 'ws-1', template_version_id: 'tv-1', transition: 'delete', status: 'deleting', job: { status: 'running' } });
        }
        if (method === 'GET' && path.startsWith('/api/v2/workspacebuilds/')) {
          buildGets++;
          return json({ id: 'build-1', workspace_id: 'ws-1', template_version_id: 'tv-1', transition: 'delete', status: 'deleting', job: { status: 'running' } });
        }
        throw new Error(`Unexpected ${method} ${path}`);
      },
    });

    const destroyed = await client.destroy({
      nativeOperation: {
        kind: 'acquire',
        launch: { organizationId: 'org-1', templateId: 'tpl-1', templateVersionId: 'tv-1', agentName: 'main', parameterValues: [] },
        managedId: 'm-1', ownerId: 'user-1', ownerName: 'alice', workspaceName: 'hm-1', workspaceId: 'ws-1',
      },
    });
    expect(destroyed.kind).toBe('accepted');
    expect(workspaceGets).toBe(1);

    const cleaned = await client.cleanup({ kind: 'delete', resource, buildId: 'build-1' });
    expect(cleaned).toEqual({ kind: 'unknown', code: 'coder_delete_pending' });
    expect(buildGets).toBe(0);
  });
});
