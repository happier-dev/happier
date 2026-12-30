import { expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountCredentialStore, ConnectedAccountPortableRuntime, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { listConnectedAccountSecretCredentialKeysV1, PluginConnectedAccountDescriptorContributionV2Schema } from '../../../protocol/src/connect/pluginConnectedAccountAuthenticationV2.js';
import * as entry from './index.js';

it('allows a saved Secret to supply the management token field', () => {
  const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(
    entry.manifest.contributes.connectedAccountDescriptors?.find(value => value.id === 'neon'));
  const mode = descriptor.authentication.modes.find(value => value.id === 'token');
  expect(listConnectedAccountSecretCredentialKeysV1(mode).get('token')).toBe('token');
});


it('declares browser verification unreachable for the existing authentication placement owner', () => {
  const descriptor = entry.manifest.contributes.connectedAccountDescriptors?.find(value => value.id === 'neon');
  expect(descriptor).toMatchObject({ authentication: { modes: expect.arrayContaining([
    expect.objectContaining({ id: 'token', browserReachability: 'unreachable' }),
  ]) } });
});

it.each(['daemon', 'account'] as const)('rejects deleted access and reconnects only to the verified organization through %s activation', async target => {
  let accountRuntime: ConnectedAccountPortableRuntime | undefined;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry,
    activateAccount(api, account) {
      return entry.activateAccount({ ...api, connectedAccounts: { register(localId, runtime) {
        if (localId === 'neon') accountRuntime = runtime;
        return api.connectedAccounts.register(localId, runtime);
      } } }, account);
    },
  } });
  try {
    const runtime = target === 'account' ? accountRuntime : kit.registration('connectedAccountDescriptors', 'neon');
    expect(runtime).toBeDefined();
    if (!runtime) throw new Error('Missing Neon account runtime');
    const token = 'constructed-neon-private-token';
    const stored = new Map<string, string>();
    const credentials: ConnectedAccountCredentialStore = {
      async get(id) { return stored.get(id) ?? null; }, async set(id, value) { stored.set(id, value); }, async delete(id) { stored.delete(id); },
    };
    let wrongOrganization = true;
    let status = 200;
    const urls: string[] = [];
    const http = createPluginHttpFixture({ async request(request) {
      urls.push(request.url);
      expect(request.headers).toEqual({ authorization: `Bearer ${token}` });
      if (status !== 200) return { status, headers: {}, body: new Uint8Array() };
      return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        id: wrongOrganization ? 'foreign-org' : 'org-example', name: 'Example', plan: 'launch', handle: 'example', managed_by: 'console',
        created_at: '2026-10-30T00:00:00Z', updated_at: '2026-10-30T00:00:00Z',
      })) };
    } });
    // The genuine transport and credential persistence boundaries alone are replaced.
    const services = new Proxy({} as ConnectedAccountReadContext['services'], {
      get(_target, key) { if (key === 'http') return http; throw new Error('Unexpected host service'); },
    });
    const service = { pluginId: entry.manifest.id, localId: 'neon' };
    const common = { plugin: { id: entry.manifest.id, version: entry.manifest.version },
      contribution: { id: 'neon', qualifiedId: `${entry.manifest.id}/neon` }, surface: 'background' as const,
      invokedAtMs: 1, services, signal: new AbortController().signal };
    const configuration = { target: { kind: 'attempt' as const, attemptId: 'attempt', service, modeId: 'token' },
      values: { organizationId: 'org-example' }, revision: '1', async getSecret() { return null; } };
    const account = { service, accountId: 'connected-neon' };
    const authentication = { ...common, service, attempt: { kind: 'reconnect' as const, attemptId: 'attempt', account },
      configuration, attemptCredentials: credentials } satisfies ConnectedAccountAuthenticationContext;
    const mode = runtime.authentication.modes.token;
    if (mode?.kind !== 'manual') throw new Error('Missing manual token mode');
    for (const [responseStatus, code] of [[401, 'neon_invalid_token'], [404, 'neon_scope_unavailable']] as const) {
      status = responseStatus;
      expect(await mode.complete({ fields: { token } }, authentication))
        .toMatchObject({ status: 'rejected', diagnostic: { code } });
      expect(stored.size).toBe(0);
    }
    status = 200;
    expect(await mode.complete({ fields: { token } }, authentication)).toMatchObject({ status: 'rejected' });
    expect(stored.size).toBe(0);
    wrongOrganization = false;
    expect(await mode.complete({ fields: { token } }, authentication)).toMatchObject({ status: 'connected',
      providerIdentity: { organizationId: 'org-example' } });
    expect(stored.get('token')).toBe(token);
    expect(urls).toEqual(Array(4).fill('https://console.neon.tech/api/v2/organizations/org-example'));
    const read = { ...common, account, credentials, configuration: { ...configuration,
      target: { kind: 'account' as const, account, modeId: 'token' } } } satisfies ConnectedAccountReadContext;
    if (!runtime.materialize) throw new Error('Missing Neon materialization runtime');
    expect(await runtime.materialize({ kind: 'httpHeaders', origin: 'https://console.neon.tech', headerNames: ['authorization'] }, read))
      .toEqual({ kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } });
    await expect(runtime.materialize({ kind: 'httpHeaders', origin: 'https://foreign.example', headerNames: ['authorization'] }, read))
      .rejects.toMatchObject({ code: 'credential_unavailable' });
    if (target === 'daemon') {
      const native = kit.registration('connectedAccountDescriptors', 'neon');
      if (!native) throw new Error('Missing native Neon account runtime');
      expect(await native.revoke(read))
        .toMatchObject({ status: 'remoteUnsupported' });
    }
    expect(stored.get('token')).toBe(token);
  } finally { await kit.dispose(); }
});

it.each(['daemon', 'account'] as const)('discovers and pins the organization through %s activation', async target => {
  let portable: ConnectedAccountPortableRuntime | undefined;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry,
    activateAccount(api, account) {
      return entry.activateAccount({ ...api, connectedAccounts: { register(localId, runtime) {
        if (localId === 'neon') portable = runtime;
        return api.connectedAccounts.register(localId, runtime);
      } } }, account);
    },
  } });
  try {
    const native = kit.registration('connectedAccountDescriptors', 'neon');
    const mode = (target === 'account' ? portable : native)?.authentication.modes.token;
    if (!native || mode?.kind !== 'manual') throw new Error('Neon activation missing');
    const organization = { id: 'org-discovered', name: 'Discovered' };
    const other = { id: 'org-other', name: 'Other' };
    let organizations = [organization];
    const project = { id: 'project-example', name: 'Example project', org_id: organization.id };
    const token = 'constructed-neon-token';
    let storedToken: string | null = null;
    const credentials: ConnectedAccountCredentialStore = {
      async get() { return storedToken; },
      async set(_id, value) { storedToken = value; },
      async delete() { storedToken = null; },
    };
    const http = createPluginHttpFixture({ async request(request) {
      expect(request.headers).toEqual({ authorization: `Bearer ${token}` });
      const path = new URL(request.url).pathname;
      let body: unknown;
      if (path === '/api/v2/users/me/organizations') body = { organizations };
      else if (path === '/api/v2/organizations/org-discovered') body = organization;
      else if (path === '/api/v2/projects/project-example') body = { project };
      else throw new Error(`Unexpected scope request ${path}`);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } });
    const services = new Proxy({} as ConnectedAccountReadContext['services'], {
      get(_target, key) { if (key === 'http') return http; throw new Error('Unexpected host service'); },
    });
    const service = { pluginId: entry.manifest.id, localId: 'neon' };
    const account = { service, accountId: 'connected-neon' };
    const common = { plugin: { id: entry.manifest.id, version: entry.manifest.version },
      contribution: { id: 'neon', qualifiedId: `${entry.manifest.id}/neon` }, surface: 'background' as const,
      invokedAtMs: 1, services, signal: new AbortController().signal };
    const configuration = { target: { kind: 'attempt' as const, attemptId: 'attempt', service, modeId: 'token' },
      values: {}, revision: '1', async getSecret() { return null; } };
    let stagedValues: ConnectedAccountAuthenticationContext['configuration']['values'] = {};
    const authentication = { ...common, service, attempt: { kind: 'connect' as const, attemptId: 'attempt' },
      configuration, attemptCredentials: credentials, async stageAccountConfiguration(replacement) {
        stagedValues = replacement.values;
      } } satisfies ConnectedAccountAuthenticationContext;

    const connect = (values: ConnectedAccountAuthenticationContext['configuration']['values'] = {}) =>
      mode.complete({ fields: { token } }, { ...authentication, configuration: { ...configuration, values } });
    const expectConnected = { status: 'connected', providerIdentity: { organizationId: organization.id } };

    // An explicit ID is the known-good control and needs no staging.
    expect(await connect({ organizationId: organization.id })).toMatchObject(expectConnected);
    expect(stagedValues).toEqual({});
    await credentials.delete('token');

    expect(await connect({ organizationId: '' })).toMatchObject(expectConnected);
    expect(stagedValues).toEqual({ organizationId: organization.id });
    organizations = [other, organization];
    const read = { ...common, account, credentials, configuration: { ...configuration, values: stagedValues,
      target: { kind: 'account' as const, account, modeId: 'token' } } } satisfies ConnectedAccountReadContext;
    const mutation = { ...read, operation: { operationId: 'refresh', configurationRevision: read.configuration.revision },
      stagedCredentials: credentials };
    expect(await native.status(read)).toMatchObject(expectConnected);
    expect(await native.refresh(mutation)).toMatchObject(expectConnected);

    stagedValues = {};
    await credentials.delete('token');
    const { stageAccountConfiguration: _stage, ...withoutStaging } = authentication;
    expect(await mode.complete({ fields: { token } }, withoutStaging)).toMatchObject({
      status: 'rejected', diagnostic: { code: 'neon_organization_selection_required',
        details: { organizations: 'Other (org-other), Discovered (org-discovered)' } },
    });
    expect(storedToken).toBeNull();
    expect(await connect()).toMatchObject({ status: 'configurationRequired', fields: [
      { id: 'organizationId', presentation: { options: [
        { value: other.id, title: 'Other (org-other)' },
        { value: organization.id, title: 'Discovered (org-discovered)' },
      ] } },
    ] });
    expect(stagedValues).toEqual({});
    if (!mode.reconcile) throw new Error('Missing Neon organization choice continuation');
    expect(await mode.reconcile({ ...authentication, configuration: {
      ...configuration, values: { organizationId: organization.id },
    } })).toMatchObject(expectConnected);
    await credentials.delete('token');

    organizations = [];
    expect(await connect()).toMatchObject({ status: 'rejected', diagnostic: { code: 'neon_no_organization' } });
    expect(storedToken).toBeNull();
    expect(stagedValues).toEqual({});

    expect(await connect({ projectId: project.id })).toMatchObject(expectConnected);
    expect(stagedValues).toEqual({ organizationId: organization.id, projectId: project.id });
    expect(await native.refresh({ ...mutation, configuration: { ...mutation.configuration, values: stagedValues } }))
      .toMatchObject(expectConnected);
  } finally { await kit.dispose(); }
});
