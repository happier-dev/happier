import { describe, expect, it } from 'vitest';
import { parseDatabaseConnectionUrl } from '@happier-dev/databases/connection';
import { createPluginHttpFixture, createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { definePlugin, DeploymentTargetPreparationBaseV1ProtocolSchema, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountPortableRuntime, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginTestkitInvokeActionOptions } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';
import { accountExecution, dataActions } from './data/actions.js';
import { request as requestSupabase } from './data/operations.js';

const credentialRef = { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'connected' };
function preparation(actionId: string) { return DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
  credentialRef, credentialPrincipal: { kind: 'account', accountId: 'owner',
    purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: actionId }, purpose: 'deploy-manage' }, target: { kind: 'account', account: credentialRef } },
  providerAccountId: 'org-example', providerEnvironment: { kind: 'native', selection: { branchId: 'parent-ref' } } }); }
const base = preparation('projects-link');
const linked = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ ...base, targetLinkId: 'data-link', expectedTargetLinkRevision: 1,
  providerIdentity: { providerAccountId: 'org-example', providerResourceId: 'parent-ref', providerEnvironment: 'parent-ref' } });
const project = { ref: 'parent-ref', id: 'deprecated-id', organization_slug: 'org-example', name: 'Example', region: 'eu-central-1', status: 'ACTIVE_HEALTHY', database: { host: 'db.parent-ref.supabase.co', version: '17.4' } };
// Reduced from COR3-164's 2026-11-16 live available-regions response. The
// Management API groups smart regions and specific regions; smart groups have no provider.
const availableRegions = { recommendations: { smartGroup: { name: 'Americas', code: 'americas', type: 'smartGroup' }, specific: [] },
  all: { smartGroup: [{ name: 'Europe', code: 'emea', type: 'smartGroup' }],
    specific: [{ name: 'Central EU (Frankfurt)', code: 'eu-central-1', type: 'specific', provider: 'AWS' }] } };
const pair = { password: { ref: 'saved:password', resourceRevision: 1 },
  id: 'database', purpose: 'data.connection',
  secrets: { DATABASE_URL: { label: 'Application database' }, DIRECT_URL: { label: 'Migration database' } },
  audience: { accountGrants: ['owner'] } };
// Official Management API OpenAPI v1/1.0.0 vectors characterized 2026-10-30:
// https://api.supabase.com/api/v1-json. Responses deliberately include secret
// echoes to prove that provider payloads never become ordinary Action output.
async function host(respond: (request: HttpRequest) => unknown | Promise<unknown>, failSave?: string,
  responseStatus?: number | ((request: HttpRequest) => number), readError?: unknown, password = 'private:p@ss/word') {
  const requests: HttpRequest[] = [];
  const saved: { id: string; value: string; audience: unknown }[] = [];
  const secrets: SecretsService = {
    async saveShared(id, input) {
      if (input.label === failSave) throw new PluginError({ code: 'secret_save_client_required', message: 'constructed storage failure private-password' });
      saved.push({ id, value: new TextDecoder().decode(input.bytes), audience: input.audience });
      return { ref: `saved:${input.label}`, resourceRevision: 1 };
    },
    async readSavedSecret() { if (readError) throw readError; return password; },
    async get() { throw new Error('Unexpected direct secret read'); },
    async set() { throw new Error('Unexpected direct secret write'); },
    async delete() { throw new Error('Unexpected secret deletion'); },
    async status() { return { state: 'missing', revision: '0' }; },
  };
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: (typeof responseStatus === 'function' ? responseStatus(request) : responseStatus) ?? (request.method === 'POST' ? 201 : 200), body: new TextEncoder().encode(JSON.stringify(await respond(request))), headers: {} };
  } });
  let accountRuntime: ConnectedAccountPortableRuntime | undefined;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry,
    activateAccount(api, account) {
      return entry.activateAccount({ ...api, connectedAccounts: { register(localId, runtime) {
        if (localId === 'supabase') accountRuntime = runtime;
        return api.connectedAccounts.register(localId, runtime);
      } } }, account);
    },
  }, services: { http, secrets } });
  return { kit, requests, saved, http, accountRuntime };
}

describe('activated Supabase managed data target', () => {
  it.each(['exact', 'wrong repository', 'missing number', 'wrong branch'] as const)(
    'matches the linked GitHub repository and exact pull request before saving an existing branch (%s)', async scenario => {
      const branchRef = 'native-preview';
      const headRef = 'feature/preview';
      const h = await host(request => {
        expect(request.method).toBe('GET');
        const { pathname, searchParams } = new URL(request.url);
        if (pathname === '/v2/organizations/org-example/integrations/github/connections') {
          expect(searchParams.get('filter[project_ref]')).toBe('parent-ref');
          return { data: [{ type: 'github_connection', attributes: { project: { ref: 'parent-ref' },
            repository: { id: scenario === 'wrong repository' ? 43 : 42 } } }], links: { next: null } };
        }
        if (pathname === '/v1/projects/parent-ref/branches' && scenario !== 'wrong repository') {
          const actual = { id: 'native-preview-uuid', name: 'Preview', project_ref: branchRef,
            parent_project_ref: 'parent-ref', persistent: false,
            git_branch: scenario === 'wrong branch' ? `${headRef}-other` : headRef,
            preview_project_status: 'ACTIVE_HEALTHY', ...(scenario === 'missing number' ? {} : { pr_number: 17 }) };
          return [{ ...actual, project_ref: 'wrong-pr', pr_number: 18 }, actual];
        }
        if (pathname === `/v1/branches/${branchRef}` && scenario === 'exact') {
          return { ref: branchRef, status: 'ACTIVE_HEALTHY', db_pass: 'provider-preview-password' };
        }
        if (pathname === `/v1/projects/${branchRef}/config/database/pooler` && scenario === 'exact') return [
          { db_host: 'pool.example', db_port: 6543, db_user: `postgres.${branchRef}`, db_name: 'postgres', pool_mode: 'transaction' },
          { db_host: 'pool.example', db_port: 5432, db_user: `postgres.${branchRef}`, db_name: 'postgres', pool_mode: 'session' },
        ];
        throw new Error(`Unexpected Supabase path ${pathname}`);
      });
      try {
        const lookup = h.kit.invokeAction('branches-list', { ...linked,
          providerNativePreview: { repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' },
            repositoryId: '42', pullRequestNumber: 17, headRef } });
        if (scenario !== 'exact') {
          await expect(lookup).rejects.toMatchObject({ code: scenario === 'wrong repository'
            ? 'source_mismatch' : 'deployment_preview_provider_branch_missing' });
          expect(h.saved).toHaveLength(0);
          return;
        }
        const nativeBranch = { providerIdentity: { ...linked.providerIdentity!, providerEnvironment: branchRef },
          providerEnvironment: { kind: 'native', selection: { branchId: branchRef } } };
        await expect(lookup).resolves.toMatchObject({ nativeBranch });
        const { password: _password, ...save } = pair;
        const outcome = await h.kit.invokeAction('connections-save', { ...linked, ...nativeBranch, ...save });
        expect(outcome).toMatchObject({ status: 'complete' });
        expect(JSON.stringify(outcome)).not.toContain('provider-preview-password');
        expect(h.saved).toHaveLength(2);
      } finally { await h.kit.dispose(); }
    });

  it('reads real database names for the exact linked parent without offering role choice', async () => {
    const h = await host(request => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/projects/parent-ref/branches') return [{ id: 'parent-uuid', name: 'Main', project_ref: 'parent-ref',
        parent_project_ref: 'parent-ref', persistent: true }];
      if (path === '/v1/projects/parent-ref/config/database/pooler') return [
        { db_host: 'pool.example', db_port: 6543, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' },
        { db_host: 'pool.example', db_port: 5432, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'session' },
      ];
      throw new Error('Expected only exact linked parent reads');
    });
    try {
      expect(await h.kit.invokeAction('branches-list', { ...linked, previewChoices: true })).toMatchObject({ previewParent: {
        parentBranchRef: { providerProjectId: 'parent-ref', branchId: 'parent-ref' }, title: 'Main', databases: ['postgres'],
      } });
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it('refuses a saved database missing from the exact selected branch before secret custody', async () => {
    const h = await host(request => {
      expect(new URL(request.url).pathname).toBe('/v1/projects/parent-ref/config/database/pooler');
      return [{ db_host: 'pool.example', db_port: 6543, db_user: 'postgres.parent-ref', db_name: 'other', pool_mode: 'transaction' }];
    });
    try {
      await expect(h.kit.invokeAction('connections-save', { ...linked, id: 'database', purpose: 'data.connection',
        audience: {}, database: 'selected', secrets: { DATABASE_URL: { label: 'App' }, DIRECT_URL: { label: 'Migrations' } } }))
        .rejects.toMatchObject({ code: 'supabase_preview_database_unavailable' });
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['ACTIVE_HEALTHY', 'INIT_FAILED', 'RESTORE_FAILED', 'PAUSE_FAILED', 'REMOVED'] as const)(
    'settles a starting preview branch from the Supabase status %s before reading its poolers', async status => {
      const branchRef = 'preview-ref';
      const selected = { ...linked, providerIdentity: { ...linked.providerIdentity!, providerEnvironment: branchRef },
        providerEnvironment: { kind: 'native', selection: { branchId: branchRef } } };
      const { password: _password, ...save } = pair;
      let observations = 0;
      // Management API v1 Get branch config, read 2026-12-14. Supabase
      // returns status beside the selected branch's own connection material.
      const h = await host(request => {
        const path = new URL(request.url).pathname;
        if (path === `/v1/branches/${branchRef}`) {
          observations++;
          const observed = observations === 1 ? 'COMING_UP' : status;
          return { ref: branchRef, status: observed, postgres_version: '17', postgres_engine: '17',
            release_channel: 'ga', db_host: `db.${branchRef}.supabase.co`, db_port: 5432,
            ...(observed === 'ACTIVE_HEALTHY' ? { db_pass: 'preview-branch-fixture' } : {}) };
        }
        expect(path).toBe(`/v1/projects/${branchRef}/config/database/pooler`);
        if (observations < 2 || status !== 'ACTIVE_HEALTHY') return [];
        return [
          { db_host: 'pool.example', db_port: 6543, db_user: `postgres.${branchRef}`, db_name: 'postgres', pool_mode: 'transaction' },
          { db_host: 'pool.example', db_port: 5432, db_user: `postgres.${branchRef}`, db_name: 'postgres', pool_mode: 'session' },
        ];
      });
      try {
        const saving = h.kit.invokeAction('connections-save', { ...selected, ...save, database: 'postgres' });
        if (status === 'ACTIVE_HEALTHY') {
          await expect(saving).resolves.toMatchObject({ status: 'complete' });
          expect(h.saved.map(item => new URL(item.value).password)).toEqual(['preview-branch-fixture', 'preview-branch-fixture']);
        } else {
          await expect(saving).rejects.toMatchObject({ code: 'supabase_preview_branch_not_ready', details: { providerStatus: status } });
          expect(h.saved).toEqual([]);
          expect(h.requests.map(request => new URL(request.url).pathname)).toEqual([
            `/v1/branches/${branchRef}`, `/v1/branches/${branchRef}`,
          ]);
        }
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
      return status === 200 ? project : { message: 'constructed provider failure' };
    }, undefined, typeof status === 'number' ? status : 200);
    try {
      const outcome = h.kit.invokeAction('projects-observe', linked);
      if (status === 404) await expect(outcome).resolves.toMatchObject({ v: 1, state: 'succeeded', providerResourceAbsent: true });
      else await expect(outcome).rejects.toMatchObject({ code: 'outcome_unknown', ...(status === 200 ? {} : {
        data: { failureCause: status === 'timeout' ? { errorCode: 'timeout' } : { httpStatus: status } },
      }) });
      expect(h.requests.map(request => [request.method, request.url])).toEqual([
        ['GET', 'https://api.supabase.com/v1/projects/parent-ref'],
      ]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['deleted', 'already gone', 'lost response'] as const)('settles project deletion only after exact-resource absence: %s', async kind => {
    const h = await host(request => {
      if (request.method === 'DELETE' && kind === 'lost response') throw new TypeError('private provider response lost');
      // Official Management API v1 DELETE returns id/ref/name, not branch-delete's message:ok.
      return request.method === 'DELETE' ? { id: 1, ref: project.ref, name: project.name } : { message: 'not found' };
    }, undefined, request => kind === 'already gone' || request.method === 'GET' ? 404 : 200);
    try {
      expect(await h.kit.invokeAction('projects-delete', linked)).toMatchObject({ v: 1, state: 'succeeded', providerResourceAbsent: true });
      expect(h.requests.map(request => [request.method, request.url])).toEqual(kind === 'already gone'
        ? [['DELETE', 'https://api.supabase.com/v1/projects/parent-ref']]
        : [['DELETE', 'https://api.supabase.com/v1/projects/parent-ref'], ['GET', 'https://api.supabase.com/v1/projects/parent-ref']]);
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it('settles project deletion when Supabase DELETE 200 settles asynchronously from GET 200 to 404', async () => {
    let getCount = 0;
    const h = await host(request => {
      if (request.method === 'DELETE') return { id: 1, ref: project.ref, name: project.name };
      getCount += 1;
      return getCount < 3 ? { ...project, status: 'REMOVING' } : { message: 'not found' };
    }, undefined, request => request.method === 'DELETE' ? 200 : getCount < 2 ? 200 : 404);
    try {
      expect(await h.kit.invokeAction('projects-delete', linked)).toMatchObject({ v: 1, state: 'succeeded', providerResourceAbsent: true });
      expect(h.requests.map(request => [request.method, request.url])).toEqual([
        ['DELETE', 'https://api.supabase.com/v1/projects/parent-ref'],
        ['GET', 'https://api.supabase.com/v1/projects/parent-ref'],
        ['GET', 'https://api.supabase.com/v1/projects/parent-ref'],
        ['GET', 'https://api.supabase.com/v1/projects/parent-ref'],
      ]);
      expect(h.saved).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['server failure', 'timeout', 'observation denied'] as const)('retains the project deletion cause when absence is unproven: %s', async kind => {
    const h = await host(request => {
      if (request.method === 'DELETE' && kind === 'timeout') throw new PluginError({ code: 'timeout', message: 'private token' });
      return request.method === 'GET' ? project : { id: 1, ref: project.ref, name: project.name, privateToken: 'secret' };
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
      for (const input of [missingIdentity, { ...linked, projectRef: 'Example' }]) {
        await expect(h.kit.invokeAction('projects-delete', input)).rejects.toBeDefined();
      }
      expect(h.requests).toEqual([]);
    } finally { await h.kit.dispose(); }
  });

  it.each(['ui', 'agent'] as const)('reads project choices before Environment creation through %s', async surface => {
    const h = await host(request => request.url.includes('available-regions') ? availableRegions
      : request.url.includes('/entitlements') ? { message: 'Service unavailable' } : [project],
    undefined, request => request.url.includes('/entitlements') ? 503 : 200);
    // COR3B-DATA-1115 captured this production draft without Environment coordinates.
    // The organization is the admitted selected-account default or the person's override.
    const draft = (localId: string) => {
      const { environmentId: _environment, expectedRevision: _revision, ...input } = preparation(localId);
      return { ...input, providerEnvironment: { kind: 'native', selection: {} } };
    };
    try {
      expect(await h.kit.invokeAction('provision-options', draft('provision-options'), { surface }))
        .toEqual({ organizationSlug: 'org-example', regions: [
          { code: 'emea', name: 'Europe', type: 'smartGroup' },
          { code: 'eu-central-1', name: 'Central EU (Frankfurt)', type: 'specific', provider: 'AWS' }],
        subscription: 'organization', price: 'unknown', entitlementsObserved: false });
      expect(h.requests.map(request => request.url)).toEqual([
        'https://api.supabase.com/v1/projects/available-regions?organization_slug=org-example',
      ]);
      expect(await h.kit.invokeAction('projects-list', draft('projects-list'), { surface }))
        .toMatchObject({ projects: [{ ref: project.ref, organizationSlug: 'org-example' }] });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('admits selected preparation fields while refusing unknown fields and incomplete link custody', async () => {
    const h = await host(() => []);
    try {
      expect(await h.kit.invokeAction('branches-list', linked)).toMatchObject({ branches: [] });
      const requests = h.requests.length;
      await expect(h.kit.invokeAction('branches-list', { ...linked, unexpected: true }))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      const { providerIdentity: _identity, ...incomplete } = linked;
      await expect(h.kit.invokeAction('branches-list', incomplete))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      expect(h.requests).toHaveLength(requests);
    } finally { await h.kit.dispose(); }
  });

  it('offers eligible regions for the chosen instance size through the options Action', async () => {
    const h = await host(request => request.url.includes('available-regions') ? {
      ...availableRegions,
      all: { ...availableRegions.all, specific: [
        ...availableRegions.all.specific,
        { name: 'London', code: 'eu-west-2', type: 'specific', provider: 'AWS', status: 'unavailable' },
      ] },
    } : { entitlements: [] });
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
      for (const fieldPath of ['regionSelection', 'projectRef']) {
        await expect(resource.read({ ...context, query: { draftInput: withoutAccount, fieldPath } }))
          .rejects.toMatchObject({ code: 'missing_option_dependency', details: { requiredDraftPath: 'providerAccountId' } });
      }
      expect(h.requests).toHaveLength(0);
      const bytes = await resource.read({ ...context, query: {
        draftInput: { ...preparation('projects-provision'), desiredInstanceSize: 'small' }, fieldPath: 'regionSelection',
      } });
      expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)))
        .toEqual({ options: [{ value: { type: 'smartGroup', code: 'emea' }, label: 'Europe' },
          { value: { type: 'specific', code: 'eu-central-1' }, label: 'Central EU (Frankfurt)' }] });
      expect(h.requests.map(request => [request.method, request.url])).toEqual([
        ['GET', 'https://api.supabase.com/v1/projects/available-regions?organization_slug=org-example&desired_instance_size=small'],
      ]);
    } finally { await h.kit.dispose(); }
  });

  it('blocks provisioning review when the regions read fails', async () => {
    const h = await host(request => request.url.includes('available-regions')
      ? { message: 'Service unavailable' } : { entitlements: [] },
    undefined, request => request.url.includes('available-regions') ? 503 : 200);
    try {
      await expect(h.kit.invokeAction('provision-options', preparation('provision-options'), { surface: 'ui' }))
        .rejects.toMatchObject({ code: 'provider_request_failed', details: { httpStatus: 503 } });
    } finally { await h.kit.dispose(); }
  });

  it('contributes data-only roles with no activation-time provider work or guessed query API', async () => {
    const h = await host(() => ({}));
    try {
      for (const id of Object.keys(dataActions)) expect(entry.manifest.contributes.actions?.find(action => action.id === id)?.surfaces)
        .toEqual(expect.arrayContaining(['ui', 'agent', 'mcp']));
      expect(entry.manifest.contributes.deploymentTargets).toEqual([expect.objectContaining({ role: 'data', targetKind: 'supabase',
        dataV1: expect.objectContaining({ projects: expect.objectContaining({ provision: 'projects-provision', link: 'projects-link' }),
          branches: expect.objectContaining({ create: 'branches-create', delete: 'branches-delete' }), connectionSecret: expect.objectContaining({ save: 'connections-save', previewInput: expect.any(Object) }) }) })]);
      const target = entry.manifest.contributes.deploymentTargets?.[0];
      if (target?.role !== 'data') throw new Error('Missing Supabase data target');
      expect(target.dataV1).not.toHaveProperty('query');
      expect(h.requests).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('observes the exact native project ref and exposes safe data facts', async () => {
    const h = await host(() => ({ ...project, db_pass: 'private-password' }));
    try {
      const result = await h.kit.invokeAction('projects-link', { ...base, projectRef: 'parent-ref' }, { surface: 'ui' });
      expect(result).toMatchObject({ state: 'provisioned', providerIdentity: { providerAccountId: 'org-example', providerResourceId: 'parent-ref', providerEnvironment: 'parent-ref' }, engine: 'postgres', providerConsole: { url: 'https://supabase.com/dashboard/project/parent-ref' } });
      expect(result).not.toHaveProperty('providerResourceOrigin');
      expect(JSON.stringify(result)).not.toMatch(/private-password|deprecated-id/u);
      expect(h.requests[0]?.credentialBinding).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'deploy-manage' });
    } finally { await h.kit.dispose(); }
  });

  it.each([{ suffix: 'escape-like text', stray: false }, { suffix: 'a stray percent sign', stray: true }])(
    'saves usable pooler connection refs for a password with $suffix', async ({ stray }) => {
    const poolers = [{ db_host: 'aws-1-eu.pooler.supabase.com', db_port: 6543, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' },
      { db_host: 'aws-2-eu.pooler.supabase.com', db_port: 5432, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'session' }];
    const password = `synthetic:%21%2f${stray ? '%' : ''}@/end`;
    const h = await host(() => poolers, undefined, undefined, undefined, password);
    try {
      const result = await h.kit.invokeAction('connections-save', { ...linked, ...pair });
      expect(/postgresql:|synthetic|pooler\.supabase/u.test(JSON.stringify(result))).toBe(false);
      expect(result).toMatchObject({ status: 'complete', connections: { DATABASE_URL: { ref: 'saved:Application database', resourceRevision: 1 }, DIRECT_URL: { ref: 'saved:Migration database', resourceRevision: 1 } } });
      expect(h.saved.map(item => {
        try {
          const parsed = parseDatabaseConnectionUrl(item.value);
          return { hostname: parsed.hostname, port: parsed.port, sslmode: parsed.options.sslmode, loginMatches: parsed.password === password };
        } catch {
          return { loginMatches: false };
        }
      })).toEqual([
        { hostname: 'aws-1-eu.pooler.supabase.com', port: 6543, sslmode: 'require', loginMatches: true },
        { hostname: 'aws-2-eu.pooler.supabase.com', port: 5432, sslmode: 'require', loginMatches: true },
      ]);
      expect(h.saved.every(item => JSON.stringify(item.audience) === JSON.stringify(pair.audience))).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('saves the Free project session URL when Supabase lists only the shared transaction endpoint', async () => {
    const h = await host(() => [{ db_host: 'aws-1-eu.pooler.supabase.com', db_port: 6543,
      db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' }]);
    try {
      const result = await h.kit.invokeAction('connections-save', { ...linked, ...pair });
      expect(result).toMatchObject({ status: 'complete', connections: { DIRECT_URL: { ref: 'saved:Migration database' } } });
      const saved = h.saved.find(item => new URL(item.value).port === '5432');
      expect(saved && new URL(saved.value)).toMatchObject({
        hostname: 'aws-1-eu.pooler.supabase.com', port: '5432', username: 'postgres.parent-ref', pathname: '/postgres',
      });
    } finally { await h.kit.dispose(); }
  });

  it('selects the same verified native route and project suffix as the Free session URL', async () => {
    let user = 'postgres.parent-ref';
    const h = await host(request => new URL(request.url).pathname.endsWith('/config/database/pooler')
      ? [{ db_host: 'aws-1-eu.pooler.supabase.com', db_port: 6543, db_user: user, db_name: 'postgres', pool_mode: 'transaction' }]
      : project);
    const runtime = h.kit.registration('deploymentTargets', 'database');
    const probe = definePlugin({ id: 'test.supabase-session-endpoint', version: '0.0.0', actions: { probe: {
      title: 'Probe', execution: accountExecution, scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe', readOnly: true,
      async run(_input: JsonValue, context: PluginAccountActionContext) {
        if (!runtime?.readRoleEndpoint) throw new Error('Supabase endpoint is missing');
        const { readSupersededConnectionString: _retained, ...selected } = await runtime.readRoleEndpoint({ preparation: linked, target: {
          kind: 'managed_deployment', environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
          targetLinkId: 'data-link', contribution: { pluginId: credentialRef.service.pluginId, contributionId: 'database' },
          platformProjectId: 'parent-ref', branchId: 'parent-ref', database: 'postgres',
        } }, context);
        return selected;
      },
    } } });
    const runner = await createPluginTestkit({ manifest: probe.manifest, module: probe, services: { http: h.http } });
    try {
      await expect(runner.invokeAction('probe', {})).resolves.toEqual({
        connectionString: 'postgresql://aws-1-eu.pooler.supabase.com:5432/postgres', trust: 'verified', loginUsernameSuffix: '.parent-ref',
        ca: expect.stringContaining('-----BEGIN CERTIFICATE-----'),
      });
      user = 'postgres.other-ref';
      await expect(runner.invokeAction('probe', {})).rejects.toMatchObject({ code: 'database_connection_unavailable' });
    } finally { await runner.dispose(); await h.kit.dispose(); }
  });

  it('excludes declared platform namespaces even when a project owns them and reports the project objects omitted', async () => {
    const h = await host(request => {
      expect(new URL(request.url).pathname).toBe('/v1/projects/parent-ref/database/query/read-only');
      const { query } = JSON.parse(new TextDecoder().decode(request.body));
      if (query === 'SELECT current_database() AS database') return [{ database: 'postgres' }];
      return [
        { kind: 'schema', name: 'auth', schema: 'auth', owner: 'supabase_admin' },
        { kind: 'schema', name: 'extensions', schema: 'extensions', owner: 'postgres' },
        { kind: 'schema', name: 'other_managed', schema: 'other_managed', owner: 'supabase_auth_admin' },
        { kind: 'schema', name: 'project_added', schema: 'project_added', owner: 'project_owner' },
        { kind: 'schema', name: 'public', schema: 'public', owner: 'pg_database_owner' },
        { kind: 'object', schema: 'extensions', owner: 'postgres', count: '2' },
        { kind: 'object', schema: 'extensions', owner: 'supabase_admin', count: '4' },
        { kind: 'object', schema: 'other_managed', owner: 'project_owner', count: '1' },
        { kind: 'extension', name: 'mixed_tool', schema: 'extensions', owner: 'postgres' },
        { kind: 'extension', name: 'pg_stat_statements', schema: 'extensions', owner: 'postgres' },
        { kind: 'extension', name: 'pgcrypto', schema: 'extensions', owner: 'postgres' },
        { kind: 'extension', name: 'uuid-ossp', schema: 'extensions', owner: 'postgres' },
        { kind: 'extension', name: 'project_tool', schema: 'public', owner: 'project_owner' },
        { kind: 'extension', name: 'platform_tool', schema: 'public', owner: 'supabase_admin' },
        { kind: 'extension', name: 'platform_other', schema: 'other_managed', owner: 'supabase_auth_admin' },
      ];
    }, undefined, 200);
    const runtime = h.kit.registration('deploymentTargets', 'database');
    const probe = definePlugin({ id: 'test.supabase-backup-scope', version: '0.0.0', actions: { probe: {
      title: 'Probe', execution: accountExecution, scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe', readOnly: true,
      async run(_input: JsonValue, context: PluginAccountActionContext) {
        if (!runtime?.readBackupScope) return null;
        return runtime.readBackupScope({ preparation: linked, target: {
          kind: 'managed_deployment', environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
          targetLinkId: 'data-link', contribution: { pluginId: credentialRef.service.pluginId, contributionId: 'database' },
          platformProjectId: 'parent-ref', branchId: 'parent-ref', database: 'postgres',
        } }, context);
      },
    } } });
    const runner = await createPluginTestkit({ manifest: probe.manifest, module: probe, services: { http: h.http } });
    try {
      expect(await runner.invokeAction('probe', {})).toEqual({
        includedSchemas: ['project_added', 'public'], includedExtensions: ['project_tool'],
        excludedSchemas: [{ name: 'auth', projectObjectCount: 0 }, { name: 'extensions', projectObjectCount: 3 },
          { name: 'other_managed', projectObjectCount: 1 }],
      });
    } finally { await runner.dispose(); await h.kit.dispose(); }
  });

  it('creates projects with current region_selection and password custody', async () => {
    const h = await host(request => request.method === 'POST' ? { ...project, status: 'COMING_UP' }
      : request.url.includes('available-regions') ? availableRegions
        : request.url.includes('entitlements') ? { entitlements: [] } : [{ id: 'org-id', slug: 'org-example', name: 'Example' }]);
    try {
      const result = await h.kit.invokeAction('projects-provision', { ...preparation('projects-provision'), providerEnvironment: { kind: 'native', selection: {} }, name: 'Example', password: pair.password, regionSelection: { type: 'specific', code: 'eu-central-1' } });
      expect(result).toMatchObject({ state: 'provisioned', providerResourceOrigin: 'created', ready: false, providerIdentity: { providerResourceId: 'parent-ref' } });
      const request = h.requests.find(item => item.method === 'POST');
      expect(JSON.parse(new TextDecoder().decode(request?.body))).toEqual({ organization_slug: 'org-example', name: 'Example', db_pass: 'private:p@ss/word', region_selection: { type: 'specific', code: 'eu-central-1' } });
      expect(JSON.stringify(result)).not.toMatch(/private|db_pass/u);
    } finally { await h.kit.dispose(); }
  });

  it('retains an acknowledged project response when cancellation arrives with the HTTP response', async () => {
    const controller = new AbortController();
    const requests: HttpRequest[] = [];
    const http = createPluginHttpFixture({ async request(request) {
      requests.push(request);
      controller.abort();
      return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify(project)) };
    } });
    expect(await requestSupabase({ signal: controller.signal, services: { http } }, '/v1/projects', 'POST',
      { organization_slug: 'org-example', name: 'Example' })).toEqual(project);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', url: 'https://api.supabase.com/v1/projects' });
  });

  it('retains an acknowledged project creation through Action invocation after cancellation', async () => {
    const controller = new AbortController();
    const h = await host(request => {
      if (request.method === 'POST') {
        controller.abort();
        return { ...project, status: 'COMING_UP' };
      }
      return request.url.includes('available-regions')
        ? availableRegions
        : request.url.includes('entitlements') ? { entitlements: [] } : [{ id: 'org-id', slug: 'org-example', name: 'Example' }];
    });
    try {
      const result = await h.kit.invokeAction('projects-provision', { ...preparation('projects-provision'),
        providerEnvironment: { kind: 'native', selection: {} }, name: 'Example', password: pair.password,
        regionSelection: { type: 'specific', code: 'eu-central-1' } }, { signal: controller.signal });
      expect(result).toMatchObject({ state: 'provisioned', ready: false,
        providerIdentity: { providerAccountId: 'org-example', providerResourceId: 'parent-ref', providerEnvironment: 'parent-ref' } });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(JSON.stringify(result)).not.toMatch(/private|db_pass/u);
    } finally { await h.kit.dispose(); }
  });

  it('retains a partial pair and retries only the missing name for the same exact resource', async () => {
    const poolers = [{ db_host: 'pool.example', db_port: 6543, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' },
      { db_host: 'session.example', db_port: 5432, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'session' }];
    const first = await host(() => poolers, 'Migration database');
    let previous: JsonValue = null;
    try {
      previous = await first.kit.invokeAction('connections-save', { ...linked, ...pair });
      expect(previous).toMatchObject({ status: 'partial', code: 'secret_save_client_required', connections: { DATABASE_URL: { ref: 'saved:Application database' } }, incomplete: ['DIRECT_URL'] });
      expect(JSON.stringify(previous)).not.toContain('private');
    } finally { await first.kit.dispose(); }
    const h = await host(() => poolers);
    try {
      const result = await h.kit.invokeAction('connections-save', { ...linked, ...pair, previous });
      expect(result).toMatchObject({ status: 'complete' });
      expect(h.saved.map(item => item.value.includes('session.example'))).toEqual([true]);
      await expect(h.kit.invokeAction('connections-save', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'foreign' } }, ...pair, previous })).rejects.toMatchObject({ code: 'deployment_conflict' });
    } finally { await h.kit.dispose(); }
  });

  it('does not fabricate missing connection modes or reset an unavailable branch password', async () => {
    const h = await host(() => []);
    try {
      expect(await h.kit.invokeAction('connections-save', { ...linked, ...pair }))
        .toMatchObject({ status: 'unavailable', code: 'connection_modes_unavailable' });
      expect(h.saved).toHaveLength(0);
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it.each([{ db_host: 'bad host', db_port: 6543 }, { db_host: 'pool.example', db_port: -1 }])('refuses malformed provider endpoint $db_host:$db_port before storing a fabricated connection', async endpoint => {
    const h = await host(() => [{ ...endpoint, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' },
      { db_host: 'session.example', db_port: 5432, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'session' }]);
    try {
      await expect(h.kit.invokeAction('connections-save', { ...linked, ...pair })).rejects.toMatchObject({ code: 'provider_response_invalid' });
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('does not replay a lost branch create or adopt a same-named foreign branch', async () => {
    const h = await host(request => {
      if (request.method === 'POST') throw new Error('lost response private-password');
      return [{ id: 'foreign-id', project_ref: 'foreign-ref', parent_project_ref: 'parent-ref', name: 'Preview', persistent: false }];
    });
    try {
      const result = await h.kit.invokeAction('branches-create', { ...linked, name: 'Preview', gitBranch: 'feature', withData: false });
      expect(result).toMatchObject({ status: 'outcome_unknown', parentProjectRef: 'parent-ref' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain('private-password');
    } finally { await h.kit.dispose(); }
  });

  it('keeps a typed post-send HTTP body failure unknown and retains its canonical code', async () => {
    const h = await host(() => { throw new PluginError({ code: 'plugin_fetch_response_too_large', message: 'private-password' }); });
    try {
      const result = await h.kit.invokeAction('branches-create', { ...linked, name: 'Preview', withData: false });
      expect(result).toMatchObject({ status: 'outcome_unknown', parentProjectRef: 'parent-ref', code: 'plugin_fetch_response_too_large' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain('private-password');
    } finally { await h.kit.dispose(); }
  });

  it('preserves a typed read failure envelope from the provider HTTP owner', async () => {
    const h = await host(() => { throw new PluginError({ code: 'provider_account_paused', message: 'private-message',
      details: { requestId: 'req-1' }, remediation: { kind: 'retry' } }); });
    try {
      await expect(h.kit.invokeAction('projects-list', preparation('projects-list'))).rejects.toMatchObject({
        code: 'provider_account_paused', message: 'private-message', details: { requestId: 'req-1' }, remediation: { kind: 'retry' },
      });
    } finally { await h.kit.dispose(); }
  });

  it('preserves a typed pre-send refusal envelope for a write', async () => {
    const error = new PluginError({ code: 'credential_unavailable', message: 'Reconnect the provider',
      retryable: true, details: { requestId: 'req-write' }, remediation: { kind: 'retry' } });
    const h = await host(() => { throw error; });
    try {
      await expect(h.kit.invokeAction('branches-create', { ...linked, name: 'Preview', withData: false }))
        .rejects.toMatchObject({ code: error.code, message: error.message, retryable: true,
          details: error.details, remediation: error.remediation });
    } finally { await h.kit.dispose(); }
  });

  it('preserves a typed saved-secret read failure envelope', async () => {
    const h = await host(request => request.url.includes('available-regions')
      ? availableRegions
      : { entitlements: [] }, undefined, undefined,
    new PluginError({ code: 'secret_scope_revoked', message: 'private-message', details: { requestId: 'req-2' }, remediation: { kind: 'retry' } }));
    try {
      await expect(h.kit.invokeAction('projects-provision', { ...preparation('projects-provision'), name: 'Example',
        password: pair.password, regionSelection: { type: 'specific', code: 'eu-central-1' } })).rejects.toMatchObject({
        code: 'secret_scope_revoked', message: 'private-message', details: { requestId: 'req-2' }, remediation: { kind: 'retry' },
      });
    } finally { await h.kit.dispose(); }
  });

  it.each(['projects-provision', 'branches-create'] as const)('retains an exact native ref after malformed successful %s metadata without replay', async operation => {
    const h = await host(request => request.method === 'POST'
      ? operation === 'projects-provision'
        ? { ...project, ref: 'created-ref', name: null, db_pass: 'private-password' }
        : { id: 'branch-id', project_ref: 'created-ref', parent_project_ref: 'parent-ref', name: null, persistent: false, db_pass: 'private-password' }
      : request.url.includes('available-regions')
        ? availableRegions
        : { entitlements: [] });
    try {
      const result = await h.kit.invokeAction(operation, operation === 'projects-provision'
        ? { ...preparation(operation), name: 'Example', password: pair.password, regionSelection: { type: 'specific', code: 'eu-central-1' } }
        : { ...linked, name: 'Preview', withData: false });
      expect(result).toMatchObject({ status: 'outcome_unknown', projectRef: 'created-ref', code: 'provider_response_invalid' });
      expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain('private-password');
    } finally { await h.kit.dispose(); }
  });

  it('creates an empty nonpersistent branch and deletes only its exact native project ref', async () => {
    const metadata = { id: 'branch-uuid', name: 'Preview', project_ref: 'preview-ref', parent_project_ref: 'parent-ref', persistent: false, with_data: false, preview_project_status: 'ACTIVE_HEALTHY' };
    const h = await host(request => request.method === 'POST' ? metadata : request.method === 'DELETE' ? { message: 'ok' } : [metadata]);
    try {
      expect(await h.kit.invokeAction('branches-create', { ...linked, name: 'Preview', gitBranch: 'feature', withData: false }))
        .toMatchObject({ status: 'provisioned', projectRef: 'preview-ref', branchId: 'branch-uuid', providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } } });
      const input = { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } }, providerIdentity: { ...linked.providerIdentity, providerEnvironment: 'preview-ref' } };
      expect(await h.kit.invokeAction('branches-delete', input)).toMatchObject({ status: 'deleted', branchProjectRef: 'preview-ref' });
      expect(h.requests.find(request => request.method === 'DELETE')?.url).toBe('https://api.supabase.com/v1/branches/preview-ref');
      expect(JSON.parse(new TextDecoder().decode(h.requests.find(request => request.method === 'POST')?.body))).toMatchObject({ persistent: false, with_data: false });
    } finally { await h.kit.dispose(); }
  });

  it.each([
    { path: 'manual Preview', override: undefined, reportedParent: 'saved-parent-project', status: 'provisioned' },
    { path: 'manual Preview with a root reply', override: undefined, reportedParent: 'root-project', status: 'outcome_unknown' },
    { path: 'workflow Preview', override: 'workflow-parent-project', reportedParent: 'workflow-parent-project', status: 'provisioned' },
  ])('uses the exact parent for $path', async ({ override, reportedParent, status }) => {
    const parent = override ?? 'saved-parent-project';
    const h = await host(() => ({ id: 'created-uuid', name: 'Preview', project_ref: 'created-ref',
      parent_project_ref: reportedParent, persistent: false, preview_project_status: 'ACTIVE_HEALTHY' }));
    try {
      const result = await h.kit.invokeAction('branches-create', { ...linked,
        providerEnvironment: { kind: 'native', selection: { branchId: 'saved-parent-project' } },
        providerIdentity: { ...linked.providerIdentity, providerResourceId: 'root-project', providerEnvironment: 'saved-parent-project' },
        name: 'Preview', withData: false, ...(override ? { parentBranchRef: { providerProjectId: 'root-project', branchId: override } } : {}) });
      expect(result).toMatchObject({ status, parentProjectRef: parent, ...(status === 'provisioned' ? {
        projectRef: 'created-ref', providerIdentity: { providerResourceId: parent, providerEnvironment: 'created-ref' },
      } : {}) });
      expect(h.requests[0]?.url).toBe(`https://api.supabase.com/v1/projects/${parent}/branches`);
      expect(JSON.parse(new TextDecoder().decode(h.requests[0]?.body))).toEqual({ branch_name: 'Preview', persistent: false, with_data: false });
    } finally { await h.kit.dispose(); }
  });

  it('refuses a persistent/default resource and never substitutes project deletion', async () => {
    const h = await host(() => [{ id: 'branch-id', name: 'Production', project_ref: 'persistent-ref', parent_project_ref: 'parent-ref', persistent: true }]);
    try {
      await expect(h.kit.invokeAction('branches-delete', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'persistent-ref' } } })).rejects.toMatchObject({ code: 'deployment_conflict' });
      await expect(h.kit.invokeAction('branches-delete', linked)).rejects.toMatchObject({ code: 'deployment_conflict' });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('re-observes the same exact branch after a lost delete without replaying the effect', async () => {
    let removed = false;
    const h = await host(request => {
      if (request.method === 'DELETE') { removed = true; throw new Error('response lost'); }
      return removed ? [] : [{ id: 'branch-id', name: 'Preview', project_ref: 'preview-ref', parent_project_ref: 'parent-ref', persistent: false }];
    });
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } } }))
        .toMatchObject({ status: 'deleted', branchProjectRef: 'preview-ref' });
      expect(h.requests.filter(request => request.method === 'DELETE')).toHaveLength(1);
      expect(h.requests.filter(request => request.method === 'GET').map(request => request.url)).toEqual([
        'https://api.supabase.com/v1/projects/parent-ref/branches', 'https://api.supabase.com/v1/projects/parent-ref/branches' ]);
    } finally { await h.kit.dispose(); }
  });

  it('keeps a lost delete unknown when re-observation is denied', async () => {
    let deleteSent = false;
    const h = await host(request => {
      if (request.method === 'DELETE') { deleteSent = true; throw new Error('response lost'); }
      return deleteSent ? { message: 'private-password' } : [{ id: 'branch-id', name: 'Preview', project_ref: 'preview-ref', parent_project_ref: 'parent-ref', persistent: false }];
    }, undefined, () => deleteSent ? 403 : 200);
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } } }))
        .toMatchObject({ status: 'outcome_unknown', branchProjectRef: 'preview-ref', code: 'deployment_platform_key_refused' });
      expect(h.requests.filter(request => request.method === 'DELETE')).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('settles HTTP 404 on branch DELETE idempotently as deleted', async () => {
    const h = await host(request => request.method === 'DELETE'
      ? { message: 'Branch not found' }
      : [{ id: 'branch-id', name: 'Preview', project_ref: 'preview-ref', parent_project_ref: 'parent-ref', persistent: false }],
    undefined, request => request.method === 'DELETE' ? 404 : 200);
    try {
      expect(await h.kit.invokeAction('branches-delete', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } } }))
        .toMatchObject({ status: 'deleted', branchProjectRef: 'preview-ref' });
      expect(h.requests.map(request => request.method)).toEqual(['GET', 'DELETE']);
    } finally { await h.kit.dispose(); }
  });

  it('reports the missing branch password prerequisite without resetting credentials', async () => {
    const h = await host(request => request.url.includes('/config/database/pooler')
      ? [{ db_host: 'pool.example', db_port: 6543, db_user: 'postgres.preview-ref', db_name: 'postgres', pool_mode: 'transaction' },
        { db_host: 'session.example', db_port: 5432, db_user: 'postgres.preview-ref', db_name: 'postgres', pool_mode: 'session' }]
      : { ref: 'preview-ref', status: 'ACTIVE_HEALTHY', db_host: 'db.preview-ref.supabase.co', db_port: 5432 });
    try {
      const { password: _password, ...saveOperands } = pair;
      expect(await h.kit.invokeAction('connections-save', { ...linked, providerEnvironment: { kind: 'native', selection: { branchId: 'preview-ref' } }, ...saveOperands }))
        .toMatchObject({ status: 'unavailable', code: 'database_password_required', resource: { projectRef: 'parent-ref', branchRef: 'preview-ref' } });
      expect(h.requests.every(request => request.method === 'GET')).toBe(true);
      expect(h.saved).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('settles read permission denial without retrying or leaking vendor error bodies', async () => {
    const h = await host(() => ({ message: 'private-password' }), undefined, 403);
    try {
      await expect(h.kit.invokeAction('projects-list', preparation('projects-list'))).rejects.toMatchObject({ code: 'deployment_platform_key_refused', message: 'deployment_platform_key_refused' });
      expect(h.requests).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('refuses an already cancelled Action before any provider request', async () => {
    const h = await host(() => []);
    const controller = new AbortController();
    controller.abort();
    try {
      await expect(h.kit.invokeAction('projects-list', preparation('projects-list'), { signal: controller.signal })).rejects.toMatchObject({ code: 'plugin_action_aborted' });
      expect(h.requests).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it.each(['daemon', 'account'] as const)('connects and materializes only the configured organization through %s activation', async target => {
    let response: unknown = [{ id: 'org-id', slug: 'org-example', name: 'Example' }];
    const h = await host(() => response);
    const staged = new Map<string, string>();
    const runtime = target === 'account' ? h.accountRuntime : h.kit.registration('connectedAccountDescriptors', 'supabase');
    const mode = runtime?.authentication.modes.token;
    try {
      expect(mode?.kind).toBe('manual');
      if (mode?.kind !== 'manual') throw new Error('Missing manual Connected Account mode');
      const signal = new AbortController().signal;
      const service = credentialRef.service;
      // Only the external HTTP and credential-persistence boundaries are
      // substituted; unexpected host services are unavailable in this fixture.
      const services = new Proxy({ http: h.http } as ConnectedAccountReadContext['services'], {
        get(target, key) { if (key === 'http') return target.http; throw new Error('Unadmitted service'); },
      });
      const context = {
        plugin: { id: entry.manifest.id, version: entry.manifest.version },
        contribution: { id: service.localId, qualifiedId: `${entry.manifest.id}/${service.localId}` },
        surface: 'ui', invokedAtMs: 1, service, signal, services,
        attempt: { kind: 'connect', attemptId: 'supabase-connect' },
        configuration: { target: { kind: 'attempt', service, modeId: 'token', attemptId: 'supabase-connect' },
          revision: 'config-1', values: { organizationSlug: 'org-example' }, async getSecret() { return null; } },
        attemptCredentials: {
          async get(key) { return staged.get(key) ?? null; },
          async set(key, value) { staged.set(key, value); },
          async delete(key) { staged.delete(key); },
        },
      } satisfies ConnectedAccountAuthenticationContext;
      expect(await mode.complete({ fields: { token: 'private-token' } }, context)).toMatchObject({ status: 'connected', providerIdentity: { organizationId: 'org-example' }, scopes: [] });
      expect(staged.get('token')).toBe('private-token');
      expect(h.requests.map(request => request.url)).toEqual(['https://api.supabase.com/v1/organizations']);
      const account = { service, accountId: 'connected-supabase' };
      const read = { plugin: context.plugin, contribution: context.contribution, surface: context.surface,
        invokedAtMs: context.invokedAtMs, signal, services, account, credentials: context.attemptCredentials,
        configuration: { ...context.configuration, target: { kind: 'account', account, modeId: 'token' } },
      } satisfies ConnectedAccountReadContext;
      if (!runtime?.materialize) throw new Error('Missing Supabase materialization runtime');
      expect(await runtime.materialize({ kind: 'httpHeaders', origin: 'https://api.supabase.com', headerNames: ['authorization'] }, read))
        .toEqual({ kind: 'httpHeaders', headers: { authorization: 'Bearer private-token' } });
      await expect(runtime.materialize({ kind: 'httpHeaders', origin: 'https://foreign.example', headerNames: ['authorization'] }, read))
        .rejects.toMatchObject({ code: 'credential_unavailable' });
      staged.clear();
      expect(await mode.complete({ fields: { token: 'private-token' } }, { ...context, configuration: { ...context.configuration, values: { organizationSlug: 'foreign' } } }))
        .toMatchObject({ status: 'rejected', diagnostic: { code: 'supabase_scope_mismatch' } });
      expect(staged.size).toBe(0);
      response = project;
      const projectContext = { ...context, configuration: { ...context.configuration, values: { organizationSlug: 'org-example', projectRef: 'parent-ref' } } };
      expect(await mode.complete({ fields: { token: 'private-token' } }, projectContext)).toMatchObject({ status: 'connected', providerIdentity: { organizationId: 'org-example' }, scopes: [] });
      staged.clear();
      response = { ...project, ref: 'foreign' };
      expect(await mode.complete({ fields: { token: 'private-token' } }, projectContext)).toMatchObject({ status: 'rejected', diagnostic: { code: 'supabase_scope_mismatch' } });
      response = { ...project, organization_slug: 'foreign' };
      expect(await mode.complete({ fields: { token: 'private-token' } }, projectContext)).toMatchObject({ status: 'rejected', diagnostic: { code: 'supabase_scope_mismatch' } });
      expect(staged.size).toBe(0);
      expect(h.requests.slice(-3).every(request => request.url === 'https://api.supabase.com/v1/projects/parent-ref')).toBe(true);
    } finally { await h.kit.dispose(); }
  });

  it('saves DATABASE_URL and DIRECT_URL concurrently in connections-save', async () => {
    const started: string[] = [];
    const resolvers: Array<() => void> = [];
    const http = createPluginHttpFixture({ async request(request) {
      if (request.url.endsWith('/config/database/pooler')) {
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify([
            { db_host: 'pooler.supabase.com', db_port: 6543, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'transaction' },
            { db_host: 'direct.supabase.com', db_port: 5432, db_user: 'postgres.parent-ref', db_name: 'postgres', pool_mode: 'session' },
          ])),
        };
      }
      throw new Error(`Unexpected Supabase request: ${request.method} ${request.url}`);
    } });
    const secrets: SecretsService = {
      async saveShared(_id, input) {
        started.push(input.label);
        await new Promise<void>(resolve => { resolvers.push(resolve); });
        return { ref: `saved:${input.label}`, resourceRevision: 1 };
      },
      async readSavedSecret() { return 'private:p@ss/word'; },
      async get() { throw new Error('Unexpected direct secret read'); },
      async set() { throw new Error('Unexpected direct secret write'); },
      async delete() { throw new Error('Unexpected secret deletion'); },
      async status() { return { state: 'missing', revision: '0' }; },
    };
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, secrets } });
    try {
      const pending = kit.invokeAction('connections-save', { ...linked, ...pair });
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      expect(started).toEqual([pair.secrets.DATABASE_URL.label, pair.secrets.DIRECT_URL.label]);
      for (const resolve of resolvers) resolve();
      expect(await pending).toMatchObject({
        status: 'complete',
        connections: {
          DATABASE_URL: { ref: `saved:${pair.secrets.DATABASE_URL.label}`, resourceRevision: 1 },
          DIRECT_URL: { ref: `saved:${pair.secrets.DIRECT_URL.label}`, resourceRevision: 1 },
        },
      });
    } finally { await kit.dispose(); }
  });
});
