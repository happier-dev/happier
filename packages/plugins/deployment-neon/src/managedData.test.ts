import { describe, expect, it, vi } from 'vitest';
import { DeploymentTargetPreparationBaseV1ProtocolSchema, PluginError, type DeploymentTargetPreparationBaseV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture, createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import * as entry from './index.js';
import { dataActions } from './data/actions.js';
import { branchListResult, mutationResult } from './data/schemas.js';

const service = { pluginId: 'happier.deploy.neon', localId: 'neon' };
const credentialRef = { service, accountId: 'connected-neon' };
function preparation(localId: string) {
  return DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
    credentialRef, credentialPrincipal: { kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: service.pluginId, localId }, purpose: 'deploy-manage' }, target: { kind: 'account', account: credentialRef } },
    providerAccountId: 'org-example', providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } } } satisfies DeploymentTargetPreparationBaseV1);
}
const base = preparation('projects-provision');
const linked = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ ...preparation('projects-link'), targetLinkId: 'data-link', expectedTargetLinkRevision: 1,
  providerIdentity: { providerAccountId: 'org-example', providerResourceId: 'project-example', providerEnvironment: 'br-main' } });
const previewLink = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ ...linked,
  providerIdentity: { providerAccountId: 'org-example', providerResourceId: 'project-example', providerEnvironment: 'br-preview' },
  providerEnvironment: { kind: 'native', selection: { branchId: 'br-preview' } } });
const pair = { id: 'database', purpose: 'data.connection', database: 'neondb', role: 'owner', endpointId: 'ep-main',
  labels: { DATABASE_URL: 'Application database', DIRECT_URL: 'Migration database' }, audience: { accountGrants: ['owner'] } };
const { endpointId: _endpointId, ...createdSaveIntent } = pair;
const projectSaveIntent = { ...createdSaveIntent, rolePasswordLabel: 'Generated Neon role password' };
const correlation = { repository: { kind: 'gitlab', deployment: 'https://gitlab.example', repository: 'group/repo' }, pullRequestId: '17' };
const annotation = { 'happier.environment': 'environment', 'happier.scm.kind': 'gitlab',
  'happier.scm.deployment': 'https://gitlab.example', 'happier.scm.repository': 'group/repo', 'happier.pullRequest': '17' };

// Constructed boundary vectors from official Neon v2 OpenAPI, read 2026-10-30:
// https://neon.com/api_spec/release/v2.json — Project/Branch/AnnotationData,
// RegionResponse and endpoint operation responses. No real tenant credentials.
const timestamp = '2026-10-30T00:00:00Z';
const organization = { id: 'org-example', name: 'Example', handle: 'example', plan: 'launch', created_at: timestamp, updated_at: timestamp, managed_by: 'console' };
const region = { region_id: 'aws-eu-central-1', name: 'Frankfurt', default: false, geo_lat: '50.11', geo_long: '8.68' };
const project = { id: 'project-example', org_id: 'org-example', name: 'Example', region_id: 'aws-eu-central-1', pg_version: 17,
  consumption_period_start: '2026-10-01T00:00:00Z', consumption_period_end: '2026-11-01T00:00:00Z', active_time_seconds: 0,
  compute_time_seconds: 0, written_data_bytes: 0, data_transfer_bytes: 0, data_storage_bytes_hour: 0, platform_id: 'aws',
  proxy_host: 'eu-central-1.aws.neon.tech', branch_logical_size_limit: 10000, branch_logical_size_limit_bytes: 10485760000,
  store_passwords: true, cpu_used_sec: 0, provisioner: 'k8s-neonvm', creation_source: 'api', history_retention_seconds: 21600,
  created_at: timestamp, updated_at: timestamp, owner_id: 'user-example' };
const branch = { id: 'br-preview', project_id: project.id, parent_id: 'br-main', name: 'Preview 17', current_state: 'ready', default: false, protected: false,
  state_changed_at: timestamp, creation_source: 'api', created_at: timestamp, updated_at: timestamp, cpu_used_sec: 0,
  active_time_seconds: 0, compute_time_seconds: 0, written_data_bytes: 0, data_transfer_bytes: 0 };
const mainBranch = { ...branch, id: 'br-main', default: true, parent_id: undefined };
const branchOperationId = '00000000-0000-4000-8000-000000000001';
const projectOperationId = '00000000-0000-4000-8000-000000000002';
const deleteOperationId = '00000000-0000-4000-8000-000000000003';
function nativeOperation(id: string, branchId = branch.id, action = 'create_branch') {
  return { id, project_id: project.id, branch_id: branchId, action, status: 'running', failures_count: 0,
    created_at: timestamp, updated_at: timestamp, total_duration_ms: 0 };
}
function endpoint(id: string, branchId: string) {
  return { id, branch_id: branchId, project_id: project.id, type: 'read_write', host: 'example', region_id: project.region_id,
    autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 0.25, current_state: 'active', pooler_enabled: true,
    pooler_mode: 'transaction', disabled: false, passwordless_access: false, creation_source: 'api', created_at: timestamp,
    updated_at: timestamp, settings: {}, proxy_host: project.proxy_host, suspend_timeout_seconds: 300, provisioner: 'k8s-neonvm' };
}

async function host(respond: (request: HttpRequest) => unknown | Promise<unknown>, failSave?: number,
  responseStatus?: (request: HttpRequest) => number) {
  const requests: HttpRequest[] = [];
  const saved: { id: string; value: string; audience: unknown }[] = [];
  const secrets: SecretsService = {
    async saveShared(id, input) {
      if (saved.length + 1 === failSave) throw new Error('constructed storage failure');
      saved.push({ id, value: new TextDecoder().decode(input.bytes), audience: input.audience });
      return { ref: `saved:${saved.length}`, resourceRevision: 1 };
    },
    async readSavedSecret() { throw new Error('Unexpected secret read'); },
    async get() { throw new Error('Unexpected secret read'); },
    async set() { throw new Error('Unexpected secret write'); },
    async delete() { throw new Error('Unexpected secret deletion'); },
    async status() { return { state: 'missing', revision: '0' }; },
  };
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    const value = await respond(request);
    return { status: responseStatus?.(request) ?? (request.method === 'POST' ? 201 : 200), body: new TextEncoder().encode(JSON.stringify(value)), headers: {} };
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, secrets } });
  const invoke = kit.invokeAction;
  return { kit, invoke, requests, saved };
}

function existingBranchHost(respond: Parameters<typeof host>[0], failSave?: number) {
  return host(request => {
    const path = `/api/v2/projects/${project.id}/branches/${mainBranch.id}`;
    if (request.method === 'GET' && new URL(request.url).pathname === path) return { branch: mainBranch };
    return respond(request);
  }, failSave);
}

describe('activated Neon managed data target', () => {
  it.each([true, false])('reads and saves only an exact provider-made preview branch (present: %s)', async present => {
    const path = `/api/v2/projects/${project.id}/branches`;
    const headRef = 'feature/preview';
    const native = { ...branch, name: `preview/${headRef}` };
    const managed = { ...native, id: 'br-managed' };
    const near = { ...native, id: 'br-near', name: `${native.name}-other` };
    const h = await host(request => {
      expect(request.method).toBe('GET');
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === path) {
        expect(searchParams.get('search')).toBe(native.name);
        return searchParams.has('cursor') ? { branches: present ? [native] : [] }
          : { branches: [near, managed], pagination: { next: 'next' } };
      }
      if (pathname === `${path}/${managed.id}`) {
        return { branch: managed, annotation: { object: { id: managed.id }, value: annotation } };
      }
      if (pathname === `${path}/${native.id}` && present) return { branch: native };
      if (pathname.endsWith('/connection_uri') && present) {
        expect(searchParams.get('branch_id')).toBe(native.id);
        return { uri: 'postgresql://owner:provider-preview-password@example/neondb' };
      }
      throw new Error(`Unexpected Neon path ${pathname}`);
    });
    try {
      const lookup = h.invoke('branches-list-read', { ...linked,
        providerNativePreview: { repository: correlation.repository, pullRequestNumber: 17, headRef } });
      if (!present) {
        await expect(lookup).rejects.toMatchObject({ code: 'deployment_preview_provider_branch_missing' });
        expect(h.saved).toHaveLength(0);
        return;
      }
      const { nativeBranch } = branchListResult.parse(await lookup);
      expect(nativeBranch?.providerEnvironment.selection.branchId).toBe(native.id);
      const outcome = await h.invoke('connections-save', { ...linked, ...nativeBranch, ...pair });
      expect(outcome).toMatchObject({ status: 'complete' });
      expect(JSON.stringify(outcome)).not.toContain('provider-preview-password');
      expect(h.saved).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('carries a missing account selection through project deletion', async () => {
    const refusal = new PluginError({ code: 'plugin_host_access_resource_not_selected',
      message: 'Choose a Connected Account for this purpose.' });
    const h = await host(() => { throw refusal; });
    try {
      await expect(h.kit.invokeAction('projects-delete', linked)).rejects.toMatchObject({ code: refusal.code, message: refusal.message });
      expect(h.requests.map(request => request.method)).toEqual(['DELETE']);
    } finally { await h.kit.dispose(); }
  });

  it.each([404, 200, 403, 503, 'timeout'] as const)('observes exact project absence without replaying deletion after HTTP %s', async status => {
    const h = await host(() => {
      if (status === 'timeout') throw new PluginError({ code: 'timeout', message: 'private token' });
      return status === 200 ? { project } : { message: 'constructed provider failure' };
    }, undefined, () => typeof status === 'number' ? status : 200);
    try {
      const outcome = h.kit.invokeAction('projects-observe', linked);
      if (status === 404) await expect(outcome).resolves.toMatchObject({ v: 1, state: 'succeeded', providerResourceAbsent: true });
      else await expect(outcome).rejects.toMatchObject({ code: 'outcome_unknown', ...(status === 200 ? {} : {
        data: { failureCause: status === 'timeout' ? { errorCode: 'timeout' } : { httpStatus: status } },
      }) });
      expect(h.requests.map(request => [request.method, request.url])).toEqual([
        ['GET', 'https://console.neon.tech/api/v2/projects/project-example'],
      ]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['deleted', 'already gone', 'lost response'] as const)('settles project deletion only after exact-resource absence: %s', async kind => {
    const h = await host(request => {
      if (request.method === 'DELETE' && kind === 'lost response') throw new TypeError('private provider response lost');
      return request.method === 'DELETE' ? { project } : { message: 'not found' };
    }, undefined, request => kind === 'already gone' || request.method === 'GET' ? 404 : 200);
    try {
      expect(await h.kit.invokeAction('projects-delete', linked)).toMatchObject({ v: 1, state: 'succeeded', providerResourceAbsent: true });
      expect(h.requests.map(request => [request.method, request.url])).toEqual(kind === 'already gone'
        ? [['DELETE', 'https://console.neon.tech/api/v2/projects/project-example']]
        : [['DELETE', 'https://console.neon.tech/api/v2/projects/project-example'], ['GET', 'https://console.neon.tech/api/v2/projects/project-example']]);
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['server failure', 'timeout', 'observation denied'] as const)('retains the project deletion cause when absence is unproven: %s', async kind => {
    const h = await host(request => {
      if (request.method === 'DELETE' && kind === 'timeout') throw new PluginError({ code: 'timeout', message: 'private token' });
      return request.method === 'GET' ? { project } : { project, privateToken: 'secret' };
    }, undefined, request => request.method === 'DELETE' && kind === 'server failure' ? 503
      : request.method === 'GET' && kind === 'observation denied' ? 403 : 200);
    try {
      await expect(h.kit.invokeAction('projects-delete', linked)).rejects.toMatchObject({ code: 'outcome_unknown', data: {
        failureCause: kind === 'server failure' ? { httpStatus: 503 } : kind === 'timeout' ? { errorCode: 'timeout' } : { httpStatus: 403 },
      } });
      expect(h.requests.map(request => request.method)).toEqual(['DELETE', 'GET']);
    } finally { await h.kit.dispose(); }
  });

  it('requires recorded project custody and refuses unknown display-name operands before project deletion', async () => {
    const h = await host(() => ({}));
    try {
      const { providerIdentity: _identity, ...missingIdentity } = linked;
      for (const input of [missingIdentity, { ...linked, projectId: 'Example' }]) {
        await expect(h.kit.invokeAction('projects-delete', input)).rejects.toBeDefined();
      }
      expect(h.requests).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['ui', 'agent'] as const)('reads project choices before Environment creation through %s', async surface => {
    const h = await host(request => request.url.includes('/organizations/') ? organization
      : request.url.includes('/regions?') ? { regions: [region] } : { projects: [project], pagination: {} });
    // COR3B-DATA-1115 captured this production draft without Environment coordinates.
    // The organization is the admitted selected-account default or the person's override.
    const draft = (localId: string) => {
      const { environmentId: _environment, expectedRevision: _revision, ...input } = preparation(localId);
      return { ...input, providerEnvironment: { kind: 'native', selection: {} } };
    };
    try {
      expect(await h.kit.invokeAction('provision-options-read', draft('provision-options-read'), { surface }))
        .toMatchObject({ providerAccountId: organization.id, regions: [{ id: region.region_id }] });
      expect(await h.kit.invokeAction('projects-list-read', draft('projects-list-read'), { surface }))
        .toMatchObject({ projects: [{ providerProjectId: project.id, providerAccountId: organization.id }] });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('admits selected preparation fields while refusing unknown fields and incomplete link custody', async () => {
    const h = await host(() => ({ branches: [] }));
    try {
      expect(await h.kit.invokeAction('branches-list-read', linked)).toMatchObject({ branches: [] });
      const requests = h.requests.length;
      await expect(h.kit.invokeAction('branches-list-read', { ...linked, unexpected: true }))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      const { providerIdentity: _identity, ...incomplete } = linked;
      await expect(h.kit.invokeAction('branches-list-read', incomplete))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      expect(h.requests).toHaveLength(requests);
    } finally { await h.kit.dispose(); }
  });

  it('offers provider-observed regions as create choices through the existing options Action', async () => {
    const h = await host(request => request.url.includes('/organizations/') ? organization : { regions: [region] });
    try {
      const resource = h.kit.registration('resources', 'input-options');
      expect(resource).toBeDefined();
      if (!resource) throw new Error('Missing input options');
      const context = createTestResourceInvocationContext({ context: { kind: 'global' },
        async readAction(ref, input, cancellation) { expect(input).toMatchObject({ credentialPrincipal: {
          purpose: { consumer: ref } } }); return { ok: true, result: await h.kit.invokeAction(ref.localId, input,
          { signal: cancellation?.signal, surface: 'plugin' }) }; } });
      expect(h.requests).toHaveLength(0);
      const { providerAccountId: _account, ...withoutAccount } = preparation('projects-provision');
      for (const fieldPath of ['regionId', 'projectId']) {
        await expect(resource.read({ ...context, query: { draftInput: withoutAccount, fieldPath } }))
          .rejects.toMatchObject({ code: 'missing_option_dependency', details: { requiredDraftPath: 'providerAccountId' } });
      }
      expect(h.requests).toHaveLength(0);
      const bytes = await resource.read({ ...context, query: { draftInput: preparation('projects-provision'), fieldPath: 'regionId' } });
      expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)))
        .toMatchObject({ options: [{ value: region.region_id, label: region.name }] });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });
  it('links a typed project when a project-scoped key cannot list projects', async () => {
    const projectUrl = `https://console.neon.tech/api/v2/projects/${project.id}`;
    const allowed = new Map([
      [projectUrl, { project }],
      [`${projectUrl}/branches`, { branches: [mainBranch], pagination: {} }],
      [`${projectUrl}/branches/${mainBranch.id}`, { branch: mainBranch }],
    ]);
    const h = await host(request => allowed.get(request.url) ?? { message: 'Project not found' },
      undefined, request => allowed.has(request.url) ? 200 : 404);
    try {
      const resource = h.kit.registration('resources', 'input-options');
      if (!resource) throw new Error('Missing input options');
      const context = createTestResourceInvocationContext({ context: { kind: 'global' },
        async readAction(ref, input, cancellation) { return { ok: true, result: await h.kit.invokeAction(ref.localId, input,
          { signal: cancellation?.signal, surface: 'plugin' }) }; } });
      const draft = preparation('projects-link');
      const read = (draftInput: Record<string, unknown>, fieldPath: string) => resource.read({ ...context, query: { draftInput, fieldPath } });
      await expect(read(draft, 'projectId')).rejects.toMatchObject({ code: 'provider_request_failed' });
      expect(h.requests.map(request => request.url)).toEqual(['https://console.neon.tech/api/v2/projects?org_id=org-example']);
      const typed = { ...draft, projectId: project.id };
      expect(JSON.parse(String(await read(typed, 'projectId')))).toEqual({ options: [{ value: project.id, label: project.name }] });
      expect(JSON.parse(String(await read(typed, 'branchId')))).toEqual({ options: [{ value: mainBranch.id, label: mainBranch.name }] });
      const selected = { ...typed, branchId: mainBranch.id };
      await expect(h.kit.invokeAction('projects-link', selected, { surface: 'ui' }))
        .resolves.toMatchObject({ status: 'configured', providerIdentity: { providerResourceId: project.id, providerEnvironment: mainBranch.id } });
      const wrong = { ...selected, projectId: 'another-project' };
      await expect(read(wrong, 'projectId')).rejects.toMatchObject({ code: 'provider_request_failed' });
      await expect(h.kit.invokeAction('projects-link', wrong, { surface: 'ui' }))
        .rejects.toMatchObject({ code: 'provider_request_failed' });
      expect(entry.manifest.contributes.actions?.find(action => action.id === 'projects-link')?.inputHints).toMatchObject({
        fields: expect.arrayContaining([expect.objectContaining({ path: 'projectId', widget: 'select', allowCustomValue: true })]),
      });
    } finally { await h.kit.dispose(); }
  });

  it('offers the selected project branches before linking without inventing an existing target link', async () => {
    const h = await host(request => request.url.includes('/branches') ? { branches: [mainBranch], pagination: {} } : { project });
    try {
      const resource = h.kit.registration('resources', 'input-options');
      expect(resource).toBeDefined();
      if (!resource) throw new Error('Missing input options');
      const context = createTestResourceInvocationContext({ context: { kind: 'global' },
        async readAction(ref, input, cancellation) { return { ok: true, result: await h.kit.invokeAction(ref.localId, input,
          { signal: cancellation?.signal, surface: 'plugin' }) }; } });
      await expect(resource.read({ ...context, query: { draftInput: preparation('projects-link'), fieldPath: 'branchId' } }))
        .rejects.toMatchObject({ code: 'missing_option_dependency', details: { requiredDraftPath: 'projectId' } });
      expect(h.requests).toHaveLength(0);
      const bytes = await resource.read({ ...context, query: { draftInput: { ...preparation('projects-link'), projectId: project.id }, fieldPath: 'branchId' } });
      expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)))
        .toMatchObject({ options: [{ value: 'br-main', label: mainBranch.name }] });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('starts the selected project and branch-page GETs in the same request wave', async () => {
    const projectPath = `https://console.neon.tech/api/v2/projects/${project.id}`;
    const branchPath = `${projectPath}/branches?cursor=page-two`;
    let releaseProject!: (response: { project: typeof project }) => void;
    const projectRead = new Promise<{ project: typeof project }>(resolve => { releaseProject = resolve; });
    const h = await host(request => {
      if (request.url === projectPath) return projectRead;
      if (request.url === branchPath) return { branches: [mainBranch], pagination: { next: 'page-three' } };
      throw new Error('Unexpected provider request');
    });
    const pending = h.kit.invokeAction('projects-list-read', {
      ...preparation('projects-list-read'), projectId: project.id, includeBranches: true, cursor: 'page-two',
    });
    try {
      await vi.waitFor(() => expect(h.requests.map(request => [request.method, request.url])).toEqual([
        ['GET', projectPath], ['GET', branchPath],
      ]));
      releaseProject({ project });
      await expect(pending).resolves.toMatchObject({ projects: [{ providerProjectId: project.id }],
        branches: [{ branchId: mainBranch.id }], nextCursor: 'page-three' });
    } finally {
      releaseProject({ project });
      await pending.catch(() => {});
      await h.kit.dispose();
    }
  });

  it('keeps the selected organization refusal when the branch read also fails', async () => {
    const h = await host(request => {
      if (request.url.endsWith('/branches')) throw new PluginError({ code: 'provider_request_failed' });
      return { project: { ...project, org_id: 'another-organization' } };
    });
    try {
      await expect(h.kit.invokeAction('projects-list-read', {
        ...preparation('projects-list-read'), projectId: project.id, includeBranches: true,
      })).rejects.toMatchObject({ code: 'deployment_conflict' });
    } finally { await h.kit.dispose(); }
  });

  it('contributes real data roles without inventing runtime deployment or query authority', async () => {
    const h = await host(() => ({}));
    try {
      expect(entry.manifest.contributes.deploymentTargets).toEqual([expect.objectContaining({ role: 'data', targetKind: 'neon',
        dataV1: expect.objectContaining({ projects: expect.objectContaining({ provision: 'projects-provision' }),
          branches: expect.objectContaining({ create: 'branches-create', delete: 'branches-delete' }),
          connectionSecret: expect.objectContaining({ save: 'connections-save' }) }) })]);
      expect(h.kit.registration('actions', 'connections-save')).toBeDefined();
      for (const id of Object.keys(dataActions)) expect(entry.manifest.contributes.actions?.find(action => action.id === id)?.surfaces)
        .toEqual(expect.arrayContaining(['ui', 'agent', 'mcp']));
      expect(h.kit.registration('connectedAccountDescriptors', 'neon')).toBeDefined();
      const target = entry.manifest.contributes.deploymentTargets?.[0];
      if (target?.role !== 'data') throw new Error('Missing Neon data target');
      expect(target.dataV1?.database?.engineId).toBe('postgresql');
      expect(h.kit.registration('deploymentTargets', target.id)).toBeDefined();
      expect(h.requests).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('prepares only the selected provider project and branch for the canonical host link writer', async () => {
    const h = await host(request => request.url.endsWith('/branches/br-main') ? { branch: mainBranch } : { project });
    try {
      const result = await h.kit.invokeAction('projects-link', { ...preparation('projects-link'), projectId: project.id, branchId: 'br-main' }, { surface: 'ui' });
      expect(result).not.toHaveProperty('providerResourceOrigin');
      expect(result)
        .toMatchObject({ status: 'configured', providerIdentity: { providerAccountId: project.org_id,
          providerResourceId: project.id, providerEnvironment: 'br-main' }, engine: 'postgres', serviceName: project.name });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('reads catalog Resources through the same qualified Action and makes zero idle provider requests', async () => {
    const h = await host(() => ({ projects: [project], unavailable_project_ids: [], pagination: {} }));
    try {
      const resource = h.kit.registration('resources', 'projects-list-resource');
      expect(resource).toBeDefined();
      if (!resource) throw new Error('Missing Neon project Resource');
      expect(h.requests).toHaveLength(0);
      const options = createTestResourceInvocationContext({ context: { kind: 'surface', mountInstanceKey: 'data-options', launchInput: preparation('projects-list-read') },
        async readAction(ref, input, options) {
          expect(ref).toEqual({ pluginId: entry.manifest.id, localId: 'projects-list-read' });
          return { ok: true, result: await h.invoke(ref.localId, input, { signal: options?.signal, surface: 'plugin' }) };
        } });
      expect(JSON.parse(String(await resource.read(options)))).toMatchObject({ projects: [{ providerProjectId: project.id }] });
      expect(h.requests).toHaveLength(1);
      const observation = await resource.observe?.(() => { throw new Error('Snapshot Resources have no provider push'); }, options);
      await observation?.dispose();
      expect(h.requests).toHaveLength(1);
      await expect(resource.read(createTestResourceInvocationContext())).rejects.toMatchObject({ code: 'deployment_unavailable' });
      expect(h.requests).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('saves the provider pooled and direct pair through exact reviewed secret ids and returns refs only', async () => {
    const h = await existingBranchHost(request => ({ uri: new URL(request.url).searchParams.get('pooled') === 'true'
      ? 'postgresql://owner:private-pool@example-pooler/neondb' : 'postgresql://owner:private-direct@example/neondb' }));
    try {
      const result = await h.kit.invokeAction('connections-save', { ...linked, ...pair });
      expect(result).toMatchObject({ status: 'complete', connections: {
        DATABASE_URL: { ref: 'saved:1', resourceRevision: 1 }, DIRECT_URL: { ref: 'saved:2', resourceRevision: 1 } } });
      expect(h.saved.map(item => item.id)).toEqual(['database', 'database']);
      expect(h.saved.every(item => JSON.stringify(item.audience) === JSON.stringify(pair.audience))).toBe(true);
      expect(h.requests.map(request => new URL(request.url).searchParams.get('pooled'))).toEqual([null, 'true', 'false']);
      expect(h.requests.every(request => request.credentialBinding?.kind === 'connectedAccountPurpose'
        && request.credentialBinding.purpose === 'deploy-manage' && !request.headers?.authorization)).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(/postgresql|private-pool|private-direct/u);
    } finally { await h.kit.dispose(); }
  });

  it('reads name-only preview choices from the exact linked parent for an agent', async () => {
    const path = `/api/v2/projects/${project.id}/branches/${mainBranch.id}`;
    const h = await host(request => {
      switch (new URL(request.url).pathname) {
        case path: return { branch: mainBranch };
        case `${path}/databases`: return { databases: [{ name: 'first', branch_id: mainBranch.id }, { name: 'second', branch_id: mainBranch.id }] };
        case `${path}/roles`: return { roles: [{ name: 'owner', branch_id: mainBranch.id, password: 'provider-only' },
          { name: 'app', branch_id: mainBranch.id }] };
        default: throw new Error('Expected only exact linked parent reads');
      }
    });
    try {
      const observed = await h.kit.invokeAction('branches-list-read', { ...linked, previewChoices: true }, { surface: 'agent' });
      expect(observed).toMatchObject({ previewParent: {
        parentBranchRef: { providerProjectId: project.id, branchId: mainBranch.id }, title: mainBranch.name,
        databases: ['first', 'second'], roles: ['owner', 'app'],
      } });
      expect(JSON.stringify(observed)).not.toContain('provider-only');
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each([404, 403])('distinguishes a missing preview parent from refused access (%s)', async status => {
    const path = `/api/v2/projects/${project.id}/branches/${mainBranch.id}`;
    const h = await host(request => {
      expect(new URL(request.url).pathname).toBe(path);
      return {};
    }, undefined, () => status);
    try {
      await expect(h.kit.invokeAction('branches-list-read', { ...linked, previewChoices: true }, { surface: 'agent' }))
        .rejects.toMatchObject(status === 404 ? { code: 'deployment_unavailable',
          data: { failureCause: { phase: 'deployment.neon.branch.preview_parent', httpStatus: 404 } } }
          : { code: 'deployment_platform_key_refused' });
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['database', 'role'] as const)('refuses a saved %s missing from the exact child before secret custody', async missing => {
    const path = `/api/v2/projects/${project.id}/branches/${branch.id}`;
    const h = await host(request => {
      switch (new URL(request.url).pathname) {
        case path: return { branch };
        case `${path}/endpoints`: return { endpoints: [endpoint('ep-preview', branch.id)] };
        case `${path}/databases`: return { databases: [{ name: missing === 'database' ? 'other' : pair.database,
          owner_name: pair.role, branch_id: branch.id }] };
        case `${path}/roles`: return { roles: [{ name: 'other', branch_id: branch.id }] };
        default: throw new Error('No URI is fetched for missing saved choices');
      }
    });
    try {
      const { endpointId: _endpointId, ...intent } = pair;
      await expect(h.kit.invokeAction('connections-save', { ...previewLink, ...intent })).rejects.toMatchObject({
        code: `neon_preview_${missing}_unavailable`,
      });
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it('retains a partial pair and reuses only refs for the same selected native resource', async () => {
    const first = await existingBranchHost(() => ({ uri: 'postgresql://owner:private@example/neondb' }), 2);
    let retained: JsonValue | null = null;
    try {
      retained = await first.kit.invokeAction('connections-save', { ...linked, ...pair });
      expect(retained).toMatchObject({ status: 'partial', connections: { DATABASE_URL: { ref: 'saved:1' } }, incomplete: ['DIRECT_URL'] });
    } finally { await first.kit.dispose(); }
    const h = await existingBranchHost(() => ({ uri: 'postgresql://owner:private@example/neondb' }));
    try {
      if (retained === null) throw new Error('Missing partial-save result');
      const previous = retained;
      const result = await h.kit.invokeAction('connections-save', { ...linked, ...pair, previous });
      expect(result).toMatchObject({ status: 'complete' });
      expect(h.saved.map(item => item.id)).toEqual(['database']);
      expect(h.requests).toHaveLength(2);
      await expect(h.kit.invokeAction('connections-save', { ...linked, ...pair, endpointId: 'ep-foreign', previous })).rejects.toMatchObject({ code: 'deployment_conflict' });
    } finally { await h.kit.dispose(); }
  });

  it.each(['unique', 'explicit', 'multiple databases', 'multiple endpoints', 'multiple roles', 'empty endpoint'] as const)(
    'resolves a branch Save before writing any secrets: %s', async mode => {
      const { database: _database, role: _role, endpointId: _endpoint, ...unselected } = pair;
      const database = { name: 'child_db', branch_id: branch.id };
      const branchPath = `/api/v2/projects/${project.id}/branches/${branch.id}`;
      const h = await host(request => {
        const url = new URL(request.url);
        if (url.pathname === branchPath) return { branch };
        if (url.pathname === `${branchPath}/endpoints`) return { endpoints: mode === 'empty endpoint' ? [] : [
          endpoint('ep-preview', branch.id),
          mode === 'multiple endpoints' ? endpoint('ep-other', branch.id) : { ...endpoint('ep-replica', branch.id), type: 'read_only' },
        ] };
        if (url.pathname === `${branchPath}/databases`) return { databases: mode === 'multiple databases'
          ? [database, { ...database, name: 'another' }] : [database] };
        if (url.pathname === `${branchPath}/roles`) return { roles: [
          { name: 'child_owner', branch_id: branch.id },
          ...(mode === 'multiple roles' ? [{ name: 'other', branch_id: branch.id }] : []),
        ] };
        expect(url.pathname).toBe(`/api/v2/projects/${project.id}/connection_uri`);
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ branch_id: branch.id,
          endpoint_id: mode === 'explicit' ? pair.endpointId : 'ep-preview',
          database_name: mode === 'explicit' ? pair.database : database.name,
          role_name: mode === 'explicit' ? pair.role : 'child_owner' });
        return { uri: 'postgresql://owner:fixture@example/child_db' };
      });
      try {
        const save = h.kit.invokeAction('connections-save', { ...previewLink, ...(mode === 'explicit' ? pair : unselected) });
        if (mode === 'unique' || mode === 'explicit') {
          await expect(save).resolves.toMatchObject({ status: 'complete', connections: { DATABASE_URL: { ref: 'saved:1' }, DIRECT_URL: { ref: 'saved:2' } } });
          expect(h.saved).toHaveLength(2);
          if (mode === 'explicit') expect(h.requests).toHaveLength(3);
        } else {
          const fact = mode === 'multiple databases' ? 'database' : mode === 'multiple roles' ? 'role' : 'endpoint';
          await expect(save).rejects.toMatchObject({ code: `neon_preview_${fact}_unavailable` });
          expect(h.saved).toEqual([]);
          expect(h.requests.some(request => new URL(request.url).pathname.endsWith('/connection_uri'))).toBe(false);
        }
      } finally { await h.kit.dispose(); }
    });

  it.each([
    { initialization: 'parent-schema', operationScope: 'branch' },
    { initialization: 'parent-data', operationScope: 'project' },
    { initialization: 'parent-data', operationScope: 'foreign branch' },
  ] as const)('saves only the reset child password for $initialization with a $operationScope operation', async ({ initialization, operationScope }) => {
    const child = endpoint('ep-preview', branch.id);
    const resetOperation = nativeOperation('00000000-0000-4000-8000-000000000004', branch.id, 'apply_config');
    const syncId = '00000000-0000-4000-8000-000000000005';
    const { branch_id: _branchId, ...syncOperation } = nativeOperation(syncId, branch.id, 'epc_sync');
    const sync = operationScope === 'foreign branch' ? { ...syncOperation, branch_id: mainBranch.id } : syncOperation;
    const expectsSync = operationScope !== 'branch';
    let annotationValue: unknown;
    let createFinished = false;
    let syncFinished = false;
    let resetFinished = false;
    const h = await host(request => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/branches')) {
        if (request.method === 'GET') return { branches: [] };
        const payload = JSON.parse(new TextDecoder().decode(request.body));
        annotationValue = payload.annotation_value;
        expect(payload).toEqual({
          branch: { name: branch.name, parent_id: 'br-main', init_source: initialization },
          endpoints: [{ type: 'read_write' }],
          annotation_value: { ...annotation, ...(initialization === 'parent-schema' ? { 'happier.sourceBranch': 'br-main' } : {}) },
        });
        return { branch, operations: [nativeOperation(branchOperationId), ...(expectsSync ? [syncOperation] : [])], endpoints: [child], connection_uris: [{
          connection_uri: 'postgresql://owner:copied-password@example/neondb',
          connection_parameters: { database: 'neondb', role: 'owner', host: 'example', pooler_host: 'pooler.example' },
        }] };
      }
      if (url.pathname.endsWith(`/operations/${branchOperationId}`)) {
        createFinished = true;
        return { operation: { ...nativeOperation(branchOperationId), status: 'finished' } };
      }
      if (url.pathname.endsWith(`/operations/${syncId}`)) {
        syncFinished = true;
        return { operation: { ...sync, status: 'finished' } };
      }
      if (url.pathname.endsWith(`/branches/${branch.id}`)) {
        if (request.method === 'DELETE') return { operations: [] };
        return { branch, annotation: { object: { type: 'branch', id: branch.id }, value: annotationValue } };
      }
      if (url.pathname.endsWith(`/branches/${branch.id}/roles/owner/reset_password`)) {
        expect(createFinished).toBe(true);
        expect(syncFinished).toBe(expectsSync);
        return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' }, operations: [resetOperation] };
      }
      if (url.pathname.endsWith(`/operations/${resetOperation.id}`)) {
        resetFinished = true;
        return { operation: { ...resetOperation, status: 'finished' } };
      }
      expect(url.pathname.endsWith('/connection_uri')).toBe(true);
      expect(url.searchParams.get('branch_id')).toBe(branch.id);
      expect(url.searchParams.get('endpoint_id')).toBe(child.id);
      return { uri: `postgresql://owner:${resetFinished ? 'child-password' : 'copied-password'}@example/neondb` };
    });
    try {
      const create = h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization });
      if (operationScope === 'foreign branch') {
        await expect(create).rejects.toMatchObject({ code: 'deployment_conflict' });
        expect(h.saved).toHaveLength(0);
        expect(h.requests.some(request => request.url.endsWith('/reset_password'))).toBe(false);
        expect(h.requests.some(request => request.method === 'DELETE')).toBe(true);
        return;
      }
      const result = await create;
      if (expectsSync) {
        await expect(h.kit.invokeAction('branches-list-read', { ...previewLink, branchId: branch.id, operationIds: [syncId] }))
          .rejects.toMatchObject({ code: 'deployment_conflict' });
      }
      expect(h.saved.map(item => new URL(item.value).password)).toEqual(['child-password', 'child-password']);
      expect(result).toMatchObject({ status: 'provisioned', branchId: branch.id, connectionSave: { status: 'complete' } });
      expect(JSON.stringify(result)).not.toMatch(/copied-password|child-password|postgresql/u);
    } finally { await h.kit.dispose(); }
  });

  it('saves the created child while ignoring the parent compute operation returned by schema-copy Create', async () => {
    // Neon v2 schema-copy Create on 2026-12-17 returned the child's operations,
    // the parent's start_compute and two project-level epc_sync operations.
    const child = { ...branch, current_state: 'init' };
    const childEndpoint = endpoint('ep-preview', child.id);
    const operationId = (index: number) => `00000000-0000-4000-8000-00000000001${index}`;
    const childActions = ['create_branch', 'timeline_update_protected_config', 'start_compute',
      'apply_schema_from_branch', 'sync_dbs_and_roles_from_compute'];
    const childOperations = childActions.map((action, index) => ({
      ...nativeOperation(operationId(index), child.id, action), status: index === 0 ? 'running' : 'scheduling',
    }));
    const parentCompute = { ...nativeOperation(operationId(5), mainBranch.id, 'start_compute'),
      endpoint_id: 'ep-main', status: 'scheduling' };
    const projectOperations = [6, 7].map(index => {
      const { branch_id: _branchId, ...operation } = nativeOperation(operationId(index), child.id, 'epc_sync');
      return { ...operation, status: 'scheduling' };
    });
    const relevant = [...childOperations, ...projectOperations];
    const reply = [...childOperations.slice(0, 3), parentCompute, ...childOperations.slice(3), ...projectOperations];
    const settled = new Set<string>();
    let annotationValue: unknown;
    const h = await host(request => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname.endsWith('/branches')) {
        if (request.method === 'GET') return { branches: [] };
        annotationValue = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
        return { branch: child, operations: reply, endpoints: [childEndpoint] };
      }
      if (pathname.endsWith(`/branches/${child.id}`)) {
        if (request.method === 'DELETE') return { operations: [] };
        return { branch: child, annotation: { object: { id: child.id }, value: annotationValue } };
      }
      const operation = reply.find(row => pathname.endsWith(`/operations/${row.id}`));
      if (operation) {
        settled.add(operation.id);
        return { operation: { ...operation, status: 'finished' } };
      }
      if (pathname.endsWith(`/branches/${child.id}/roles/owner/reset_password`)) {
        expect(settled).toEqual(new Set(relevant.map(row => row.id)));
        return { role: { branch_id: child.id, name: 'owner', password: 'child-password' }, operations: [] };
      }
      expect(pathname.endsWith('/connection_uri')).toBe(true);
      expect(searchParams.get('branch_id')).toBe(child.id);
      return { uri: 'postgresql://owner:child-password@example/child_db' };
    });
    try {
      await expect(h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: child.name, correlation,
        initialization: 'parent-schema' })).resolves.toMatchObject({ status: 'provisioned', branchId: child.id, ready: false,
        operationIds: relevant.map(row => row.id), connectionSave: { status: 'complete' } });
      expect(h.saved.map(item => new URL(item.value).password)).toEqual(['child-password', 'child-password']);
      expect(h.requests.some(request => request.method === 'DELETE')).toBe(false);
    } finally { await h.kit.dispose(); }
  });

  it('refuses separate Save after branch Create without storing a copied password', async () => {
    const branchCollection = `/api/v2/projects/${project.id}/branches`;
    const endpointId = 'ep-preview';
    const recreated = { ...branch, id: 'br-recreated' };
    const parentPassword = 'copied-parent-password';
    const childPassword = 'new-child-only-password';
    let activeBranch: typeof branch | undefined;
    let recordedAnnotation: Record<string, unknown> | undefined;
    let didDelete = false;
    let didReset = false;
    const h = await host(request => {
      const { pathname, searchParams } = new URL(request.url);
      if (request.method === 'GET' && pathname === branchCollection) {
        return { branches: activeBranch ? [activeBranch] : [], annotations: {} };
      }
      if (request.method === 'POST' && pathname === branchCollection) {
        if (activeBranch) throw new Error('The previous branch still exists');
        activeBranch = didDelete ? recreated : branch;
        recordedAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
        return { branch: activeBranch, endpoints: [endpoint(endpointId, activeBranch.id)] };
      }
      if (request.method === 'GET' && activeBranch && pathname === `${branchCollection}/${activeBranch.id}`) {
        return { branch: activeBranch, annotation: { object: { type: 'console/branch', id: activeBranch.id }, value: recordedAnnotation } };
      }
      if (request.method === 'DELETE' && activeBranch?.id === branch.id && pathname === `${branchCollection}/${branch.id}`) {
        activeBranch = undefined;
        didDelete = true;
        return {};
      }
      if (request.method === 'POST' && activeBranch?.id === recreated.id && pathname === `${branchCollection}/${recreated.id}/roles/owner/reset_password`) {
        didReset = true;
        return { role: { branch_id: recreated.id, name: 'owner', password: childPassword } };
      }
      if (request.method === 'GET' && pathname === `/api/v2/projects/${project.id}/connection_uri`) {
        expect(searchParams.get('branch_id')).toBe(activeBranch?.id);
        return { uri: `postgresql://owner:${didReset ? childPassword : parentPassword}@example/neondb` };
      }
      throw new Error('Unexpected Neon request');
    });
    try {
      const create = { ...linked, name: branch.name, correlation, initialization: 'parent-data' };
      const created = mutationResult.parse(await h.kit.invokeAction('branches-create', create));
      expect(created).toMatchObject({ status: 'provisioned', branchId: branch.id });
      expect(h.saved).toHaveLength(0);
      if (!created.providerIdentity || !created.providerEnvironment) throw new Error('Create did not return branch coordinates');
      const selectedBranch = { ...previewLink, providerIdentity: created.providerIdentity, providerEnvironment: created.providerEnvironment };
      const refusal = await h.kit.invokeAction('connections-save', { ...selectedBranch, ...pair, endpointId })
        .then(() => null, error => error);
      expect(h.saved.length, 'a separate Save wrote copied connection material').toBe(0);
      expect(refusal).toMatchObject({ code: 'neon_preview_connection_requires_create_save', details: {
        remedy: expect.stringMatching(/^use the connection saved during Create\..*preview branch.*no data.*delete.*preview branch.*create.*Save/isu),
      } });
      expect(h.requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
        ['POST', branchCollection], ['GET', `${branchCollection}/${branch.id}`],
      ]);
      await expect(h.kit.invokeAction('branches-delete', { ...selectedBranch, branchId: branch.id, correlation }))
        .resolves.toMatchObject({ status: 'deleted', branchId: branch.id });
      await expect(h.kit.invokeAction('branches-create', { ...create, ...createdSaveIntent }))
        .resolves.toMatchObject({ status: 'provisioned', branchId: recreated.id, connectionSave: { status: 'complete' } });
      expect(h.saved.map(item => {
        const password = new URL(item.value).password;
        return password === childPassword;
      })).toEqual([true, true]);
    } finally { await h.kit.dispose(); }
  });

  it('recovers a schema-initialized branch after a lost create response using its exact saved source', async () => {
    const parentBranchRef = { providerProjectId: project.id, branchId: 'saved-parent' };
    const schemaCopy = { ...branch, parent_id: undefined, init_source: 'parent-schema' };
    let writtenAnnotation: Record<string, string> = {};
    const h = await host(request => {
      if (request.method === 'POST') {
        writtenAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
        throw new Error('response lost');
      }
      const wrongSource = { ...schemaCopy, id: 'br-other-source' };
      const notProven = { ...schemaCopy, id: 'br-unknown-source' };
      const wrongMode = { ...schemaCopy, id: 'br-other-mode', init_source: 'parent-data' };
      return { branches: [schemaCopy, wrongSource, notProven, wrongMode], pagination: {}, annotations: {
        [schemaCopy.id]: { object: { type: 'branch', id: schemaCopy.id }, value: writtenAnnotation },
        [wrongSource.id]: { object: { type: 'branch', id: wrongSource.id }, value: { ...annotation, 'happier.sourceBranch': 'different' } },
        [notProven.id]: { object: { type: 'branch', id: notProven.id }, value: annotation },
        [wrongMode.id]: { object: { type: 'branch', id: wrongMode.id }, value: writtenAnnotation },
      } };
    });
    try {
      expect(await h.kit.invokeAction('branches-create', { ...linked, name: branch.name, correlation, initialization: 'parent-schema', parentBranchRef }))
        .toMatchObject({ status: 'provisioned', branchId: schemaCopy.id, recovered: true });
      expect(h.requests.map(request => request.method)).toEqual(['POST', 'GET']);
    } finally { await h.kit.dispose(); }
  });

  it('saves the granted connection pair for an ordinary Workflow branch', async () => {
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/reset_password')) return { role: { branch_id: branch.id, name: 'owner', password: 'workflow-password' } };
      if (path.endsWith('/connection_uri')) return { uri: 'postgresql://owner:workflow-password@example/neondb' };
      if (request.method === 'POST') return { branch, endpoints: [endpoint('ep-preview', branch.id)] };
      return { branches: [], annotations: {} };
    });
    try {
      const input = { ...linked, ...createdSaveIntent, audience: pair.audience, name: branch.name,
        correlation: { runId: 'workflow-run', invocationId: 'creation' }, initialization: 'parent-schema' };
      const result = await h.kit.invokeAction('branches-create', input);
      expect(result).toMatchObject({ status: 'provisioned', connectionSave: { status: 'complete' } });
      expect(result).not.toHaveProperty('environmentBindings');
      expect(h.saved.map(item => item.audience)).toEqual([pair.audience, pair.audience]);
    } finally { await h.kit.dispose(); }
  });

  it('saves a reset password after recovering an unacknowledged branch from the same Create', async () => {
    const child = endpoint('ep-preview', branch.id);
    const ready = { ...branch, current_state: 'ready', pending_state: undefined };
    let createdAnnotation: unknown;
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/branches') && request.method === 'POST') {
        createdAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
        throw new Error('response lost');
      }
      if (path.endsWith('/branches')) return { branches: createdAnnotation ? [ready] : [], annotations: {
        [branch.id]: { object: { type: 'branch', id: branch.id }, value: createdAnnotation },
      } };
      if (path.endsWith(`/branches/${branch.id}/endpoints`)) return { endpoints: [child] };
      if (path.endsWith(`/branches/${branch.id}/roles/owner/reset_password`)) {
        return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' } };
      }
      expect(path.endsWith('/connection_uri')).toBe(true);
      return { uri: 'postgresql://owner:child-password@example/neondb' };
    });
    try {
      const input = { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization: 'parent-schema' };
      expect(await h.kit.invokeAction('branches-create', input))
        .toMatchObject({ status: 'provisioned', branchId: branch.id, recovered: true, connectionSave: { status: 'complete' } });
      expect(h.saved.map(item => new URL(item.value).password)).toEqual(['child-password', 'child-password']);
      expect(await h.kit.invokeAction('branches-create', { ...input, recover: true }))
        .toMatchObject({ status: 'provisioned', branchId: branch.id, recovered: true });
      expect(h.requests.filter(item => item.method === 'POST')).toHaveLength(2);
      expect(h.saved).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('refuses a second Create with the same name without touching the existing branch', async () => {
    let createdAnnotation: unknown;
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/branches') && request.method === 'POST') {
        expect(createdAnnotation).toBeUndefined();
        createdAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
        return { branch, endpoints: [endpoint('ep-preview', branch.id)] };
      }
      if (path.endsWith('/branches')) return { branches: createdAnnotation ? [branch] : [], annotations: {
        [branch.id]: { object: { type: 'branch', id: branch.id }, value: createdAnnotation },
      } };
      if (path.endsWith(`/branches/${branch.id}/roles/owner/reset_password`)) {
        return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' } };
      }
      expect(path.endsWith('/connection_uri')).toBe(true);
      return { uri: 'postgresql://owner:child-password@example/neondb' };
    });
    try {
      const input = { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization: 'parent-schema' };
      await expect(h.kit.invokeAction('branches-create', input)).resolves.toMatchObject({ connectionSave: { status: 'complete' } });
      await expect(h.kit.invokeAction('branches-create', input)).rejects.toMatchObject({ code: 'deployment_conflict' });
      expect(h.requests.filter(request => request.method !== 'GET').map(request => new URL(request.url).pathname))
        .toEqual([`/api/v2/projects/${project.id}/branches`, `/api/v2/projects/${project.id}/branches/${branch.id}/roles/owner/reset_password`]);
      expect(h.saved).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('creates a schema-only preview without requesting connection custody', async () => {
    const h = await host(() => ({ branch, operations: [], roles: [{ name: 'owner', password: 'one-time-private' }],
      connection_uris: [{ connection_uri: 'postgresql://owner:one-time-private@example/neondb' }] }));
    try {
      const result = await h.kit.invokeAction('branches-create', { ...linked, name: branch.name, correlation, initialization: 'parent-schema' });
      expect(result).toMatchObject({ status: 'provisioned', branchId: branch.id, correlation });
      expect(h.saved).toEqual([]);
      expect(h.requests.map(request => request.method)).toEqual(['POST']);
      expect(JSON.stringify(result)).not.toMatch(/one-time-private|postgresql|connectionSave|rolePassword/u);
    } finally { await h.kit.dispose(); }
  });

  it('creates from the saved native parent instead of the current linked branch', async () => {
    const parentBranchRef = { providerProjectId: 'saved-project', branchId: 'saved-parent' };
    const h = await host(() => ({ branch: { ...branch, project_id: parentBranchRef.providerProjectId, parent_id: parentBranchRef.branchId }, operations: [] }));
    try {
      const result = await h.kit.invokeAction('branches-create', { ...linked, name: branch.name, correlation, initialization: 'parent-schema', parentBranchRef });
      expect(result).toMatchObject({ status: 'provisioned', providerIdentity: { providerResourceId: 'saved-project', providerEnvironment: branch.id } });
      const request = h.requests.find(value => value.method === 'POST')!;
      expect(request.url).toBe('https://console.neon.tech/api/v2/projects/saved-project/branches');
      expect(JSON.parse(new TextDecoder().decode(request.body))).toMatchObject({ branch: { parent_id: 'saved-parent' } });
    } finally { await h.kit.dispose(); }
  });

  it('recovers only the branch correlated to the saved native parent', async () => {
    const parentBranchRef = { providerProjectId: 'saved-project', branchId: 'saved-parent' };
    const savedBranch = { ...branch, project_id: parentBranchRef.providerProjectId, parent_id: parentBranchRef.branchId };
    const h = await host(() => ({ branches: [savedBranch, { ...savedBranch, id: 'wrong-parent-child', parent_id: 'br-main' }],
      annotations: Object.fromEntries([branch.id, 'wrong-parent-child'].map(id => [id, { object: { type: 'branch', id }, value: annotation }])), pagination: {} }));
    try {
      expect(await h.kit.invokeAction('branches-create', { ...linked, name: branch.name, correlation, initialization: 'parent-schema', parentBranchRef, recover: true }))
        .toMatchObject({ status: 'provisioned', branchId: branch.id, recovered: true });
      expect(h.requests[0]?.url).toContain('/projects/saved-project/branches?');
    } finally { await h.kit.dispose(); }
  });

  const { labels: _labels, ...saveWithoutLabels } = createdSaveIntent;
  const incompleteCreationCustody: Record<string, JsonValue>[] = [
    { database: 'neondb' }, { id: 'database', purpose: 'data.connection' }, saveWithoutLabels,
  ];
  it.each(incompleteCreationCustody)(
    'refuses incomplete creation custody before contacting Neon (%j)', async partial => {
      const h = await host(() => ({ branch }));
      try {
        await expect(h.kit.invokeAction('branches-create', { ...linked, ...partial, name: branch.name, correlation, initialization: 'parent-schema' }))
          .rejects.toBeDefined();
        expect(h.requests).toEqual([]);
        expect(h.saved).toEqual([]);
      } finally { await h.kit.dispose(); }
    });

  it.each(['default', 'protected', 'foreign branch', 'foreign correlation'] as const)('refuses teardown of %s before DELETE', async kind => {
    const h = await host(() => ({ branch: { ...branch, ...(kind === 'foreign branch' ? { id: 'branch-foreign' }
      : kind === 'default' || kind === 'protected' ? { [kind]: true } : {}) },
      annotation: { object: { type: 'branch', id: branch.id }, value: { ...annotation,
        ...(kind === 'foreign correlation' ? { 'happier.pullRequest': '18' } : {}) } } }));
    try {
      await expect(h.kit.invokeAction('branches-delete', { ...previewLink, branchId: branch.id, correlation })).rejects.toMatchObject({ code: 'deployment_conflict' });
      expect(h.requests.every(item => item.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('removes each Run branch independently and refuses the earlier Environment branch', async () => {
    const source = { ...branch, id: 'br-main' };
    const branches = new Map([[source.id, { branch: source,
      annotation: { object: { type: 'branch', id: source.id }, value: { 'happier.environment': 'environment' } } }]]);
    const h = await host(request => {
      const id = new URL(request.url).pathname.split('/').at(-1)!;
      if (request.method === 'POST') {
        const payload = JSON.parse(new TextDecoder().decode(request.body));
        expect(payload.branch.parent_id).toBe(source.id);
        const child = { ...branch, id: `br-${payload.branch.name}`, name: payload.branch.name };
        branches.set(child.id, { branch: child, annotation: {
          object: { type: 'branch', id: child.id }, value: payload.annotation_value,
        } });
        return { branch: child, operations: [] };
      }
      if (request.method === 'DELETE') {
        branches.delete(id);
        return { operations: [] };
      }
      return branches.get(id) ?? { message: 'not found' };
    }, undefined, request => request.method === 'GET' && !branches.has(new URL(request.url).pathname.split('/').at(-1)!) ? 404 : 200);
    try {
      const runs = ['run-a', 'run-b'].map(runId => ({ runId, invocationId: 'creation' }));
      const created = await Promise.all(runs.map(async correlation => mutationResult.parse(await h.kit.invokeAction('branches-create', {
        ...linked, correlation: { runId: correlation.runId }, initialization: 'parent-schema', name: correlation.runId,
      }))));
      const [a, b] = created.map(({ branchId, providerIdentity, providerEnvironment }, index) => {
        if (!branchId || !providerIdentity || !providerEnvironment) throw new Error('Created branch selection is missing');
        return { ...linked, correlation: runs[index]!, branchId, providerIdentity, providerEnvironment };
      });
      if (!a || !b) throw new Error('Both Runs must create a branch');
      expect(a.branchId).toBe('br-run-a');
      expect(b.branchId).toBe('br-run-b');
      await expect(h.kit.invokeAction('branches-delete', { ...b, correlation: runs[0]! }))
        .rejects.toMatchObject({ code: 'deployment_conflict' });
      await expect(h.kit.invokeAction('branches-delete', { ...linked, correlation: runs[0]! }))
        .rejects.toMatchObject({ code: 'deployment_conflict' });
      await expect(Promise.all([a, b].map(input => h.kit.invokeAction('branches-delete', input)))).resolves.toEqual([
        expect.objectContaining({ status: 'deleted', branchId: 'br-run-a' }),
        expect.objectContaining({ status: 'deleted', branchId: 'br-run-b' }),
      ]);
      await expect(h.kit.invokeAction('branches-delete', a)).resolves.toMatchObject({ status: 'deleted', branchId: 'br-run-a' });
      expect([...branches.keys()]).toEqual([source.id]);
      expect(h.requests.filter(request => request.method === 'DELETE').map(request => request.url.split('/').at(-1)).sort())
        .toEqual(['br-run-a', 'br-run-b']);
    } finally { await h.kit.dispose(); }
  });

  it('deletes only the exact owned preview and waits until provider delete operations finish', async () => {
    const h = await host(request => {
      const url = new URL(request.url);
      if (request.method === 'DELETE') {
        return { branch, operations: [
          nativeOperation(deleteOperationId, branch.id, 'delete_timeline'),
          { ...nativeOperation('op-schedule', branch.id, 'delete_timeline'), status: 'scheduling' },
        ] };
      }
      if (url.pathname.endsWith(`/operations/${deleteOperationId}`)) {
        return { operation: { ...nativeOperation(deleteOperationId, branch.id, 'delete_timeline'), status: 'finished' } };
      }
      if (url.pathname.endsWith('/operations/op-schedule')) {
        return { operation: { ...nativeOperation('op-schedule', branch.id, 'delete_timeline'), status: 'finished' } };
      }
      return { branch, annotation: { object: { type: 'console/branch', id: branch.id }, value: annotation } };
    });
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...previewLink, branchId: branch.id, correlation }))
        .toMatchObject({ status: 'deleted', branchId: branch.id, ready: true, operationIds: [deleteOperationId, 'op-schedule'] });
      expect(h.requests.filter(request => request.method === 'DELETE').map(request => request.url))
        .toEqual(['https://console.neon.tech/api/v2/projects/project-example/branches/br-preview']);
    } finally { await h.kit.dispose(); }
  });

  it('settles idempotently as deleted when GET before DELETE returns 404, while refusing mismatched branchId before GET', async () => {
    const h = await host(() => ({ message: 'not found' }), undefined, () => 404);
    try {
      await expect(h.kit.invokeAction('branches-delete', { ...previewLink, branchId: 'br-other', correlation }))
        .rejects.toMatchObject({ code: 'deployment_conflict' });
      expect(h.requests).toEqual([]);
      expect(await h.kit.invokeAction('branches-delete', { ...previewLink, branchId: branch.id, correlation }))
        .toEqual({ status: 'deleted', providerProjectId: project.id, branchId: branch.id, ready: true, operationIds: [] });
      expect(h.requests.map(request => request.method)).toEqual(['GET']);
    } finally { await h.kit.dispose(); }
  });

  it('re-observes the exact branch after a lost DELETE without replaying the mutation', async () => {
    let deleted = false;
    const h = await host(request => {
      if (request.method === 'DELETE') { deleted = true; throw new Error('Delete response lost'); }
      return deleted ? {} : { branch, annotation: { object: { type: 'console/branch', id: branch.id }, value: annotation } };
    }, undefined, () => deleted ? 404 : 200);
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...previewLink, branchId: branch.id, correlation }))
        .toMatchObject({ status: 'deleted', providerProjectId: project.id, branchId: branch.id, ready: true });
      expect(h.requests.map(request => request.method)).toEqual(['GET', 'DELETE', 'GET']);
    } finally { await h.kit.dispose(); }
  });

  it('re-observes successful DELETE with malformed operation metadata instead of reporting definite failure', async () => {
    let deleted = false;
    const h = await host(request => {
      if (request.method === 'DELETE') {
        deleted = true;
        return { branch, operations: [{ ...nativeOperation(deleteOperationId, branch.id, 'delete_timeline'), status: 42 }] };
      }
      return deleted ? {} : { branch, annotation: { object: { type: 'branch', id: branch.id }, value: annotation } };
    }, undefined, request => request.method === 'GET' && deleted ? 404 : 200);
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...previewLink, branchId: branch.id, correlation }))
        .toMatchObject({ status: 'deleted', providerProjectId: project.id, branchId: branch.id });
      expect(h.requests.filter(request => request.method === 'DELETE')).toHaveLength(1);
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(2);
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it.each([
    { resetStatus: 403, deleteStatus: 200, code: 'deployment_platform_key_refused' },
    { resetStatus: 500, deleteStatus: 403, code: 'outcome_unknown' },
    { resetStatus: 200, deleteStatus: 200, code: 'neon_branch_reset_password_unconfirmed' },
  ])('does not save when child password preparation fails ($code)', async ({ resetStatus, deleteStatus, code }) => {
    const child = endpoint('ep-preview', branch.id);
    const reset = `/branches/${branch.id}/roles/owner/reset_password`;
    let createdAnnotation: unknown;
    const h = await host(request => {
      const url = new URL(request.url);
      if (url.pathname.endsWith(reset)) return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' } };
      if (url.pathname.endsWith('/connection_uri')) {
        const password = url.searchParams.get('pooled') === 'true' ? 'child-password' : 'copied-password';
        return { uri: `postgresql://owner:${password}@example/neondb` };
      }
      if (url.pathname.endsWith(`/branches/${branch.id}`)) {
        return { branch, annotation: { object: { type: 'branch', id: branch.id }, value: createdAnnotation } };
      }
      if (request.method === 'GET') return { branches: [] };
      createdAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
      return { branch, endpoints: [child], connection_uris: [
        { connection_uri: 'postgresql://owner:copied-password@example/neondb', connection_parameters: {
          database: 'neondb', role: 'owner', host: 'example', pooler_host: 'pooler.example' } },
      ] };
    }, undefined, request => request.url.endsWith(reset) ? resetStatus : request.method === 'DELETE' ? deleteStatus : 200);
    try {
      await expect(h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization: 'parent-schema' }))
        .rejects.toMatchObject({ code, ...(resetStatus >= 400 ? { details: { httpStatus: resetStatus,
          ...(deleteStatus >= 400 ? { remedy: expect.stringMatching(new RegExp(`${branch.id}.*deployment_platform_key_refused.*delete this branch at Neon`)) } : {}),
        } } : {}) });
      expect(h.saved).toEqual([]);
      expect(h.requests.filter(request => request.method === 'DELETE').map(request => new URL(request.url).pathname))
        .toEqual([`/api/v2/projects/${project.id}/branches/${branch.id}`]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['cancelled', 'failed'] as const)('saves nothing when the child password operation is %s', async mode => {
    const controller = new AbortController();
    const resetOperation = nativeOperation('00000000-0000-4000-8000-000000000004', branch.id, 'apply_config');
    let createdAnnotation: unknown;
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith(`/operations/${resetOperation.id}`)) {
        if (mode === 'cancelled') controller.abort();
        return { operation: { ...resetOperation, status: mode === 'failed' ? 'failed' : 'running' } };
      }
      if (path.endsWith(`/branches/${branch.id}/roles/owner/reset_password`)) {
        return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' }, operations: [resetOperation] };
      }
      if (path.endsWith(`/branches/${branch.id}`)) {
        return { branch, annotation: { object: { type: 'branch', id: branch.id }, value: createdAnnotation } };
      }
      expect(path.endsWith('/branches')).toBe(true);
      if (request.method === 'GET') return { branches: [] };
      createdAnnotation = JSON.parse(new TextDecoder().decode(request.body)).annotation_value;
      return { branch, endpoints: [endpoint('ep-preview', branch.id)] };
    });
    try {
      await expect(h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization: 'parent-schema' },
        { signal: controller.signal })).rejects.toMatchObject({ code: mode === 'failed' ? 'neon_branch_operation_failed' : 'cancelled' });
      expect(h.saved).toEqual([]);
      expect(h.requests.some(request => request.url.includes('/connection_uri'))).toBe(false);
      expect(h.requests.filter(request => request.method === 'DELETE')).toHaveLength(mode === 'failed' ? 1 : 0);
    } finally { await h.kit.dispose(); }
  });

  it('retains the saved child ref when custody fails after both passwords were verified', async () => {
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/reset_password')) return { role: { branch_id: branch.id, name: 'owner', password: 'child-password' } };
      if (request.method === 'POST') return { branch, endpoints: [endpoint('ep-preview', branch.id)] };
      if (path.endsWith('/branches')) return { branches: [] };
      return { uri: 'postgresql://owner:child-password@example/neondb' };
    }, 2);
    try {
      expect(await h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: branch.name, correlation, initialization: 'parent-schema' }))
        .toMatchObject({ status: 'provisioned', branchId: branch.id,
          connectionSave: { status: 'partial', connections: { DATABASE_URL: { ref: 'saved:1' } }, incomplete: ['DIRECT_URL'] } });
      expect(h.saved.map(item => new URL(item.value).password)).toEqual(['child-password']);
      expect(h.requests.some(request => request.method === 'DELETE')).toBe(false);
    } finally { await h.kit.dispose(); }
  });

  it('projects only one selected organization page and provider-derived plan and region facts', async () => {
    const h = await host(request => request.url.includes('/regions') ? { regions: [region] }
      : request.url.includes('/organizations/') ? organization
      : { projects: [project], unavailable_project_ids: ['inaccessible'], pagination: { cursor: 'next-page' } });
    try {
      expect(await h.kit.invokeAction('projects-list-read', { ...preparation('projects-list-read'), cursor: 'page' })).toMatchObject({ projects: [{ providerProjectId: project.id }], nextCursor: 'next-page', unavailableProjectIds: ['inaccessible'] });
      expect(h.requests).toHaveLength(1);
      expect(new URL(h.requests[0]!.url).searchParams.get('org_id')).toBe('org-example');
      expect(await h.kit.invokeAction('provision-options-read', preparation('provision-options-read'))).toMatchObject({ regions: [{ id: 'aws-eu-central-1', title: 'Frankfurt' }], plan: 'launch', price: 'unknown' });
    } finally { await h.kit.dispose(); }
  });

  it('ends project listing when Neon echoes the terminal cursor on an empty page', async () => {
    const h = await host(request => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      return { projects: cursor ? [] : [project], pagination: { cursor: 'next-page' } };
    });
    try {
      const input = preparation('projects-list-read');
      expect(await h.kit.invokeAction('projects-list-read', input)).toMatchObject({
        projects: [{ providerProjectId: project.id }], nextCursor: 'next-page',
      });
      const last = await h.kit.invokeAction('projects-list-read', { ...input, cursor: 'next-page' });
      expect(last).toMatchObject({ projects: [] });
      expect(last).not.toHaveProperty('nextCursor');
    } finally { await h.kit.dispose(); }
  });

  it('completes a partial connection Save on a project-created main branch', async () => {
    const projectPath = `/api/v2/projects/${project.id}`;
    const branchPath = `${projectPath}/branches/${mainBranch.id}`;
    let recordedAnnotation: Record<string, unknown> | undefined;
    const h = await host(request => {
      const { pathname, searchParams } = new URL(request.url);
      if (request.method === 'POST' && pathname === '/api/v2/projects') {
        recordedAnnotation = JSON.parse(new TextDecoder().decode(request.body)).project.branch.annotations;
        return { project, branch: mainBranch,
          roles: [{ branch_id: mainBranch.id, name: 'owner', password: 'created-private', created_at: timestamp, updated_at: timestamp }],
          databases: [{ name: 'neondb', owner_name: 'owner', branch_id: mainBranch.id, created_at: timestamp, updated_at: timestamp }],
          endpoints: [endpoint(pair.endpointId, mainBranch.id)], operations: [nativeOperation(projectOperationId, mainBranch.id)],
          connection_uris: [{ connection_uri: 'postgresql://owner:created-private@example/neondb',
            connection_parameters: { database: 'neondb', role: 'owner', password: 'created-private', host: 'example' } }] };
      }
      if (request.method === 'GET' && pathname === branchPath && recordedAnnotation) {
        return { branch: mainBranch, annotation: { object: { type: 'console/branch', id: mainBranch.id }, value: recordedAnnotation } };
      }
      if (request.method === 'GET' && pathname === `${projectPath}/connection_uri`) {
        expect(searchParams.get('branch_id')).toBe(mainBranch.id);
        expect(searchParams.get('pooled')).toBe('true');
        return { uri: 'postgresql://owner:created-private@example-pooler/neondb' };
      }
      if (request.url.includes('/regions')) return { regions: [region] };
      if (request.url.includes('/organizations/')) return organization;
      throw new Error('Unexpected Neon request');
    });
    try {
      const created = mutationResult.parse(await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent,
        name: 'Example', regionId: project.region_id, requestKey: 'existing-reviewed-request' }));
      expect(created).toMatchObject({ status: 'provisioned', providerResourceOrigin: 'created', providerProjectId: project.id, branchId: mainBranch.id,
        ready: false, operationIds: [projectOperationId], connectionSave: { status: 'partial', connections: { DIRECT_URL: { ref: 'saved:1' } } } });
      expect(h.saved).toHaveLength(1);
      expect(JSON.stringify(created)).not.toMatch(/created-private|postgresql/u);
      if (!created.providerIdentity || !created.providerEnvironment || !created.connectionSave) {
        throw new Error('Project Create did not return branch coordinates and connection custody');
      }
      await expect(h.kit.invokeAction('connections-save', { ...linked, ...pair, providerIdentity: created.providerIdentity,
        providerEnvironment: created.providerEnvironment, previous: created.connectionSave }))
        .resolves.toMatchObject({ status: 'complete', connections: { DIRECT_URL: { ref: 'saved:1' }, DATABASE_URL: { ref: 'saved:2' } } });
      expect(h.saved).toHaveLength(2);
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it.each([false, true])('recovers exact project identity without claiming acknowledged creation (explicit recovery=%s)', async recover => {
    const h = await host(request => {
      if (request.method === 'POST') throw new Error('response lost');
      if (request.url.includes('/regions')) return { regions: [region] };
      if (request.url.includes('/organizations/')) return organization;
      if (request.url.includes('/projects?')) {
        const cursor = new URL(request.url).searchParams.get('cursor');
        return { projects: cursor ? [] : [project], pagination: { cursor: 'next-page' } };
      }
      return { branches: [mainBranch], pagination: {}, annotations: { [mainBranch.id]: {
        object: { type: 'console/branch', id: mainBranch.id }, value: { 'happier.environment': 'environment', 'happier.operation': 'reviewed-request' } } } };
    });
    try {
      const result = await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent,
        name: 'Example', regionId: project.region_id, requestKey: 'reviewed-request', ...(recover ? { recover: true } : {}) });
      expect(result).toMatchObject({ status: 'provisioned', providerProjectId: project.id, branchId: mainBranch.id, recovered: true });
      expect(result).not.toHaveProperty('providerResourceOrigin');
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(recover ? 0 : 1);
      expect(h.requests.filter(request => request.url.includes('/projects?'))).toHaveLength(2);
      expect(h.requests.filter(request => request.url.endsWith('/branches'))).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('keeps recovery unknown when the same admitted identity matches on two native project pages', async () => {
    const otherProject = { ...project, id: 'other-project' };
    const otherBranch = { ...mainBranch, id: 'br-other', project_id: otherProject.id };
    const h = await host(request => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/projects')) {
        return url.searchParams.has('cursor') ? { projects: [otherProject] }
          : { projects: [project], pagination: { cursor: 'next-page' } };
      }
      const found = url.pathname.endsWith(`/${otherProject.id}/branches`) ? otherBranch : mainBranch;
      return { branches: [found], annotations: { [found.id]: {
        object: { type: 'console/branch', id: found.id }, value: { 'happier.environment': 'environment', 'happier.operation': 'reviewed-request' } } } };
    });
    try {
      expect(await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent,
        name: project.name, regionId: project.region_id, requestKey: 'reviewed-request', recover: true }))
        .toMatchObject({ status: 'outcome_unknown' });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
      expect(h.requests.filter(request => request.url.endsWith('/branches'))).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('retains an unknown project create when no exact annotated identity is visible, with zero POST replay', async () => {
    const h = await host(request => {
      if (request.method === 'POST') throw new Error('response lost');
      if (request.url.includes('/regions')) return { regions: [region] };
      if (request.url.includes('/organizations/')) return organization;
      return { projects: [], unavailable_project_ids: [], pagination: { cursor: 'next-page' } };
    });
    try {
      expect(await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent,
        name: 'Example', regionId: project.region_id, requestKey: 'existing-reviewed-request' }))
        .toEqual({ status: 'outcome_unknown', code: 'outcome_unknown' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it.each(['branch', 'project'])('does not mistake a last-page %s recovery cursor for complete uniqueness', async kind => {
    const h = await host(request => request.url.includes('/projects?')
      ? { projects: [project], unavailable_project_ids: [], pagination: {} }
      : { branches: [branch], pagination: {}, annotations: { [branch.id]: { object: { type: 'branch', id: branch.id },
        value: kind === 'branch' ? annotation : { 'happier.environment': 'environment', 'happier.operation': 'reviewed-request' } } } });
    try {
      const result = kind === 'branch'
        ? await h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent, name: branch.name, correlation,
          initialization: 'parent-schema', recover: true, cursor: 'later-page' })
        : await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent, name: project.name, regionId: project.region_id,
          requestKey: 'reviewed-request', recover: true, cursor: 'later-page' });
      expect(result).toMatchObject({ status: 'outcome_unknown' });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('retains a post-send HTTP failure code as unknown but preserves proven pre-send credential refusals', async () => {
    let refusedBeforeSend = false;
    const h = await host(request => {
      if (request.method === 'POST') throw new PluginError({ code: refusedBeforeSend
        ? 'plugin_connected_account_binding_out_of_scope' : 'plugin_fetch_response_too_large' });
      return { branches: [], annotations: {}, pagination: {} };
    });
    try {
      const input = { ...linked, name: branch.name, correlation, initialization: 'parent-schema' };
      expect(await h.kit.invokeAction('branches-create', input))
        .toMatchObject({ status: 'outcome_unknown', code: 'plugin_fetch_response_too_large' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      refusedBeforeSend = true;
      await expect(h.kit.invokeAction('branches-create', input)).rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('treats received 500 as an unknown write while received 503 and 403 remain definite refusals', async () => {
    let status = 500;
    const h = await host(request => request.method === 'POST' ? { code: 'provider-error', message: 'Constructed provider failure' }
      : { branches: [], annotations: {}, pagination: {} }, undefined, request => request.method === 'POST' ? status : 200);
    const input = { ...linked, name: branch.name, correlation, initialization: 'parent-schema' };
    try {
      expect(await h.kit.invokeAction('branches-create', input)).toMatchObject({ status: 'outcome_unknown' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(1);
      status = 503;
      await expect(h.kit.invokeAction('branches-create', input)).rejects.toMatchObject({ code: 'provider_request_failed', details: { httpStatus: 503 } });
      status = 403;
      await expect(h.kit.invokeAction('branches-create', input)).rejects.toMatchObject({ code: 'deployment_platform_key_refused', details: { httpStatus: 403 } });
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it.each([false, true])('keeps malformed successful create metadata unknown without custody while malformed reads remain definite failures (different recovery=%s)', async differentRecovery => {
    const malformed = { ...nativeOperation(branchOperationId), status: 42 };
    let created = false;
    const h = await host(request => {
      if (request.method === 'POST') {
        created = true;
        return { branch, operations: [malformed],
      endpoints: [endpoint('ep-preview', branch.id)], roles: [], databases: [],
      connection_uris: [{ connection_uri: 'postgresql://owner:created-private@example/neondb', connection_parameters: {
        database: 'neondb', role: 'owner', password: 'created-private', host: 'example', pooler_host: 'example-pooler' } }] };
      }
      if (request.url.includes('/operations/')) return { operation: { ...malformed, branch_id: 'br-main' } };
      return { branches: created && differentRecovery ? [{ ...branch, id: 'br-unrelated' }] : [],
        annotations: created && differentRecovery ? { 'br-unrelated': { object: { type: 'branch', id: 'br-unrelated' }, value: annotation } } : {}, pagination: {} };
    });
    try {
      expect(await h.kit.invokeAction('branches-create', { ...linked, ...createdSaveIntent,
        name: branch.name, correlation, initialization: 'parent-schema' }))
        .toMatchObject({ status: 'outcome_unknown', providerProjectId: project.id, branchId: branch.id, code: 'provider_response_invalid' });
      expect(h.saved).toHaveLength(0);
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(2);
      await expect(h.kit.invokeAction('branches-list-read', { ...linked, operationIds: [branchOperationId] }))
        .rejects.toMatchObject({ code: 'provider_response_invalid' });
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('observes the exact returned operation rather than treating branch readiness as provision completion', async () => {
    const h = await host(request => request.url.includes('/operations/')
      ? { operation: nativeOperation(projectOperationId, 'br-main') }
      : { branch: mainBranch, annotation: { object: { type: 'console/branch', id: 'br-main' }, value: {} } });
    try {
      expect(await h.kit.invokeAction('branches-list-read', { ...linked, branchId: 'br-main', operationIds: [projectOperationId] }))
        .toMatchObject({ branches: [{ branchId: 'br-main', ready: false }], operations: [{ id: projectOperationId, status: 'running' }] });
      expect(h.requests).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('overlaps DATABASE_URL and DIRECT_URL connection fetches with deterministic order and partial-failure preservation', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };
    const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

    // 1. Both succeed, settling out of order (DIRECT_URL first, DATABASE_URL second)
    const gates = {
      true: createDeferred<{ uri: string }>(),
      false: createDeferred<{ uri: string }>(),
    };
    const started: string[] = [];
    const h = await existingBranchHost(request => {
      const pooled = new URL(request.url).searchParams.get('pooled') as 'true' | 'false';
      started.push(pooled);
      return gates[pooled].promise;
    });
    try {
      const pending = h.kit.invokeAction('connections-save', { ...linked, ...pair });
      await flush();
      expect(started).toEqual(['true', 'false']);
      gates.false.resolve({ uri: 'postgresql://owner:private-direct@example/neondb' });
      gates.true.resolve({ uri: 'postgresql://owner:private-pool@example-pooler/neondb' });
      const result = await pending as { status: string; connections: Record<string, { ref: string }> };
      expect(result.status).toBe('complete');
      expect(Object.keys(result.connections)).toEqual(['DATABASE_URL', 'DIRECT_URL']);
    } finally { await h.kit.dispose(); }

    // 2. DATABASE_URL fails while DIRECT_URL succeeds concurrently -> partial result preserved
    const partialGates = {
      true: createDeferred<{ uri: string }>(),
      false: createDeferred<{ uri: string }>(),
    };
    const partialStarted: string[] = [];
    const hPartial = await existingBranchHost(request => {
      const pooled = new URL(request.url).searchParams.get('pooled') as 'true' | 'false';
      partialStarted.push(pooled);
      return partialGates[pooled].promise;
    });
    try {
      const pending = hPartial.kit.invokeAction('connections-save', { ...linked, ...pair });
      await flush();
      expect(partialStarted).toEqual(['true', 'false']);
      partialGates.true.reject(new PluginError({ code: 'provider_request_failed' }));
      partialGates.false.resolve({ uri: 'postgresql://owner:private-direct@example/neondb' });
      const result = await pending;
      expect(result).toMatchObject({
        status: 'partial',
        connections: { DIRECT_URL: { ref: 'saved:1', resourceRevision: 1 } },
        incomplete: ['DATABASE_URL'],
        code: 'provider_request_failed',
      });
    } finally { await hPartial.kit.dispose(); }

    // 3. Both fail -> exact error propagated
    const failBoth = await existingBranchHost(() => { throw new PluginError({ code: 'provider_request_failed' }); });
    try {
      await expect(failBoth.kit.invokeAction('connections-save', { ...linked, ...pair }))
        .rejects.toMatchObject({ code: 'provider_request_failed' });
    } finally { await failBoth.kit.dispose(); }
  });

  it('overlaps candidate project branch fetches during recoverProject while preserving deterministic match order', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(res => { resolve = res; });
      return { promise, resolve };
    };
    const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

    const projectA = { ...project, id: 'project-a' };
    const projectB = { ...project, id: 'project-b' };
    const branchA = { ...mainBranch, id: 'br-a', project_id: projectA.id };
    const branchB = { ...mainBranch, id: 'br-b', project_id: projectB.id };
    const gates: Record<string, ReturnType<typeof createDeferred<unknown>>> = {
      'project-a': createDeferred(),
      'project-b': createDeferred(),
    };
    const started: string[] = [];
    const h = await host(request => {
      if (request.url.includes('/projects?')) return { projects: [projectA, projectB], unavailable_project_ids: [], pagination: {} };
      const match = /\/projects\/([^/]+)\/branches$/u.exec(request.url);
      if (match) {
        const id = match[1]!;
        started.push(id);
        return gates[id]!.promise;
      }
      return {};
    });
    try {
      const pending = h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent,
        name: 'Example', regionId: project.region_id, requestKey: 'reviewed-request', recover: true });
      await flush();
      expect(started).toEqual(['project-a', 'project-b']);
      // Settle project-b first (non-matching), then project-a (matching)
      gates['project-b']!.resolve({ branches: [branchB], pagination: {}, annotations: {} });
      gates['project-a']!.resolve({
        branches: [branchA],
        pagination: {},
        annotations: { [branchA.id]: { object: { type: 'branch', id: branchA.id }, value: { 'happier.environment': 'environment', 'happier.operation': 'reviewed-request' } } },
      });
      expect(await pending).toMatchObject({ status: 'provisioned', providerProjectId: 'project-a', branchId: 'br-a', recovered: true });
    } finally { await h.kit.dispose(); }
  });

  it('saves both connections when Neon returns only the direct one with its pooled host', async () => {
    const h = await host(request => request.method === 'POST' ? { project, branch: mainBranch, operations: [],
      endpoints: [endpoint('ep-1', mainBranch.id)],
      connection_uris: [{ connection_uri: 'postgresql://owner:created%2Fprivate@ep-1.example.neon.tech/neondb?sslmode=require',
        connection_parameters: { database: 'neondb', role: 'owner', host: 'ep-1.example.neon.tech', pooler_host: 'ep-1-pooler.example.neon.tech' } }] }
      : request.url.includes('/regions') ? { regions: [region] } : organization);
    try {
      expect(await h.kit.invokeAction('projects-provision', { ...base, ...projectSaveIntent, name: 'Example',
        regionId: project.region_id, requestKey: 'one-address' })).toMatchObject({ connectionSave: { status: 'complete', incomplete: [] } });
      expect(h.saved.map(item => item.value)).toEqual([
        'postgresql://owner:created%2Fprivate@ep-1-pooler.example.neon.tech/neondb?sslmode=require',
        'postgresql://owner:created%2Fprivate@ep-1.example.neon.tech/neondb?sslmode=require',
      ]);
    } finally { await h.kit.dispose(); }
  });

  it('saves DATABASE_URL and DIRECT_URL concurrently during project provisioning capture', async () => {
    const started: string[] = [];
    const resolvers: Array<() => void> = [];
    const http = createPluginHttpFixture({ async request(request) {
      if (request.url.includes('/organizations/')) return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: 'org-example', plan: 'launch' })) };
      if (request.url.includes('/regions?')) return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ regions: [{ region_id: project.region_id, name: 'US East' }] })) };
      if (request.method === 'POST' && request.url.endsWith('/projects')) {
        return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          project,
          branch: mainBranch,
          endpoints: [endpoint('ep-1', mainBranch.id)],
          operations: [],
          connection_uris: [
            {
              connection_uri: 'postgresql://owner:secret@ep-pooler.example.neon.tech/neondb',
              connection_parameters: { database: 'neondb', role: 'owner', host: 'ep-direct.example.neon.tech', pooler_host: 'ep-pooler.example.neon.tech' },
            },
            {
              connection_uri: 'postgresql://owner:secret@ep-direct.example.neon.tech/neondb',
              connection_parameters: { database: 'neondb', role: 'owner', host: 'ep-direct.example.neon.tech', pooler_host: 'ep-pooler.example.neon.tech' },
            },
          ],
        })) };
      }
      throw new Error(`Unexpected Neon request: ${request.method} ${request.url}`);
    } });
    const secrets: SecretsService = {
      async saveShared(_id, input) {
        started.push(input.label);
        await new Promise<void>(resolve => { resolvers.push(resolve); });
        return { ref: `saved:${input.label}`, resourceRevision: 1 };
      },
      async readSavedSecret() { throw new Error('Unexpected secret read'); },
      async get() { throw new Error('Unexpected secret read'); },
      async set() { throw new Error('Unexpected secret write'); },
      async delete() { throw new Error('Unexpected secret deletion'); },
      async status() { return { state: 'missing', revision: '0' }; },
    };
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, secrets } });
    try {
      const pending = kit.invokeAction('projects-provision', {
        ...base, ...projectSaveIntent, name: 'Concurrent Save', regionId: project.region_id, requestKey: 'concurrent-save',
      });
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      expect(started).toEqual([projectSaveIntent.labels.DATABASE_URL, projectSaveIntent.labels.DIRECT_URL]);
      for (const resolve of resolvers) resolve();
      const result = await pending;
      expect(result).toMatchObject({
        status: 'provisioned',
        connectionSave: {
          status: 'complete',
          connections: {
            DATABASE_URL: { ref: `saved:${projectSaveIntent.labels.DATABASE_URL}`, resourceRevision: 1 },
            DIRECT_URL: { ref: `saved:${projectSaveIntent.labels.DIRECT_URL}`, resourceRevision: 1 },
          },
        },
      });
    } finally { await kit.dispose(); }
  });
});
