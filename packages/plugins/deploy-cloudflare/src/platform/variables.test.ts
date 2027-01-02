import { expect, it, vi } from 'vitest';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DeploymentTargetVariablesSyncResultV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import * as entry from '../index.js';
import { activateAccount } from '../accountRuntime.js';
import { pagesDeploymentConfigExample, workerSettingsExample, workerPreviewEnvExample } from './variables.fixtures.js';

const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'fixture' };
const common = { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
  targetLinkId: 'link', expectedTargetLinkRevision: 1, credentialRef: account,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
    consumer: { pluginId: entry.manifest.id, localId: 'pages-inspect' }, purpose: 'deploy.manage' }, target: { kind: 'account', account } },
  providerIdentity: { providerAccountId: 'a'.repeat(32), providerResourceId: 'project-exact', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, preparedNative: { projectName: 'my-project' } };
const owned = (key: string) => ({ key, providerId: key, desiredRevision: 1 });
const binding = (name: string, value: string) => createDeploymentVariableBindingV1({ phase: 'runtime', name, source: { kind: 'value', value } });
const sync = { ...common, desiredRevision: 2, owned: [], set: [], remove: [], useOurs: [], keepTheirs: [] };
const response = (result: unknown, status = 200) => ({ status, headers: {},
  body: new TextEncoder().encode(JSON.stringify({ success: status === 200, result, errors: [], messages: [] })) });

it('reads and synchronizes variables on a newly created Pages project with null env_vars', async () => {
  // Captured from Cloudflare GET cor6-171r3-pages, 2026-11-17; only identities are substituted.
  const project = { id: 'project-exact', name: 'my-project', deployment_configs: {
    preview: { env_vars: null, wrangler_config_hash: null },
    production: { env_vars: null, wrangler_config_hash: null },
  } };
  let written: unknown;
  const http = createPluginHttpFixture({ async request(request) {
    if (request.method === 'PATCH') written = JSON.parse(new TextDecoder().decode(request.body));
    return response(project);
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry, activateAccount }, services: { http } });
  try {
    await expect(kit.invokeAction('pages-variables-read', { ...common, owned: [] }))
      .resolves.toEqual({ v: 1, variables: [] });
    await expect(kit.invokeAction('pages-variables-sync', { ...sync, set: [{ ...binding('COR6_QA', 'round3'), phase: 'build' }] }))
      .resolves.toMatchObject({ failures: [], owned: [{ ...owned('COR6_QA'), desiredRevision: sync.desiredRevision }],
        variables: [{ key: 'COR6_QA', present: true, owned: true }] });
    expect(written).toEqual({ deployment_configs: { production: { env_vars: {
      COR6_QA: { type: 'plain_text', value: 'round3' },
    } } } });
  } finally { await kit.dispose(); }
});

it.each(['runtime', 'build'] as const)('encodes a %s Saved Secret only in the sensitive provider write', async phase => {
  const rawToken = 'telemetry-fixture-token';
  let written: Record<string, unknown> | undefined;
  const http = createPluginHttpFixture({ async request(request) {
    if (request.method === 'PATCH') written = JSON.parse(new TextDecoder().decode(request.body));
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: {
      production: { env_vars: request.method === 'GET' ? {} : { OTEL_EXPORTER_OTLP_HEADERS: {
        type: 'secret_text', value: rawToken } } } } });
  } });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret mutation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http,
    secrets: { readSavedSecret: async () => rawToken, saveShared: unsupported, status: unsupported,
      get: unsupported, set: unsupported, delete: unsupported } } });
  try {
    const result = await kit.invokeAction('pages-variables-sync', { ...sync,
      set: [{ ...createDeploymentVariableBindingV1({ name: 'OTEL_EXPORTER_OTLP_HEADERS', phase,
        source: { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 1 } }),
        managedBy: 'telemetry', valueFormat: 'otelAuthorizationHeader' }] });
    expect(written).toMatchObject({ deployment_configs: { production: { env_vars: {
      OTEL_EXPORTER_OTLP_HEADERS: { type: 'secret_text', value: `Authorization=Bearer%20${rawToken}` } } } } });
    expect(result).toMatchObject({ failures: [], owned: [{ key: 'OTEL_EXPORTER_OTLP_HEADERS' }] });
    expect(JSON.stringify(result)).not.toContain(rawToken);
  } finally { await kit.dispose(); }
});

it.each(['daemon-root', 'portable-account'] as const)('reads only exact native Preview variable metadata through %s', async target => {
  const requests: HttpRequest[] = [];
  const previewId = '63bafce9179948688866bb22268eb1c6';
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    expect(request.method).toBe('GET');
    expect(new URL(request.url).pathname).toBe(`/client/v4/accounts/${common.providerIdentity.providerAccountId}/workers/workers/worker-exact/previews/${previewId}/deployments/latest`);
    // Official env example plus derived secret and opaque-resource cases. Both
    // representations are supplied, as documented by PreviewDeploymentConfig.
    return response({ id: 'deployment-exact', env: { ...workerPreviewEnvExample, TOKEN: { type: 'secret_text', text: 'private-echo' } },
      bindings: [...workerSettingsExample.bindings, { name: 'TOKEN', type: 'secret_text', text: 'private-echo' },
        { name: 'DB', type: 'd1', id: 'database-exact' }] });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest,
    module: target === 'daemon-root' ? entry : { ...entry, activateAccount }, services: { http } });
  try {
    await expect(kit.invokeAction('workers-variables-read', { ...common,
      providerEnvironment: { kind: 'native', selection: { kind: 'preview', scriptName: 'worker-exact', previewName: 'branch/name' } },
      preparedNative: { projectName: 'worker-exact', previewId }, owned: [owned('TOKEN')] })).resolves.toEqual({ v: 1, variables: [
      { key: 'MY_ENV_VAR', providerId: 'MY_ENV_VAR', present: true, secret: false, owned: false, drift: 'unknown' },
      { key: 'TOKEN', providerId: 'TOKEN', present: true, secret: true, owned: true, drift: 'unknown' },
    ] });
    expect(requests).toHaveLength(1);
  } finally { await kit.dispose(); }
});

it('returns a missing native Preview without reading production settings', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) { requests.push(request); return response(null, 404); } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('workers-variables-read', { ...common,
      providerEnvironment: { kind: 'native', selection: { kind: 'preview', scriptName: 'worker-exact', previewName: 'branch/name' } },
      preparedNative: { projectName: 'worker-exact', previewId: '63bafce9179948688866bb22268eb1c6' }, owned: [] }))
      .rejects.toMatchObject({ code: 'deployment_unavailable' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain('/previews/');
  } finally { await kit.dispose(); }
});

it.each<{ action: string; providerEnvironment: ProtocolJsonValue; key: string; result: unknown }>([
  { action: 'pages-variables-read', providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, key: 'foo',
    result: { id: 'project-exact', name: 'my-project', deployment_configs: { production: pagesDeploymentConfigExample } } },
  { action: 'workers-variables-read', providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
    key: 'MY_ENV_VAR', result: workerSettingsExample },
])('projects recorded official response excerpts to metadata ($action)', async ({ action, providerEnvironment, key, result }) => {
  const http = createPluginHttpFixture({ async request() { return response(result); } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction(action, { ...common, providerEnvironment, owned: [] })).resolves.toEqual({ v: 1,
      variables: [{ key, providerId: key, present: true, secret: false, owned: false, drift: 'unknown' }] });
  } finally { await kit.dispose(); }
});

// Constructed documentation-schema fixtures, not captured tenant traffic. Checked 2026-11-12:
// https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/edit/
// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/script_and_version_settings/methods/edit/
// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/secrets/methods/delete/
// Pages merge/hash preservation also follows Cloudflare's own client:
// https://raw.githubusercontent.com/cloudflare/workers-sdk/main/packages/wrangler/src/pages/secret/index.ts
it.each(['daemon-root', 'portable-account'] as const)('lists only masked Pages metadata through %s', async target => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: {
      production: { env_vars: { TOKEN: { type: 'secret_text', value: 'never-disclose' }, PLAIN: { type: 'plain_text', value: 'also-private' } } },
      preview: { env_vars: { PREVIEW: { type: 'plain_text', value: 'preview-private' } } },
    } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: target === 'daemon-root' ? entry : { ...entry, activateAccount }, services: { http } });
  try {
    const result = await kit.invokeAction('pages-variables-read', { ...common, owned: [owned('TOKEN'), owned('MISSING')] });
    expect(result).toEqual({ v: 1, variables: [
      { key: 'TOKEN', providerId: 'TOKEN', secret: true, present: true, owned: true, drift: 'unknown' },
      { key: 'PLAIN', providerId: 'PLAIN', secret: false, present: true, owned: false, drift: 'unknown' },
      { key: 'MISSING', providerId: 'MISSING', secret: true, present: false, owned: true, drift: 'changed' },
    ] });
    expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
      ['GET', `/client/v4/accounts/${common.providerIdentity.providerAccountId}/pages/projects/my-project`],
    ]);
    expect(entry.manifest.contributes.deploymentTargets?.find(target => target.id === 'pages'))
      .toMatchObject({ actions: { variables: { read: 'pages-variables-read', sync: 'pages-variables-sync' } } });
  } finally { await kit.dispose(); }
});

it.each(['production', 'preview'] as const)('patches only owned keys in the selected Pages %s arm', async arm => {
  const requests: HttpRequest[] = [];
  const configs = {
    production: { compatibility_date: '2026-01-01', wrangler_config_hash: 'production-config', env_vars: { FOREIGN: { type: 'secret_text', value: 'foreign-private' }, OLD: { type: 'plain_text', value: 'old' } } },
    preview: { compatibility_date: '2025-01-01', wrangler_config_hash: 'preview-config', env_vars: { FOREIGN: { type: 'secret_text', value: 'preview-private' }, OLD: { type: 'plain_text', value: 'old-preview' } } },
  };
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      const patch = JSON.parse(new TextDecoder().decode(request.body));
      expect(Object.keys(patch.deployment_configs)).toEqual([arm]);
      expect(patch.deployment_configs[arm].wrangler_config_hash).toBe(configs[arm].wrangler_config_hash);
      const values = patch.deployment_configs[arm].env_vars;
      expect(Object.keys(values)).toEqual(['NEW', 'OLD']);
      for (const [key, value] of Object.entries(values)) {
        if (value === null) Reflect.deleteProperty(configs[arm].env_vars, key);
        else Object.assign(configs[arm].env_vars, { [key]: value });
      }
    }
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: configs });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const result = await kit.invokeAction('pages-variables-sync', { ...sync, providerEnvironment: { kind: 'native', selection: { kind: arm } }, owned: [owned('OLD')],
      set: [binding('NEW', 'new-value')], remove: ['OLD', 'FOREIGN'] });
    expect(result).toMatchObject({ owned: [{ key: 'NEW', providerId: 'NEW', desiredRevision: 2 }], failures: [] });
    expect(configs[arm]).toMatchObject({ env_vars: { FOREIGN: { type: 'secret_text' }, NEW: { type: 'plain_text', value: 'new-value' } } });
    expect(configs[arm].env_vars).not.toHaveProperty('OLD');
    const other = arm === 'production' ? 'preview' : 'production';
    expect(configs[other].env_vars).toHaveProperty('OLD');
    expect(JSON.stringify(result)).not.toContain('private');
    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH']);
  } finally { await kit.dispose(); }
});

it('requires Use ours for foreign keys and relinquishes Keep theirs', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: { production: { env_vars: {
      FOREIGN: { type: 'plain_text', value: 'remote' }, KEEP: { type: 'secret_text', value: 'private' },
    } } } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const result = await kit.invokeAction('pages-variables-sync', { ...sync, owned: [owned('KEEP')], keepTheirs: ['KEEP'], remove: ['KEEP'],
      set: [binding('FOREIGN', 'replacement')] });
    expect(result).toMatchObject({ owned: [], failures: [
      { key: 'FOREIGN', code: 'deployment_conflict' },
    ], variables: expect.arrayContaining([{ key: 'KEEP', providerId: 'KEEP', present: true, secret: true, owned: false, drift: 'unknown' }]) });
    expect(requests.map(request => request.method)).toEqual(['GET']);
    await expect(kit.invokeAction('pages-variables-sync', { ...sync, set: [binding('FOREIGN', 'replacement')], useOurs: ['FOREIGN'] }))
      .resolves.toMatchObject({ failures: [], owned: [{ key: 'FOREIGN', providerId: 'FOREIGN', desiredRevision: 2 }] });
  } finally { await kit.dispose(); }
});

it('does not contact Pages when a mixed sync needs a client to open a Saved Secret', async () => {
  const requests: HttpRequest[] = [];
  const env = { KEEP: { type: 'plain_text', value: 'provider-owned' } };
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      const body = JSON.parse(new TextDecoder().decode(request.body));
      if (body.deployment_configs.production.env_vars.KEEP === null) Reflect.deleteProperty(env, 'KEEP');
    }
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: { production: { env_vars: env } } });
  } });
  const refused = async (): Promise<never> => { throw new PluginError({ code: 'secret_use_client_required' }); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, secrets: {
    readSavedSecret: refused, saveShared: refused, status: refused, get: refused, set: refused, delete: refused,
  } } });
  try {
    const result = await kit.invokeAction('pages-variables-sync', { ...sync, owned: [owned('KEEP')], keepTheirs: ['KEEP'], remove: ['KEEP'],
      set: [binding('GOOD', 'plain'), createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET', source: {
        kind: 'secret', ref: 'happier:shared-secret:v1:fixture', resourceRevision: 3,
      } })] });
    expect(requests).toEqual([]);
    expect(result).toMatchObject({ variables: [], failures: [{ key: 'SECRET', code: 'secret_use_client_required' }] });
    const retained = (result as { owned: ReturnType<typeof owned>[] }).owned;
    await kit.invokeAction('pages-variables-sync', { ...sync, desiredRevision: 3,
      owned: retained, remove: retained.map(row => row.key) });
    expect(env.KEEP).toEqual({ type: 'plain_text', value: 'provider-owned' });
  } finally { await kit.dispose(); }
});

it.each([
  [401, 'deployment_platform_key_refused'], [403, 'deployment_platform_key_refused'], [404, 'provider_request_failed'],
])('retains prior key ownership after a batched provider %s refusal', async (status, code) => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      const patch = JSON.parse(new TextDecoder().decode(request.body));
      if ('BAD' in patch.deployment_configs.production.env_vars) return response({}, status);
    }
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: { production: { env_vars: { EXISTING: { type: 'plain_text', value: 'kept' } } } } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('pages-variables-sync', { ...sync, owned: [owned('EXISTING')], set: [binding('GOOD', 'plain'), binding('BAD', 'plain')] }))
      .resolves.toMatchObject({ owned: [owned('EXISTING')],
        failures: [{ key: 'GOOD', code }, { key: 'BAD', code }] });
    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH']);
  } finally { await kit.dispose(); }
});

it('retains prior ownership when a received provider refusal races with cancellation', async () => {
  const controller = new AbortController();
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      const patch = JSON.parse(new TextDecoder().decode(request.body));
      if ('BAD' in patch.deployment_configs.production.env_vars) {
        controller.abort();
        return response({}, 404);
      }
    }
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: { production: { env_vars: { EXISTING: { type: 'plain_text', value: 'kept' } } } } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('pages-variables-sync', { ...sync, owned: [owned('EXISTING')], set: [binding('GOOD', 'plain'), binding('BAD', 'plain')] },
      { signal: controller.signal })).resolves.toMatchObject({ owned: [owned('EXISTING')],
      failures: [{ key: 'GOOD', code: 'provider_request_failed' }, { key: 'BAD', code: 'provider_request_failed' }] });
    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH']);
  } finally { await kit.dispose(); }
});

it('preserves every unrelated Worker binding by inheritance while changing plain variables', async () => {
  const requests: HttpRequest[] = [];
  let bindings: { name: string; type: string; text?: string; id?: string }[] = [ { name: 'FOREIGN', type: 'secret_text', text: 'private-echo' },
    { name: 'OLD', type: 'plain_text', text: 'old' }, { name: 'DB', type: 'd1', id: 'database-exact' } ];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      const bytes = request.body!;
      const form = await new Response(Uint8Array.from(bytes).buffer, { headers: { 'content-type': request.headers!['content-type']! } }).formData();
      const patch = JSON.parse(String(form.get('settings')));
      expect(patch.annotations).toEqual({ 'workers/message': 'Retain this annotation' });
      expect(patch.bindings).toContainEqual({ name: 'FOREIGN', type: 'inherit' });
      expect(patch.bindings).toContainEqual({ name: 'DB', type: 'inherit' });
      bindings = patch.bindings.map((binding: { name: string; type: string; text?: string }) => binding.type === 'inherit'
        ? bindings.find(previous => previous.name === binding.name)! : binding);
    }
    return response({ bindings, annotations: { 'workers/message': 'Retain this annotation', 'workers/triggered_by': 'upload' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const metadata = await kit.invokeAction('workers-variables-read', { ...common, owned: [owned('OLD')],
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } } });
    expect(metadata).toEqual({ v: 1, variables: [
      { key: 'FOREIGN', providerId: 'FOREIGN', secret: true, present: true, owned: false, drift: 'unknown' },
      { key: 'OLD', providerId: 'OLD', secret: false, present: true, owned: true, drift: 'unknown' },
    ] });
    const result = await kit.invokeAction('workers-variables-sync', { ...sync, providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      owned: [owned('OLD')], set: [binding('NEW', 'new')], remove: ['OLD', 'FOREIGN'] });
    expect(result).toMatchObject({ failures: [], owned: [{ key: 'NEW', providerId: 'NEW', desiredRevision: 2 }] });
    expect(bindings.map(binding => binding.name)).toEqual(['FOREIGN', 'DB', 'NEW']);
    expect(JSON.stringify(result)).not.toContain('private-echo');
    expect(requests.every(request => new URL(request.url).pathname.endsWith('/workers/scripts/worker-exact/settings'))).toBe(true);
    expect(entry.manifest.contributes.deploymentTargets?.find(target => target.id === 'workers'))
      .toMatchObject({ actions: { variables: { read: 'workers-variables-read', sync: 'workers-variables-sync' } } });
  } finally { await kit.dispose(); }
});

it.each<{ action: string; providerEnvironment: ProtocolJsonValue }>([
  { action: 'workers-variables-sync', providerEnvironment: { kind: 'native', selection: { kind: 'preview', scriptName: 'worker-exact', previewName: 'candidate' } } },
  { action: 'pages-variables-read', providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'candidate' } } },
])('refuses unsupported scope before touching production ($action)', async ({ action, providerEnvironment }) => {
  const http = createPluginHttpFixture({ async request() { throw new Error('Unsupported scope must never reach Cloudflare'); } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try { await expect(kit.invokeAction(action, { ...(action === 'pages-variables-read' ? { ...common, owned: [] } : sync), providerEnvironment }))
    .rejects.toMatchObject({ code: 'unsupported_action' }); }
  finally { await kit.dispose(); }
});

it('keeps successful per-key provenance and does not retry an unknown provider write', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PUT') {
      const body = JSON.parse(new TextDecoder().decode(request.body));
      if (body.name === 'LOST') throw new Error('Lost provider response with private body');
      if (body.name === 'DENIED') return response({}, 400);
      return response({});
    }
    return response({ bindings: [] });
  } });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret mutation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http,
    secrets: { readSavedSecret: async () => 'secret-value', saveShared: unsupported, status: unsupported,
      get: unsupported, set: unsupported, delete: unsupported } } });
  try {
    await expect(kit.invokeAction('workers-variables-sync', { ...sync,
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      set: [
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'OK', source: { kind: 'secret', ref: 'happier:shared-secret:v1:ok', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'LOST', source: { kind: 'secret', ref: 'happier:shared-secret:v1:lost', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'DENIED', source: { kind: 'secret', ref: 'happier:shared-secret:v1:denied', resourceRevision: 1 } }),
      ] }))
      .resolves.toMatchObject({ owned: [{ key: 'OK', providerId: 'OK', desiredRevision: 2 }], failures: [
        { key: 'LOST', code: 'outcome_unknown' }, { key: 'DENIED', code: 'provider_request_failed' },
      ] });
    expect(requests.map(request => request.method)).toEqual(['GET', 'PUT', 'PUT', 'PUT']);
  } finally { await kit.dispose(); }
});

it.each(['lost reply', '5xx envelope', 'response limit'])('reports unknown outcome for all keys in a single Worker replacement write (%s)', async (outcome) => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'PATCH') {
      if (outcome === '5xx envelope') return response(null, 502);
      if (outcome === 'response limit') throw new PluginError({ code: 'plugin_fetch_response_too_large' });
      throw new Error('Provider accepted FIRST, but its response was lost');
    }
    return response({ bindings: [] });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('workers-variables-sync', { ...sync, providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      set: [binding('FIRST', 'value'), binding('SECOND', 'value')] })).resolves.toMatchObject({ owned: [], failures: [
        { key: 'FIRST', code: 'outcome_unknown' }, { key: 'SECOND', code: 'outcome_unknown' },
      ] });
    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH']);
  } finally { await kit.dispose(); }
});

it.each([
  { phases: ['build'], conflict: false },
  { phases: ['build', 'runtime'], conflict: false },
  { phases: ['runtime', 'build'], conflict: false },
  { phases: ['runtime', 'build'], conflict: true },
])('does not hide unsupported Worker build rows ($phases, conflict=$conflict)', async ({ phases, conflict }) => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response({ bindings: [] });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('workers-variables-sync', { ...sync, providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      set: [...phases.map(phase => ({ ...binding('BUILD_ONLY', conflict && phase === 'build' ? 'different' : 'value'), phase })),
        binding('RUNTIME_ONLY', 'runtime-value')] })).resolves.toMatchObject({
        owned: [{ key: 'RUNTIME_ONLY', providerId: 'RUNTIME_ONLY', desiredRevision: 2 }], failures: [
        { key: 'BUILD_ONLY', code: conflict ? 'deployment_conflict' : 'deployment_content_unavailable' },
      ] });
    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH']);
  } finally { await kit.dispose(); }
});

it('deletes an owned Worker secret through the explicit secret endpoint and preserves foreign secrets', async () => {
  const requests: HttpRequest[] = [];
  let bindings = [{ name: 'OWNED', type: 'secret_text' }, { name: 'FOREIGN', type: 'secret_text' }];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method === 'DELETE') {
      expect(new URL(request.url).pathname).toBe(`/client/v4/accounts/${common.providerIdentity.providerAccountId}/workers/scripts/worker-exact/secrets/OWNED`);
      bindings = bindings.filter(binding => binding.name !== 'OWNED');
      return response(undefined);
    }
    if (request.method === 'PATCH') throw new Error('Omitting a secret in settings is not an established deletion contract');
    return response({ bindings });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('workers-variables-sync', { ...sync, providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      owned: [owned('OWNED')], remove: ['OWNED', 'FOREIGN'] })).resolves.toMatchObject({ owned: [], failures: [] });
    expect(bindings).toEqual([{ name: 'FOREIGN', type: 'secret_text' }]);
    expect(requests.map(request => request.method)).toEqual(['GET', 'DELETE']);
  } finally { await kit.dispose(); }
});

it('synchronizes only acknowledged Worker destinations and keeps the collector bearer at the HTTP boundary', async () => {
  const token = 'fixture-collector-bearer';
  const root = '/workers/observability/destinations';
  const mutations: string[] = [];
  const routes: string[] = [];
  const names = new Map<string, string>();
  let reads = 0;
  let refuseLogs = true;
  const http = createPluginHttpFixture({ async request(request) {
    const path = new URL(request.url).pathname.split('/accounts/' + common.providerIdentity.providerAccountId)[1];
    if (path !== root && !path.startsWith(root + '/')) {
      expect(request.method).toBe('GET');
      return response(null, 404);
    }
    const url = new URL(request.url);
    const page = Number(url.searchParams.get('page'));
    mutations.push(request.method + ' ' + path + (request.method === 'GET' ? ' ' + page : ''));
    if (request.method === 'GET') {
      // A destination may be beyond the first page of the account inventory.
      if (page === 1) return response(Array.from({ length: 50 }, (_, index) => ({
        slug: 'foreign-' + index, name: 'foreign-' + index, enabled: true, scripts: [],
        configuration: { type: 'logpush', logpushDataset: 'opentelemetry-traces', headers: {} },
      })));
      expect(page).toBe(2);
      return response([...names].map(([slug, name]) => ({ slug, name, enabled: true, scripts: [],
        configuration: { type: 'logpush', logpushDataset: slug === 'trace-owned' ? 'opentelemetry-traces' : 'opentelemetry-logs',
          headers: { Authorization: token } } })));
    }
    if (request.method === 'DELETE') {
      names.delete(path.split('/').at(-1)!);
      return response(null, 404);
    }
    const body = JSON.parse(new TextDecoder().decode(request.body));
    if (request.method === 'POST') {
      expect(body).toMatchObject({ enabled: false, configuration: { headers: {} } });
      expect(body.name).toMatch(new RegExp(`^happier-${sync.targetLinkId}-(logs|traces)-[0-9a-f-]{36}$`));
      expect(Object.keys(body.configuration.headers)).toEqual([]);
      // Disabled allocations have no bearer yet. The public collector rejects preflight.
      if (body.skipPreflightCheck !== true) return response(null, 400);
    } else {
      expect(body).toMatchObject({ enabled: true, configuration: { headers: { Authorization: 'Bearer ' + token }, replaceHeaders: true } });
    }
    routes.push(body.configuration.url);
    if (request.method === 'POST' && body.configuration.logpushDataset === 'opentelemetry-logs' && refuseLogs) {
      return response(null, 409);
    }
    const slug = request.method === 'POST'
      ? body.configuration.logpushDataset === 'opentelemetry-traces' ? 'trace-owned' : 'log-owned'
      : path.slice(path.lastIndexOf('/') + 1);
    if (request.method === 'POST') names.set(slug, body.name);
    return response({ name: names.get(slug), slug, enabled: body.enabled, scripts: [],
      configuration: { ...body.configuration,
        logpushDataset: body.configuration.logpushDataset ?? (slug === 'trace-owned' ? 'opentelemetry-traces' : 'opentelemetry-logs'),
        headers: { Authorization: token } } });
  } });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http,
    secrets: { readSavedSecret: async (ref, options) => {
      expect(ref).toBe('happier:shared-secret:v1:telemetry');
      expect(options?.resourceRevision).toBe(7);
      reads++;
      return token;
    }, saveShared: unsupported, status: unsupported, get: unsupported, set: unsupported, delete: unsupported } } });
  const input = { ...sync, owned: [], set: [], remove: [], useOurs: [], keepTheirs: [],
    providerIdentity: { ...common.providerIdentity, providerResourceId: 'worker-exact' },
    providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
    preparedNative: { projectName: 'worker-exact' } };
  const target = (collectorUrl: string, owned: { type: string; slug: string }[]) => ({
    owned, collectorUrl,
  });
  const collector = 'https://collector.example.test';
  const replacement = 'https://replacement.example.test';
  const bearer = { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 7 };
  const traces = { type: 'traces', slug: 'trace-owned' };
  const logs = { type: 'logs', slug: 'log-owned' };
  try {
    const first = await kit.invokeAction('workers-variables-sync', { ...input,
      telemetryDestination: { decision: 'allocate', ...target(collector, []) } });
    expect(first).toMatchObject({ telemetryDestination: { owned: [traces], configured: [],
      failures: [{ type: 'logs', code: 'deployment_conflict' }] } });
    expect(reads).toBe(0);
    expect(JSON.stringify(first)).not.toContain(token);

    refuseLogs = false;
    const allocated = await kit.invokeAction('workers-variables-sync', { ...input,
      telemetryDestination: { decision: 'allocate', ...target(replacement, [traces]) } });
    expect(allocated).toMatchObject({ telemetryDestination: { owned: [traces, logs], configured: [], failures: [] } });
    expect(reads).toBe(0);
    const moved = await kit.invokeAction('workers-variables-sync', { ...input,
      telemetryDestination: { decision: 'activate', ...target(replacement, [traces, logs]), bearer } });
    expect(moved).toMatchObject({ telemetryDestination: { owned: [traces, logs],
      configured: [{ ...traces, name: names.get(traces.slug) }, { ...logs, name: names.get(logs.slug) }], failures: [] } });
    expect(JSON.stringify(moved)).not.toContain(token);
    expect(routes).toEqual([collector + '/v1/traces', collector + '/v1/logs', replacement + '/v1/logs',
      replacement + '/v1/traces', replacement + '/v1/logs']);
    expect(await kit.invokeAction('workers-variables-sync', { ...input,
      telemetryDestination: { decision: 'remove', owned: [traces, logs] } }))
      .toMatchObject({ telemetryDestination: { owned: [], failures: [] } });
    expect(mutations).toEqual([`POST ${root}`, `POST ${root}`, `POST ${root}`,
      `GET ${root} 1`, `GET ${root} 2`, `PATCH ${root}/trace-owned`, `PATCH ${root}/log-owned`,
      `GET ${root} 1`, `GET ${root} 2`, `DELETE ${root}/trace-owned`, `DELETE ${root}/log-owned`]);
    expect(reads).toBe(1);
  } finally { await kit.dispose(); }
});

it.each(['activate', 'remove'] as const)('refuses to %s a destination named for another Link', async decision => {
  const destination = '/workers/observability/destinations';
  const requests: string[] = [];
  const readSavedSecret = vi.fn(async () => 'fixture-collector-bearer');
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
  const foreign = { slug: 'retained-slug', name: 'happier-another-link-traces-10000000-0000-4000-8000-000000000001',
    configuration: { type: 'logpush', logpushDataset: 'opentelemetry-traces', headers: {} } };
  const http = createPluginHttpFixture({ async request(request) {
    const path = new URL(request.url).pathname.split('/accounts/' + common.providerIdentity.providerAccountId)[1];
    if (!path.startsWith(destination)) return response(workerSettingsExample);
    requests.push(request.method + ' ' + path);
    if (request.method === 'GET') return response([{ ...foreign, enabled: true, scripts: [] }]);
    return response({ ...foreign, enabled: true, scripts: [] });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http,
    secrets: { readSavedSecret, saveShared: unsupported, status: unsupported, get: unsupported, set: unsupported, delete: unsupported } } });
  const owned = [{ type: 'traces', slug: foreign.slug }];
  try {
    await expect(kit.invokeAction('workers-variables-sync', { ...sync,
      providerIdentity: { ...common.providerIdentity, providerResourceId: 'worker-exact' },
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      preparedNative: { projectName: 'worker-exact' },
      telemetryDestination: { decision, owned, ...(decision === 'activate' ? {
        collectorUrl: 'https://collector.example.test',
        bearer: { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 7 },
      } : {}) },
    })).resolves.toMatchObject({ telemetryDestination: { owned, configured: [],
      failures: [{ type: 'traces', code: 'deployment_access_denied' }] } });
    expect(requests).toEqual(['GET ' + destination]);
    expect(readSavedSecret).not.toHaveBeenCalled();
  } finally { await kit.dispose(); }
});

it('reports the collector Saved Secret refusal before activating an owned Worker destination', async () => {
  const slug = 'owned-trace';
  const requests: string[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request.method ?? 'GET');
    return response([{ slug, name: 'happier-link-traces-10000000-0000-4000-8000-000000000001', enabled: false,
      configuration: { type: 'logpush', logpushDataset: 'opentelemetry-traces', headers: {} }, scripts: [] }]);
  } });
  const unused = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, secrets: {
    readSavedSecret: async () => { throw new PluginError({ code: 'secret_missing' }); },
    saveShared: unused, status: unused, get: unused, set: unused, delete: unused,
  } } });
  try {
    const result = await kit.invokeAction('workers-variables-sync', { ...sync,
      providerIdentity: { ...common.providerIdentity, providerResourceId: 'worker-exact' },
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      preparedNative: { projectName: 'worker-exact' },
      telemetryDestination: { decision: 'activate', owned: [{ type: 'traces', slug }], collectorUrl: 'https://collector.example.test',
        bearer: { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 7 } },
    });
    expect(result).toMatchObject({ telemetryDestination: {
      owned: [{ type: 'traces', slug }], configured: [], failures: [{ type: 'traces', code: 'secret_missing' }],
    } });
    expect(requests).toEqual(['GET']);
  } finally { await kit.dispose(); }
});

it.each([true, false])('opens all Worker secrets before provider I/O (custody refused: %s)', async custodyRefused => {
  const waitOrTimeout = (gate: Promise<void>) => Promise.race([gate, new Promise<void>(resolve => setTimeout(resolve, 150))]);
  let secretInFlight = 0;
  let secretPeak = 0;
  let releaseSecrets!: () => void;
  const secretGate = new Promise<void>(resolve => { releaseSecrets = resolve; });
  let writeInFlight = 0;
  let writePeak = 0;
  const writtenNames: string[] = [];
  const requests: string[] = [];

  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request.method ?? 'GET');
    if (request.method === 'GET') return response({ bindings: [] });
    writeInFlight += 1;
    writePeak = Math.max(writePeak, writeInFlight);
    try {
      const body = JSON.parse(new TextDecoder().decode(request.body));
      writtenNames.push(body.name);
      await new Promise(resolve => setTimeout(resolve, 15));
      return response({});
    } finally {
      writeInFlight -= 1;
    }
  } });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http,
    secrets: {
      async readSavedSecret(ref) {
        secretInFlight += 1;
        secretPeak = Math.max(secretPeak, secretInFlight);
        try {
          if (secretInFlight === 4) releaseSecrets();
          else await waitOrTimeout(secretGate);
          if (custodyRefused && ref.endsWith(':c')) throw new PluginError({ code: 'secret_missing' });
          if (custodyRefused && ref.endsWith(':a')) {
            await new Promise(resolve => setTimeout(resolve, 15));
            throw new PluginError({ code: 'plugin_service_unavailable' });
          }
          return `val-${ref.split(':').at(-1)}`;
        } finally {
          secretInFlight -= 1;
        }
      },
      saveShared: unsupported, status: unsupported, get: unsupported, set: unsupported, delete: unsupported,
    } } });
  try {
    const result = await kit.invokeAction('workers-variables-sync', { ...sync,
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      set: [
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_A', source: { kind: 'secret', ref: 'happier:shared-secret:v1:a', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_B', source: { kind: 'secret', ref: 'happier:shared-secret:v1:b', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_C', source: { kind: 'secret', ref: 'happier:shared-secret:v1:c', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_D', source: { kind: 'secret', ref: 'happier:shared-secret:v1:d', resourceRevision: 1 } }),
      ] });
    expect(secretPeak).toBe(4);
    if (custodyRefused) {
      expect(requests).toEqual([]);
      expect(result).toMatchObject({ owned: [], variables: [], failures: [
        { key: 'SECRET_A', code: 'plugin_secret_custody_unavailable' },
        { key: 'SECRET_C', code: 'secret_missing' },
      ] });
    } else {
      expect(writePeak).toBe(4);
      expect(writtenNames).toEqual(['SECRET_A', 'SECRET_B', 'SECRET_C', 'SECRET_D']);
      expect(result).toMatchObject({ owned: writtenNames.map(key => ({ key, providerId: key, desiredRevision: 2 })), failures: [] });
    }
  } finally { await kit.dispose(); }
});

it('sends an own __proto__ Pages variable through set and removal in separate syncs', async () => {
  const env = new Map<string, unknown>();
  const writes: Record<string, unknown>[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    if (request.method === 'PATCH') {
      const patch = JSON.parse(new TextDecoder().decode(request.body)).deployment_configs.production.env_vars;
      writes.push(patch);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) env.delete(key);
        else env.set(key, value);
      }
    }
    return response({ id: 'project-exact', name: 'my-project', deployment_configs: {
      production: { env_vars: Object.fromEntries(env) },
    } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const created = await kit.invokeAction('pages-variables-sync', { ...sync, owned: [],
      set: [binding('__proto__', 'a'), binding('NORMAL', 'b')], remove: [] });
    expect(writes[0]).toEqual({ ['__proto__']: { type: 'plain_text', value: 'a' }, NORMAL: { type: 'plain_text', value: 'b' } });
    const { owned: retained } = DeploymentTargetVariablesSyncResultV1ProtocolSchema.parse(created);
    await expect(kit.invokeAction('pages-variables-sync', { ...sync, desiredRevision: 3, owned: retained,
      set: [binding('NORMAL', 'updated')], remove: ['__proto__'] })).resolves.toMatchObject({ failures: [] });
    expect(writes[1]).toEqual({ ['__proto__']: null, NORMAL: { type: 'plain_text', value: 'updated' } });
    expect(Array.from(env.entries())).toEqual([['NORMAL', { type: 'plain_text', value: 'updated' }]]);
  } finally { await kit.dispose(); }
});

it('batches all Pages variable sets and removals into a single PATCH request (D14)', async () => {
  const requests: HttpRequest[] = [];
  let patchEnvVars: Record<string, unknown> | undefined;
  const http = createPluginHttpFixture({
    async request(request) {
      requests.push(request);
      if (request.method === 'PATCH') {
        const body = JSON.parse(new TextDecoder().decode(request.body));
        patchEnvVars = body.deployment_configs.production.env_vars;
      }
      return response({
        id: 'project-exact',
        name: 'my-project',
        deployment_configs: {
          production: {
            wrangler_config_hash: 'prod-hash',
            env_vars: {
              OLD_1: { type: 'plain_text', value: 'v1' },
              OLD_2: { type: 'plain_text', value: 'v2' },
              FOREIGN: { type: 'plain_text', value: 'keep' },
            },
          },
        },
      });
    },
  });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const result = await kit.invokeAction('pages-variables-sync', {
      ...sync,
      owned: [owned('OLD_1'), owned('OLD_2')],
      set: [binding('NEW_1', 'a'), binding('NEW_2', 'b'), binding('NEW_3', 'c')],
      remove: ['OLD_1', 'OLD_2'],
    });
    // Before D14: 1 GET + 5 sequential PATCHes. After D14: 1 GET + 1 batched PATCH.
    expect(requests.map(r => r.method)).toEqual(['GET', 'PATCH']);
    expect(patchEnvVars).toEqual({
      NEW_1: { type: 'plain_text', value: 'a' },
      NEW_2: { type: 'plain_text', value: 'b' },
      NEW_3: { type: 'plain_text', value: 'c' },
      OLD_1: null,
      OLD_2: null,
    });
    expect(result).toMatchObject({
      failures: [],
      owned: [
        { key: 'NEW_1', providerId: 'NEW_1', desiredRevision: 2 },
        { key: 'NEW_2', providerId: 'NEW_2', desiredRevision: 2 },
        { key: 'NEW_3', providerId: 'NEW_3', desiredRevision: 2 },
      ],
    });
  } finally { await kit.dispose(); }
});

it('batches Workers plain_text bindings into 1 settings PATCH and runs secret PUT/DELETE with bounded concurrency (D14)', async () => {
  const requests: HttpRequest[] = [];
  let secretInFlight = 0;
  let peakSecretInFlight = 0;
  let settingsPatched = false;
  let secretStartedBeforeSettings = false;
  let patchedBindings: Array<{ name: string; type: string; text?: string }> = [];

  const http = createPluginHttpFixture({
    async request(request) {
      requests.push(request);
      if (request.method === 'GET') {
        return response({
          bindings: [
            { name: 'OLD_PLAIN', type: 'plain_text', text: 'old' },
            { name: 'OLD_SECRET_1', type: 'secret_text' },
            { name: 'OLD_SECRET_2', type: 'secret_text' },
            { name: 'DB', type: 'd1', id: 'db-1' },
          ],
        });
      }
      if (request.method === 'PATCH') {
        const bytes = request.body!;
        const form = await new Response(Uint8Array.from(bytes).buffer, {
          headers: { 'content-type': request.headers!['content-type']! },
        }).formData();
        patchedBindings = JSON.parse(String(form.get('settings'))).bindings;
        settingsPatched = true;
        return response({ bindings: patchedBindings });
      }
      if (!settingsPatched) secretStartedBeforeSettings = true;
      secretInFlight += 1;
      peakSecretInFlight = Math.max(peakSecretInFlight, secretInFlight);
      try {
        await new Promise(resolve => setTimeout(resolve, 25));
        return response({});
      } finally {
        secretInFlight -= 1;
      }
    },
  });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret mutation'); };
  const kit = await createPluginTestkit({
    manifest: entry.manifest,
    module: entry,
    services: {
      http,
      secrets: {
        readSavedSecret: async ref => `val-${ref.split(':').at(-1)}`,
        saveShared: unsupported, status: unsupported, get: unsupported, set: unsupported, delete: unsupported,
      },
    },
  });
  try {
    const result = await kit.invokeAction('workers-variables-sync', {
      ...sync,
      providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } },
      owned: [owned('OLD_PLAIN'), owned('OLD_SECRET_1'), owned('OLD_SECRET_2')],
      set: [
        binding('PLAIN_1', 'p1'),
        binding('PLAIN_2', 'p2'),
        binding('PLAIN_3', 'p3'),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SEC_1', source: { kind: 'secret', ref: 'happier:shared-secret:v1:s1', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SEC_2', source: { kind: 'secret', ref: 'happier:shared-secret:v1:s2', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SEC_3', source: { kind: 'secret', ref: 'happier:shared-secret:v1:s3', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SEC_4', source: { kind: 'secret', ref: 'happier:shared-secret:v1:s4', resourceRevision: 1 } }),
      ],
      remove: ['OLD_PLAIN', 'OLD_SECRET_1', 'OLD_SECRET_2'],
    });
    // Before D14: 4 sequential settings PATCHes + 6 sequential secret PUT/DELETE (peak 1).
    // After D14: 1 batched settings PATCH + concurrent secret PUT/DELETE (peak >= 2, <= 6).
    expect(requests.filter(r => r.method === 'PATCH')).toHaveLength(1);
    expect(patchedBindings).toEqual([
      { name: 'OLD_SECRET_1', type: 'inherit' },
      { name: 'OLD_SECRET_2', type: 'inherit' },
      { name: 'DB', type: 'inherit' },
      { name: 'PLAIN_1', type: 'plain_text', text: 'p1' },
      { name: 'PLAIN_2', type: 'plain_text', text: 'p2' },
      { name: 'PLAIN_3', type: 'plain_text', text: 'p3' },
    ]);
    expect(secretStartedBeforeSettings).toBe(false);
    expect(peakSecretInFlight).toBeGreaterThanOrEqual(2);
    expect(peakSecretInFlight).toBeLessThanOrEqual(6);
    expect(result).toMatchObject({
      failures: [],
      owned: [
        { key: 'PLAIN_1', providerId: 'PLAIN_1', desiredRevision: 2 },
        { key: 'PLAIN_2', providerId: 'PLAIN_2', desiredRevision: 2 },
        { key: 'PLAIN_3', providerId: 'PLAIN_3', desiredRevision: 2 },
        { key: 'SEC_1', providerId: 'SEC_1', desiredRevision: 2 },
        { key: 'SEC_2', providerId: 'SEC_2', desiredRevision: 2 },
        { key: 'SEC_3', providerId: 'SEC_3', desiredRevision: 2 },
        { key: 'SEC_4', providerId: 'SEC_4', desiredRevision: 2 },
      ],
    });
  } finally { await kit.dispose(); }
});

it('reads live public Wrangler telemetry destination names on workers-variables-read when ownedTelemetryDestinations is present and omits them when absent', async () => {
  const requests: string[] = [];
  const tracesName = 'happier-link-traces-11111111-1111-4111-8111-111111111111';
  const logsName = 'happier-link-logs-22222222-2222-4222-8222-222222222222';
  const http = createPluginHttpFixture({ async request(request) {
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname.endsWith('/workers/observability/destinations')) {
      return response([
        { slug: 'trace-owned', name: tracesName },
        { slug: 'logs-owned', name: logsName },
        { slug: 'foreign-slug', name: 'other-team-destination' },
      ]);
    }
    return response({ bindings: [{ name: 'APP_ENV', type: 'plain_text', text: 'prod' }] });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  const workerEnv = { kind: 'native', selection: { kind: 'script', scriptName: 'worker-exact' } };
  try {
    const withDestinations = await kit.invokeAction('workers-variables-read', {
      ...common,
      owned: [owned('APP_ENV')],
      providerEnvironment: workerEnv,
      ownedTelemetryDestinations: [
        { type: 'traces', slug: 'trace-owned' },
        { type: 'logs', slug: 'logs-owned' },
      ],
    });
    expect(withDestinations).toEqual({
      v: 1,
      variables: [{ key: 'APP_ENV', providerId: 'APP_ENV', secret: false, present: true, owned: true, drift: 'unknown' }],
      telemetryDestinations: [
        { type: 'traces', slug: 'trace-owned', name: tracesName },
        { type: 'logs', slug: 'logs-owned', name: logsName },
      ],
    });
    expect(requests.some(req => req.includes('/workers/observability/destinations?page=1&perPage=50'))).toBe(true);

    // Foreign-named or absent slugs are never leaked as owned telemetryDestinations.
    const withForeignAndMissing = await kit.invokeAction('workers-variables-read', {
      ...common,
      owned: [],
      providerEnvironment: workerEnv,
      ownedTelemetryDestinations: [
        { type: 'traces', slug: 'foreign-slug' },
        { type: 'logs', slug: 'deleted-slug' },
      ],
    });
    expect(withForeignAndMissing).toEqual({
      v: 1,
      variables: [{ key: 'APP_ENV', providerId: 'APP_ENV', secret: false, present: true, owned: false, drift: 'unknown' }],
      telemetryDestinations: [],
    });

    // Absent or empty ownedTelemetryDestinations omits telemetryDestinations and skips the destinations API call.
    requests.length = 0;
    const withoutDestinations = await kit.invokeAction('workers-variables-read', {
      ...common,
      owned: [],
      providerEnvironment: workerEnv,
    });
    expect(withoutDestinations).toEqual({
      v: 1,
      variables: [{ key: 'APP_ENV', providerId: 'APP_ENV', secret: false, present: true, owned: false, drift: 'unknown' }],
    });
    expect('telemetryDestinations' in (withoutDestinations as Record<string, unknown>)).toBe(false);
    expect(requests.some(req => req.includes('/workers/observability/destinations'))).toBe(false);
  } finally { await kit.dispose(); }
});
