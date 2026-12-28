import { describe, expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { connectedAccountRuntime } from '../../machine-railway/src/account.js';
import * as entry from './index.js';

const credentialRef = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'connected' };
const selection = { providerAccountId: 'project-one', railwayEnvironmentId: 'production', workspaceId: 'workspace-one' };
const databaseService = { serviceId: 'database-one', serviceName: 'Database', deletedAt: null,
  service: { templateId: 'pg-template' } };
const instance = { ...databaseService, environmentId: 'production',
  service: { ...databaseService.service, projectId: 'project-one', project: { workspaceId: 'workspace-one' } } };
function preparation(localId: string) {
  return { v: 1, serverId: 'home', environmentId: 'happier-env', expectedRevision: 1, credentialRef,
    credentialPrincipal: { kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: 'happier.deploy.railway-data', localId }, purpose: 'cloud-api' },
      target: { kind: 'account', account: credentialRef } },
    providerAccountId: 'connected', providerEnvironment: { kind: 'native', selection: {} } };
}

function host(...replies: readonly unknown[]) {
  return hostWithAccount('token', replies);
}

async function hostWithAccount(modeId: 'oauth' | 'token', replies: readonly unknown[]) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const http = createPluginHttpFixture({ async request(request: HttpRequest) {
    expect(request.credentialBinding).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'cloud-api' });
    const reply = replies[calls.length];
    calls.push(JSON.parse(new TextDecoder().decode(request.body)));
    if (reply instanceof Error) throw reply;
    expect(reply).toBeDefined();
    return { status: 200, body: new TextEncoder().encode(JSON.stringify(reply)), headers: {} };
  } });
  const unavailable = (): never => { throw new Error('Unexpected Connected Account operation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, connectedAccounts: {
    requestSelection: unavailable, listAccounts: unavailable, materializeListedAccount: unavailable, watch: unavailable,
    async getBinding(purpose) {
      return { purpose, service: credentialRef.service, account: credentialRef,
        target: { kind: 'account', displayName: 'Orders' } };
    },
    materialize(_purpose, request, options) {
      // The host supplies the saved Connected Account configuration to the actual materializer.
      const context = {
        signal: new AbortController().signal,
        configuration: { target: { modeId }, values: modeId === 'oauth' ? {
          workspaceId: selection.workspaceId, projectId: selection.providerAccountId, environmentId: selection.railwayEnvironmentId,
        } : {} },
      } as ConnectedAccountReadContext;
      return connectedAccountRuntime.materialize(request, context, options);
    },
  } } });
  return { calls, kit, invoke(localId: string, operands: Record<string, string>) {
    return kit.invokeAction(localId, { ...preparation(localId), ...operands });
  } };
}

describe('activated Railway managed database actions', () => {
  it('returns destination names from the existing create preflight with the exact adoption coordinates', async () => {
    const h = await host({ data: { template: { id: 'pg-template', serializedConfig: 'opaque-config' },
      environment: { id: 'production', projectId: 'project-one', name: 'Production' },
      project: { id: 'project-one', workspaceId: 'workspace-one', name: 'Orders' } } },
      { data: { templateDeployV2: { projectId: 'project-one', workflowId: 'workflow-one', password: 'private-value' } } });
    try {
      await expect(h.invoke('postgresql-provision', selection)).resolves.toEqual({
        status: 'adoption_required', workflowId: 'workflow-one', ...selection, projectName: 'Orders', environmentName: 'Production',
      });
      expect(h.calls).toHaveLength(2);
      expect(h.calls[0]?.query).toMatch(/project\(id: \$projectId\) \{[^}]*\bname\b/);
      expect(h.calls[0]?.query).toMatch(/environment\(id: \$environmentId,[^)]*\) \{[^}]*\bname\b/);
      expect(h.calls[1]?.variables).toEqual({ input: { templateId: 'pg-template', serializedConfig: 'opaque-config',
        projectId: 'project-one', environmentId: 'production', workspaceId: 'workspace-one' } });
    } finally { await h.kit.dispose(); }
  });

  it('returns a definite refusal after Railway rejects creation with no data', async () => {
    const h = await host({ data: { template: { id: 'pg-template', serializedConfig: 'opaque-config' },
      environment: { id: 'production', projectId: 'project-one' }, project: { id: 'project-one', workspaceId: 'workspace-one' } } },
      { errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] });
    try {
      await expect(h.invoke('postgresql-provision', selection)).rejects.toMatchObject({ code: 'railway_graphql_access_denied' });
      expect(h.calls).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it.each([
    ['a lost reply', new TypeError('private response')],
    ['a partial reply', { data: { templateDeployV2: null },
      errors: [{ message: 'Not Authorized', extensions: { code: 'FORBIDDEN' } }] }],
  ])('does not replay a paid creation after %s', async (_label, reply) => {
    const h = await host({ data: { template: { id: 'pg-template', serializedConfig: 'opaque-config' },
      environment: { id: 'production', projectId: 'project-one' }, project: { id: 'project-one', workspaceId: 'workspace-one' } } },
      reply);
    try {
      await expect(h.invoke('postgresql-provision', selection)).resolves.toMatchObject({ status: 'outcome_unknown', ...selection });
      expect(h.calls).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it('lists workspace choices in one request without reading project inventory', async () => {
    const externalWorkspaces = [{ id: 'workspace-one', name: 'Duplicate grant' }, { id: 'workspace-two', name: 'Shared workspace' }];
    const h = await host(
      { data: { me: { workspaces: [{ id: 'workspace-one', name: 'Owned workspace' }] }, externalWorkspaces } },
      { data: { externalWorkspaces: externalWorkspaces.map(workspace => ({ ...workspace, projects: [] })) } },
    );
    try {
      const action = 'postgresql-options';
      await expect(h.kit.invokeAction(action, {
        credentialRef, credentialPrincipal: preparation(action).credentialPrincipal, fieldPath: 'workspaceId',
      })).resolves.toEqual({ options: [
        { value: 'workspace-one', label: 'Owned workspace' }, { value: 'workspace-two', label: 'Shared workspace' },
      ] });
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]?.query).toContain('externalWorkspaces');
      expect(h.calls[0]?.query).not.toContain('projects');
    } finally { await h.kit.dispose(); }
  });

  it.each(['postgresql-options', 'mysql-options'])('offers the OAuth project only in its saved workspace through %s', async action => {
    const h = await hostWithAccount('oauth', []);
    const inputs = { credentialRef, credentialPrincipal: preparation(action).credentialPrincipal, fieldPath: 'providerAccountId' };
    try {
      await expect(h.kit.invokeAction(action, { ...inputs, workspaceId: selection.workspaceId }))
        .resolves.toEqual({ options: [{ value: selection.providerAccountId, label: 'Orders' }] });
      await expect(h.kit.invokeAction(action, { ...inputs, workspaceId: 'workspace-two' }))
        .resolves.toEqual({ options: [] });
      expect(h.calls).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });

  it('continues reading projects from the selected workspace for a token account', async () => {
    const projectPage = (id: string, name: string, endCursor: string | null) => ({ data: { projects: {
      edges: [{ node: { id, name } }], pageInfo: { hasNextPage: endCursor !== null, endCursor },
    } } });
    const h = await host(projectPage('project-one', 'Orders', 'more'), projectPage('project-two', 'Inventory', null));
    const action = 'postgresql-options';
    const inputs = { credentialRef, credentialPrincipal: preparation(action).credentialPrincipal,
      fieldPath: 'providerAccountId', workspaceId: 'workspace-two' };
    try {
      const first = await h.kit.invokeAction(action, inputs);
      expect(first).toEqual({ options: [{ value: 'project-one', label: 'Orders' }], nextCursor: 'more' });
      await expect(h.kit.invokeAction(action, { ...inputs, cursor: 'more' }))
        .resolves.toEqual({ options: [{ value: 'project-two', label: 'Inventory' }] });
      expect(h.calls.map(call => call.variables)).toEqual([
        { workspaceId: 'workspace-two', after: null }, { workspaceId: 'workspace-two', after: 'more' },
      ]);
    } finally { await h.kit.dispose(); }
  });

  it('lists exact template matches, filtered by provenance and not display name', async () => {
    const h = await host({ data: { template: { id: 'pg-template' }, environment: { id: 'production', projectId: 'project-one',
      serviceInstances: { edges: [databaseService, { ...databaseService, serviceId: 'different', service: { templateId: null } },
        { ...databaseService, serviceId: 'deleted', deletedAt: '2026-11-20' }].map(node => ({ node })),
        pageInfo: { endCursor: null, hasNextPage: false } } } } });
    try {
      await expect(h.invoke('postgresql-list', selection)).resolves.toEqual({ databases: [{ id: 'database-one', name: 'Database' }] });
      expect(h.calls).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });

  it('inspects the exact selected service and exposes only protected link facts', async () => {
    const h = await host({ data: { template: { id: 'pg-template' }, serviceInstance: instance } });
    try {
      await expect(h.invoke('postgresql-link', { ...selection, serviceId: 'database-one' })).resolves.toMatchObject({
        // Database pages title it through the deployment template engine vocabulary (RAILWAY-VISUAL-ACCEPT D7).
        engine: 'postgres', providerIdentity: { providerResourceId: 'database-one', providerEnvironment: 'production' },
        providerConsole: { label: 'Open in Railway' },
      });
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]?.variables).toMatchObject({ serviceId: 'database-one', environmentId: 'production' });
    } finally { await h.kit.dispose(); }
  });

  it('refuses adjacent environment data before exposing a link', async () => {
    const h = await host({ data: { template: { id: 'pg-template' }, serviceInstance: { ...instance, environmentId: 'preview' } } });
    try {
      await expect(h.invoke('postgresql-link', { ...selection, serviceId: 'database-one' })).rejects.toMatchObject({ code: 'target_mismatch' });
      expect(h.calls).toHaveLength(1);
    } finally { await h.kit.dispose(); }
  });
});

const linkedScope = {
  providerIdentity: { providerAccountId: 'project-one', providerResourceId: 'database-one', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { projectId: 'project-one', environmentId: 'production', serviceId: 'database-one' } },
};

describe('Railway native app connection reference', () => {
  const action = 'postgresql-connection-reference';
  const app = (environmentId: string) => ({
    runtimeProviderIdentity: { providerAccountId: 'project-one', providerResourceId: 'app', providerEnvironment: environmentId },
    runtimeProviderEnvironment: { kind: 'native', selection: { projectId: 'project-one', environmentId, serviceId: 'app' } },
  });

  it('returns one reference and makes no variable write or secret read', async () => {
    const h = await host({ data: { template: { id: 'pg-template' }, serviceInstance: instance } });
    try {
      await expect(h.kit.invokeAction(action, { ...preparation(action), ...linkedScope, ...app('production') }))
        .resolves.toEqual({ reference: '${{Database.DATABASE_URL}}' });
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]?.query).not.toMatch(/mutation|variablesForServiceDeployment/);
    } finally { await h.kit.dispose(); }
  });

  it('refuses a link in an adjacent Railway environment before any vendor request', async () => {
    const h = await host();
    try {
      await expect(h.kit.invokeAction(action, { ...preparation(action), ...linkedScope, ...app('preview') }))
        .rejects.toMatchObject({ code: 'target_mismatch' });
      expect(h.calls).toHaveLength(0);
    } finally { await h.kit.dispose(); }
  });
});

describe('adopted Railway database removal', () => {
  const action = 'database-delete';
  const noVolumes = { data: { project: { id: 'project-one', environments: { pageInfo: { endCursor: null, hasNextPage: false },
    edges: [{ node: { id: 'production', volumeInstances: { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } } }] } } } };
  const absent = { data: { environment: { id: 'production', projectId: 'project-one',
    serviceInstances: { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } } } };
  it.each([true, false])('sends scoped deletion once, acknowledgement=%s', async acknowledged => {
    const h = await host(noVolumes, acknowledged ? { data: { serviceDelete: true } } : new TypeError('private response'), absent);
    try {
      const { providerAccountId: _account, ...prepared } = preparation(action);
      await expect(h.kit.invokeAction(action, { ...prepared, ...linkedScope, targetLinkId: 'data-link',
        expectedTargetLinkRevision: 1 })).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
      expect(h.calls.filter(call => call.query.includes('serviceDelete')).map(call => call.variables))
        .toEqual([{ environmentId: 'production', id: 'database-one' }]);
      expect(h.calls.some(call => call.query.includes('volumeDelete'))).toBe(false);
      if (!acknowledged) expect(h.calls[2]?.variables).toMatchObject({ projectId: 'project-one', environmentId: 'production' });
    } finally { await h.kit.dispose(); }
  });

  it('returns a definite refusal after Railway rejects deletion with no data', async () => {
    const h = await host(noVolumes, { data: null, errors: [{ message: 'Not Authorized' }] });
    try {
      const { providerAccountId: _account, ...prepared } = preparation(action);
      await expect(h.kit.invokeAction(action, { ...prepared, ...linkedScope, targetLinkId: 'data-link',
        expectedTargetLinkRevision: 1 })).rejects.toMatchObject({ code: 'railway_graphql_access_denied' });
      expect(h.calls).toHaveLength(2);
    } finally { await h.kit.dispose(); }
  });

  it.each([
    ['a vendor failure', { errors: [{ message: 'Internal Server Error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] },
      { errorCode: 'railway_graphql_unavailable', httpStatus: 200, nativeErrorCode: 'INTERNAL_SERVER_ERROR' }],
    ['a partial reply', { data: { serviceDelete: null }, errors: [{ message: 'Not Authorized', extensions: { code: 'FORBIDDEN' } }] },
      { errorCode: 'railway_graphql_unavailable', httpStatus: 200, nativeErrorCode: 'FORBIDDEN' }],
    ['a lost reply', new TypeError('private response'), { errorCode: 'railway_unavailable' }],
  ])('keeps the Railway DELETE cause when the database is still present after %s', async (_label, reply, cause) => {
    const present = { data: { environment: { id: 'production', projectId: 'project-one',
      serviceInstances: { edges: [{ node: databaseService }], pageInfo: { endCursor: null, hasNextPage: false } } } } };
    const h = await host(noVolumes, reply, present);
    try {
      const { providerAccountId: _account, ...prepared } = preparation(action);
      await expect(h.kit.invokeAction(action, { ...prepared, ...linkedScope, targetLinkId: 'data-link',
        expectedTargetLinkRevision: 1 })).rejects.toMatchObject({
        code: 'outcome_unknown',
        data: { failureCause: { phase: 'deployment.railway.data.delete', ...cause } },
      });
      expect(h.calls.map(call => call.variables)).toEqual([
        { projectId: 'project-one', after: null },
        { environmentId: 'production', id: 'database-one' },
        { projectId: 'project-one', environmentId: 'production', after: null },
      ]);
    } finally { await h.kit.dispose(); }
  });

  it('declares ui, agent, and mcp surfaces on all Railway managed database actions', () => {
    const actions = entry.manifest.contributes.actions ?? [];
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action.surfaces, action.id).toEqual(expect.arrayContaining(['ui', 'agent', 'mcp']));
    }
  });
});
