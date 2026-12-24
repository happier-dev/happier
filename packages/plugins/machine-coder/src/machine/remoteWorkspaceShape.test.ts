import { describe, expect, it } from 'vitest';

import { coderWorkspaceName, createCoderClient } from './nativeClient.js';
import { CoderLaunchSchema, CoderResourceSchema } from './schemas.js';
import { coderOptions } from './options.js';
import { projectMachineProvisionerSelectionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';

const launch = CoderLaunchSchema.parse({
  organizationId: 'org',
  templateId: 'template',
  templateVersionId: 'version',
  agentName: 'main',
  parameterValues: [],
});

const resource = CoderResourceSchema.parse({
  workspaceId: 'workspace',
  ownerId: 'user-a',
  ownerName: 'alice',
  workspaceName: 'outside-happier',
  organizationId: 'org',
  templateId: 'template',
  agentName: 'main',
  managedId: 'managed',
});

const workspace = (name: string, transition: 'start' | 'stop' | 'delete' = 'start', status = 'running', agentNames = [resource.agentName]) => ({
  id: resource.workspaceId,
  owner_id: resource.ownerId,
  owner_name: resource.ownerName,
  organization_id: resource.organizationId,
  template_id: resource.templateId,
  name,
  latest_build: {
    id: `build-${transition}`,
    workspace_id: resource.workspaceId,
    template_version_id: launch.templateVersionId,
    transition,
    status,
    job: { status },
    resources: agentNames.map((name, index) => ({ agents: [{ id: `agent-${index}`, name, status: 'connected' }] })),
  },
});

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

describe('remote workspace provider shape contracts', () => {
  it.each([undefined, resource.agentName])('projects a valid Coder attach launch with agent selector %s', async agentName => {
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1,
      waitForObservation: async () => undefined,
      request: async (path, init) => {
        expect(init?.method).toBe('GET');
        const url = new URL(path, 'https://coder.example');
        expect(url.pathname).toBe('/api/v2/workspaces');
        expect(url.searchParams.get('q')).toBe('owner:me');
        return response({ workspaces: [
          { ...workspace(resource.workspaceName), template_name: 'api', template_display_name: 'API Development' },
          { ...workspace('stopped-api', 'start', 'stopped'), id: 'stopped', template_name: 'api', template_display_name: '' },
          { ...workspace('starting-api', 'start', 'starting'), id: 'starting' },
        ], count: 3 });
      },
    });
    const query = { attachExisting: true, ...(agentName === undefined ? {} : { agentName }) } as const;

    const options = await coderOptions(client, query);

    expect(options.dimensions.image).toEqual([expect.objectContaining({
      id: resource.workspaceId,
      title: resource.workspaceName,
      nativeFacts: { image: { id: resource.templateId, title: 'API Development · Outer workspace' }, workspaceStatus: 'running' },
    }), expect.objectContaining({
      id: 'stopped',
      nativeFacts: { image: { id: resource.templateId, title: 'api · Outer workspace' }, workspaceStatus: 'stopped' },
    }), expect.objectContaining({
      id: 'starting',
      nativeFacts: { image: { id: resource.templateId, title: 'Outer workspace' }, workspaceStatus: 'starting' },
    })]);
    const selected = projectMachineProvisionerSelectionV1({ options, selection: { image: resource.workspaceId },
      launchSchema: CoderLaunchSchema.jsonSchema });
    expect(selected.kind).toBe('ready');
    if (selected.kind !== 'ready') throw new Error(selected.kind);
    expect(CoderLaunchSchema.parse(selected.launch)).toMatchObject({
      existingWorkspaceId: resource.workspaceId, agentName: resource.agentName,
      organizationId: resource.organizationId, templateId: resource.templateId,
    });
    expect(selected.nativeFacts.workspaceStatus).toBe('running');
  });

  it('offers distinct attach launches for routable agents in one Coder workspace', async () => {
    const multiAgent = workspace(resource.workspaceName, 'start', 'running', ['main', 'tools', 'duplicate', 'duplicate', 'invalid name']);
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1,
      waitForObservation: async () => undefined,
      request: async () => response({ workspaces: [
        { ...multiAgent, latest_build: { ...multiAgent.latest_build, resources: multiAgent.latest_build.resources.map(({ agents }) => ({
          agents: agents.map(agent => ({ ...agent, parent_id: agent.name === 'tools' ? 'agent-0' : null })),
        })) } },
        { ...workspace('without-agents', 'start', 'starting', []), id: 'without-agents' },
      ], count: 2 }),
    });
    const options = await coderOptions(client, { attachExisting: true });
    const rows = options.dimensions.image;
    expect(rows.map(row => row.title)).toEqual([
      `${resource.workspaceName} (main)`,
      `${resource.workspaceName} (tools)`,
    ]);
    expect(rows.map(row => row.nativeFacts?.image?.title)).toEqual(['Outer workspace', 'Dev Container']);
    expect(new Set(rows.map(row => row.id)).size).toBe(2);
    for (const [index, row] of rows.entries()) {
      const selected = projectMachineProvisionerSelectionV1({ options, selection: { image: row.id },
        launchSchema: CoderLaunchSchema.jsonSchema });
      expect(selected.kind).toBe('ready');
      if (selected.kind !== 'ready') throw new Error(selected.kind);
      expect(CoderLaunchSchema.parse(selected.launch)).toMatchObject({
        existingWorkspaceId: resource.workspaceId, agentName: ['main', 'tools'][index],
      });
    }
    const unavailable = await coderOptions(client, { attachExisting: true, agentName: 'missing' });
    expect(unavailable.dimensions.image).toEqual([]);
  });

  it('F1: lists a stopped workspace, whose agents only its template version still names', async () => {
    // Coder v2.39.0: the stop build of a workspace carries no agents, and neither do its earlier start builds.
    const paths: string[] = [];
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1,
      waitForObservation: async () => undefined,
      request: async path => {
        paths.push(path);
        if (path.startsWith('/api/v2/templateversions/')) return path.endsWith('/version/resources')
          ? response(workspace('template', 'start', 'running', ['main']).latest_build.resources) : response({ message: 'gone' }, 404);
        const other = workspace('orphan', 'stop', 'stopped', []);
        return response({ workspaces: [
          { ...workspace('api', 'stop', 'stopped', []), id: 'api' },
          { ...workspace('web', 'stop', 'stopped', []), id: 'web' },
          { ...other, id: 'orphan', latest_build: { ...other.latest_build, template_version_id: 'deleted-version' } },
          workspace(resource.workspaceName),
        ], count: 4 });
      },
    });
    const options = await coderOptions(client, { attachExisting: true });
    expect(options.dimensions.image.map(row => [row.id, row.nativeFacts?.workspaceStatus])).toEqual([
      ['api', 'stopped'], ['web', 'stopped'], [resource.workspaceId, 'running'],
    ]);
    const selected = projectMachineProvisionerSelectionV1({ options, selection: { image: 'api' }, launchSchema: CoderLaunchSchema.jsonSchema });
    if (selected.kind !== 'ready') throw new Error(selected.kind);
    expect(CoderLaunchSchema.parse(selected.launch)).toMatchObject({ existingWorkspaceId: 'api', agentName: 'main' });
    // One read per template version, and none for a running workspace.
    expect(paths.filter(path => path.includes('templateversions'))).toHaveLength(2);
  });

  it.each(['create', 'attach', 'recover attachment'] as const)('F1: Coder %s creates a workspace only when asked to create one', async variant => {
    const createPosts: string[] = [];
    const createdName = coderWorkspaceName(resource.managedId);
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1,
      waitForObservation: async () => undefined,
      request: async (path, init) => {
        if (path === '/api/v2/users/me') return response({ id: resource.ownerId, username: resource.ownerName });
        if (path === '/api/v2/templateversions/version') return response({ id: 'version', template_id: 'template', organization_id: 'org' });
        if (path === `/api/v2/users/${resource.ownerId}/workspaces` && init?.method === 'POST') {
          createPosts.push(path);
          return response(workspace(createdName));
        }
        if (path.split('?')[0] === `/api/v2/workspaces/${resource.workspaceId}` && init?.method === 'GET') {
          return response(workspace(resource.workspaceName));
        }
        throw new Error(`unexpected Coder request ${path}`);
      },
    });

    const selection = variant === 'create' ? launch : { ...launch, existingWorkspaceId: resource.workspaceId };
    const acquired = variant === 'recover attachment'
      ? await client.recover(await client.operationFor(selection, resource.managedId))
      : await client.acquire(selection, resource.managedId);
    expect(createPosts).toHaveLength(variant === 'create' ? 1 : 0);
    expect(acquired).toMatchObject({
      kind: 'bound',
      resource: { value: {
        workspaceId: resource.workspaceId, workspaceName: variant === 'create' ? createdName : resource.workspaceName,
      } },
    });
    if (acquired.kind === 'bound') expect(acquired.resource.origin).toBe(variant === 'create' ? 'created' : undefined);
  });

  it('ordinary deletion still submits a Coder delete build for a Happier-created workspace', async () => {
    const builds: unknown[] = [];
    const ownedName = coderWorkspaceName(resource.managedId);
    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1,
      waitForObservation: async () => undefined,
      request: async (path, init) => {
        if (path === '/api/v2/users/me') return response({ id: resource.ownerId, username: resource.ownerName });
        if (path === `/api/v2/workspaces/${resource.workspaceId}/builds` && init?.method === 'POST') {
          builds.push(JSON.parse(String(init.body)));
          return response(workspace(ownedName, 'delete', 'deleting').latest_build);
        }
        if (path === `/api/v2/workspaces/${resource.workspaceId}?include_deleted=true`) {
          return response(workspace(ownedName));
        }
        throw new Error(`unexpected Coder request ${path}`);
      },
    });

    expect(await client.destroy({ resource: { ...resource, workspaceName: ownedName } })).toMatchObject({ kind: 'accepted' });
    expect(builds).toEqual([{ transition: 'delete' }]);
  });
});
