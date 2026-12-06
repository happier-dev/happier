import { describe, expect, it } from 'vitest';
import { createCoderClient, coderWorkspaceName } from './nativeClient.js';
import { coderOptions } from './options.js';
import type { CoderResource } from './schemas.js';

const managedId = 'managed-perf-one';
const workspaceName = coderWorkspaceName(managedId);
const resource: CoderResource = {
  workspaceId: 'workspace',
  ownerId: 'user-a',
  ownerName: 'alice',
  workspaceName,
  organizationId: 'org',
  templateId: 'template',
  agentName: 'main',
  managedId,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('machine-coder performance cost contracts', () => {
  it('power() skips redundant workspace GETs while the build job is still pending', async () => {
    let pollTick = 0;
    let workspaceGetsDuringPoll = 0;
    let buildSubmitted = false;

    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1000,
      waitForObservation: async () => {
        pollTick++;
      },
      request: async (path, init) => {
        if (path === '/api/v2/users/me') return jsonResponse({ id: 'user-a', username: 'alice' });
        if (init?.method === 'POST' && path === '/api/v2/workspaces/workspace/builds') {
          buildSubmitted = true;
          return jsonResponse({
            id: 'build-stop',
            workspace_id: 'workspace',
            template_version_id: 'version',
            transition: 'stop',
            status: 'stopping',
            job: { status: 'pending' },
            resources: [],
          }, 201);
        }
        if (path === '/api/v2/workspacebuilds/build-stop') {
          const done = pollTick >= 4;
          return jsonResponse({
            id: 'build-stop',
            workspace_id: 'workspace',
            template_version_id: 'version',
            transition: 'stop',
            status: done ? 'stopped' : 'stopping',
            job: { status: done ? 'succeeded' : 'running' },
            resources: [],
          });
        }
        if (path.startsWith('/api/v2/workspaces/workspace')) {
          if (buildSubmitted) workspaceGetsDuringPoll++;
          const done = buildSubmitted && pollTick >= 4;
          return jsonResponse({
            id: 'workspace',
            owner_id: 'user-a',
            owner_name: 'alice',
            organization_id: 'org',
            template_id: 'template',
            name: workspaceName,
            dormant_at: null,
            latest_build: {
              id: buildSubmitted ? 'build-stop' : 'build-start',
              workspace_id: 'workspace',
              template_version_id: 'version',
              transition: buildSubmitted ? 'stop' : 'start',
              status: done ? 'stopped' : buildSubmitted ? 'stopping' : 'running',
              job: { status: done || !buildSubmitted ? 'succeeded' : 'running' },
              resources: [],
            },
          });
        }
        throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${path}`);
      },
    });

    await expect(client.power(resource, 'stop')).resolves.toEqual({ kind: 'confirmed' });
    expect(pollTick).toBe(4);
    expect(workspaceGetsDuringPoll).toBe(1);
  });

  it('coderOptions() overlaps template-version qualification, rich-parameters, and presets concurrently', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const waitWave = () => new Promise<void>(resolve => {
      gates.push(resolve);
      if (gates.length === 3) {
        for (const release of gates.splice(0)) release();
      }
    });

    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1000,
      waitForObservation: async () => {},
      request: async (path) => {
        if (path === '/api/v2/organizations/org/templates') {
          return jsonResponse([{ id: 'template', name: 'Dev', organization_id: 'org', active_version_id: 'version' }]);
        }
        inFlight++;
        peak = Math.max(peak, inFlight);
        try {
          await Promise.race([waitWave(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
          if (path === '/api/v2/templateversions/version') {
            return jsonResponse({ id: 'version', template_id: 'template', organization_id: 'org' });
          }
          if (path === '/api/v2/templateversions/version/rich-parameters') {
            return jsonResponse([{ name: 'project', required: true, default_value: '' }]);
          }
          if (path === '/api/v2/templateversions/version/presets') {
            return jsonResponse([{ ID: 'preset', Name: 'Default', Parameters: [{ Name: 'project', Value: 'p1' }], DesiredPrebuildInstances: 1 }]);
          }
          throw new Error(`Unexpected request: ${path}`);
        } finally {
          inFlight--;
        }
      },
    });

    await coderOptions(client, { organizationId: 'org', templateId: 'template', agentName: 'main', presetId: 'preset' });
    expect(peak).toBe(3);
  });

  it('acquire() overlaps template-version qualification and /users/me preflight concurrently', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const waitWave = () => new Promise<void>(resolve => {
      gates.push(resolve);
      if (gates.length === 2) {
        for (const release of gates.splice(0)) release();
      }
    });

    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1000,
      waitForObservation: async () => {},
      request: async (path, init) => {
        if (path === '/api/v2/templateversions/version' || path === '/api/v2/users/me') {
          inFlight++;
          peak = Math.max(peak, inFlight);
          try {
            await Promise.race([waitWave(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            if (path === '/api/v2/templateversions/version') {
              return jsonResponse({ id: 'version', template_id: 'template', organization_id: 'org' });
            }
            return jsonResponse({ id: 'user-a', username: 'alice' });
          } finally {
            inFlight--;
          }
        }
        if (init?.method === 'POST' && path === '/api/v2/users/user-a/workspaces') {
          return jsonResponse({
            id: 'workspace',
            owner_id: 'user-a',
            owner_name: 'alice',
            organization_id: 'org',
            template_id: 'template',
            name: workspaceName,
            dormant_at: null,
            latest_build: {
              id: 'build-create',
              workspace_id: 'workspace',
              template_version_id: 'version',
              transition: 'start',
              status: 'running',
              job: { status: 'succeeded' },
              resources: [],
            },
          }, 201);
        }
        throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${path}`);
      },
    });

    const result = await client.acquire({
      organizationId: 'org',
      templateId: 'template',
      templateVersionId: 'version',
      agentName: 'main',
      parameterValues: [],
    }, managedId);
    expect(result).toMatchObject({ kind: 'bound' });
    expect(peak).toBe(2);
  });
});
