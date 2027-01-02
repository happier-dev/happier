import { expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from '../index.js';

const credentialRef = { service: { pluginId: entry.manifest.id, localId: 'cloudflare' }, accountId: 'profile' };
function input(actionId: string, resourceName = 'reviewed-app') {
  const selection: Record<string, string> = actionId === 'workers-create'
    ? { kind: 'script', scriptName: resourceName } : { kind: 'production' };
  return { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1, credentialRef,
    credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: entry.manifest.id,
      localId: actionId }, purpose: 'deploy.manage' }, target: { kind: 'account', account: credentialRef } },
    providerAccountId: 'account', providerEnvironment: { kind: 'native', selection },
    requestKey: 'persisted-request', resourceName, sourceMethod: 'upload', productionBranch: 'trunk' };
}

it.each([
  ['workers-create', 'Field Guide!'],
  ['workers-create', 'x'.repeat(64)],
  ['pages-create', '-field-guide'],
  ['pages-create', 'x'.repeat(59)],
])('rejects invalid %s names before a vendor request (%s)', async (actionId, resourceName) => {
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      throw new Error('unexpected provider write');
    } }),
  } });
  try {
    await expect(kit.invokeAction(actionId, input(actionId, resourceName), { surface: 'agent' }))
      .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
    expect(requests).toHaveLength(0);
  } finally { await kit.dispose(); }
});

it.each([
  ['pages-create', 'p'.repeat(58)],
  ['workers-create', 'W'.repeat(63)],
])('retains %s exact native identity at the name limit before any follow-up', async (actionId, resourceName) => {
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
        result: { id: 'native-id', name: resourceName, production_branch: 'trunk', secret: 'never-return' } })) };
    } }),
  } });
  try {
    const result = await kit.invokeAction(actionId, input(actionId, resourceName));
    expect(result).toMatchObject({ sourceMethod: 'upload', credentialPrincipal: input(actionId).credentialPrincipal,
      providerIdentity: { providerAccountId: 'account', providerResourceId: 'native-id',
        providerEnvironment: actionId === 'workers-create' ? `script:${resourceName}` : 'production' },
      preparedNative: { projectName: resourceName } });
    expect(JSON.stringify(result)).not.toContain('never-return');
    expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
      ['POST', `/client/v4/accounts/account/${actionId === 'workers-create' ? 'workers/workers' : 'pages/projects'}`],
    ]);
    expect(JSON.parse(new TextDecoder().decode(requests[0].body))).toEqual(actionId === 'workers-create'
      ? { name: resourceName, subdomain: { enabled: true, previews_enabled: false } }
      : { name: resourceName, production_branch: 'trunk' });
  } finally { await kit.dispose(); }
});

it.each([{ versions: [] }, { versions: [{ id: 'existing-version' }] }])('only reuses a duplicate Worker without a first version ($versions)', async ({ versions }) => {
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      const path = new URL(request.url).pathname;
      const duplicate = request.method === 'POST' && path.endsWith('/workers/workers');
      const body = duplicate ? { success: false, errors: [{ code: 10040, message: 'Worker already exists' }] }
        : { success: true, result: path.endsWith('/versions') ? versions : { id: 'existing-id', name: 'reviewed-app' } };
      return { status: duplicate ? 409 : 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } }),
  } });
  try {
    const result = kit.invokeAction('workers-create', input('workers-create'));
    if (versions.length === 0) await expect(result).resolves.toMatchObject({
      providerResourceOrigin: 'adopted',
      providerIdentity: { providerResourceId: 'existing-id' },
      preparedNative: { reviewNotice: expect.stringContaining('existing Worker') },
    });
    else await expect(result).rejects.toMatchObject({ data: { failureCause: { httpStatus: 409, nativeErrorCode: '10040' } } });
  } finally { await kit.dispose(); }
});

it('stores the selected Pages upload build settings at Cloudflare', async () => {
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
        result: { id: 'native-id', name: 'reviewed-app', production_branch: 'trunk' } })) };
    } }),
  } });
  try {
    await expect(kit.invokeAction('pages-create', { ...input('pages-create'),
      outputDirectory: 'site', buildCommand: ' npm run export ' }))
      .resolves.toMatchObject({ providerEnvironment: { selection: { kind: 'production' } },
        preparedNative: { pages: { projectMode: 'directUpload', productionBranch: 'trunk' } } });
    expect(JSON.parse(new TextDecoder().decode(requests[0].body))).toMatchObject({
      build_config: { destination_dir: 'site', build_command: 'npm run export' },
    });
  } finally { await kit.dispose(); }
});

it.each([
  { entered: ' npm run build ', saved: 'npm run build' },
  { entered: '  ', saved: '' },
])('writes the build command chosen for a new Pages upload without copying it into the link ($entered)', async ({ entered, saved }) => {
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
        result: { id: 'native-id', name: 'reviewed-app', production_branch: 'trunk' } })) };
    } }),
  } });
  try {
    const result = await kit.invokeAction('pages-create', { ...input('pages-create'),
      outputDirectory: 'dist', buildCommand: entered }) as { preparedNative: { pages: { buildCommand?: string } } };
    expect(result.preparedNative.pages).not.toHaveProperty('buildCommand');
    expect(result.preparedNative.pages).not.toHaveProperty('buildOutputDirectory');
    expect(JSON.parse(new TextDecoder().decode(requests[0].body)).build_config)
      .toEqual({ destination_dir: 'dist', build_command: saved });
  } finally { await kit.dispose(); }
});

it.each(['transport', 'body', 'identity', 'server'])('does not repeat or search after an ambiguous Pages create %s', async mode => {
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      if (mode === 'transport') throw new Error('connection lost');
      return { status: mode === 'server' ? 503 : 200, headers: {}, body: new TextEncoder().encode(mode === 'body' || mode === 'server' ? 'invalid-json' : '{"success":true,"result":{}}') };
    } }),
  } });
  try {
    await expect(kit.invokeAction('pages-create', input('pages-create'))).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(requests).toHaveLength(1);
  } finally { await kit.dispose(); }
});

it('retains Cloudflare refusal status and native code', async () => {
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request() {
      return { status: 403, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: false,
        errors: [{ code: 10000, message: 'authentication failure' }] })) };
    } }),
  } });
  try {
    await expect(kit.invokeAction('workers-create', input('workers-create'))).rejects.toMatchObject({ code: 'deployment_platform_key_refused',
      data: { failureCause: { httpStatus: 403, errorCode: null, nativeErrorCode: '10000' } } });
  } finally { await kit.dispose(); }
});

it('offers the reviewed new Worker environment without reading an existing resource', async () => {
  let requests = 0;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request() { requests++; throw new Error('unexpected provider read'); } }),
  } });
  try {
    const draft = input('workers-create');
    expect(await kit.invokeAction('target-options-read', { credentialRef, credentialPrincipal: draft.credentialPrincipal,
      fieldPath: 'providerEnvironment', providerAccountId: 'account', product: 'workers', resourceName: 'reviewed-app' }))
      .toEqual({ options: [{ value: { kind: 'native', selection: { kind: 'script', scriptName: 'reviewed-app' } }, label: 'reviewed-app', icon: 'terminal' }] });
    expect(requests).toBe(0);
  } finally { await kit.dispose(); }
});


it.each(['pages-create', 'workers-create'])('refuses %s for Git without a proven native grant before mutation', async actionId => {
  let requests = 0;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request() { requests++; throw new Error('unexpected provider mutation'); } }),
  } });
  try {
    await expect(kit.invokeAction(actionId, { ...input(actionId), sourceMethod: 'gitIntegration' }))
      .rejects.toMatchObject({ code: 'unsupported_action' });
    expect(requests).toBe(0);
  } finally { await kit.dispose(); }
});

it.each(['pages-create', 'workers-create'])('keeps %s uncertain with its cause when the created response cannot be read', async actionId => {
  const { PluginError } = await import('@happier-dev/plugin-sdk');
  const requests: HttpRequest[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: {
    http: createPluginHttpFixture({ async request(request) {
      requests.push(request);
      // The HTTP body reader raises this after receiving the provider response.
      throw new PluginError({ code: 'plugin_fetch_response_too_large', message: 'private response contents' });
    } }),
  } });
  try {
    await expect(kit.invokeAction(actionId, input(actionId))).rejects.toMatchObject({ code: 'outcome_unknown',
      retryable: false, data: { failureCause: { errorCode: 'plugin_fetch_response_too_large' } } });
    expect(requests).toHaveLength(1);
  } finally { await kit.dispose(); }
});
