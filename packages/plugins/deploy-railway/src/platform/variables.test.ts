import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { definePlugin, DeploymentTargetVariablesSyncResultV1ProtocolSchema, PluginError } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it, vi } from 'vitest';
import { railwayHostAccess, railwayIdentity } from './account.js';
import { variableActions } from './variables.js';

const plugin = definePlugin({
  ...railwayIdentity,
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  hostAccess: railwayHostAccess,
  actions: variableActions,
});

const projectId = 'project-exact';
const environmentId = 'environment-exact';
const serviceId = 'service-exact';
const account = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'fixture' };
const readInput = { v: 1, serverId: 'home', environmentId: 'happier-environment', expectedRevision: 1,
  targetLinkId: 'link', expectedTargetLinkRevision: 1, credentialRef: account,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
    consumer: { pluginId: plugin.manifest.id, localId: 'inspect' }, purpose: 'cloud-api' }, target: { kind: 'account', account } },
  providerIdentity: { providerAccountId: projectId, providerResourceId: serviceId, providerEnvironment: environmentId },
  providerEnvironment: { kind: 'native', selection: { projectId, environmentId, serviceId } } };
const syncInput = { ...readInput, desiredRevision: 2, owned: [], set: [], remove: [], useOurs: [], keepTheirs: [] };
const oldRevision = '2026-11-19T10:00:00.000Z';
const newRevision = '2026-11-20T10:00:00.000Z';
const ownership = (key: string, providerId: string, providerRevision = oldRevision) => ({ key, providerId, providerRevision, desiredRevision: 1 });
const binding = (name: string) => createDeploymentVariableBindingV1({ phase: 'runtime', name, source: { kind: 'value', value: 'plain-value' } });
const variable = (name: string, id: string, props = {}) => ({ name, id, serviceId, isSealed: false, updatedAt: oldRevision, ...props });

// Constructed vectors from Railway's public Environment.variables and Variable
// schemas. The value field is an unexpected response echo and must be dropped.
const page = (nodes: ReturnType<typeof variable>[], endCursor: string | null = null) => ({
  environment: { id: environmentId, projectId, variables: { edges: nodes.map(node => ({ node })),
    pageInfo: { hasNextPage: endCursor !== null, endCursor } } },
});

const response = (data: unknown, status = 200) => ({ status, headers: {},
  body: new TextEncoder().encode(JSON.stringify({ data })) });

function boundary(replies: ReadonlyArray<ReturnType<typeof response> | Error>) {
  const requests: { query: string; variables: unknown }[] = [];
  const credentials: Parameters<HttpService['request']>[0]['credentialBinding'][] = [];
  const http = createPluginHttpFixture({ async request(request) {
    const reply = replies[requests.length];
    requests.push(JSON.parse(new TextDecoder().decode(request.body)));
    credentials.push(request.credentialBinding);
    if (!reply || reply instanceof Error) throw reply ?? new Error('Unexpected Railway request');
    return reply;
  } });
  return { http, requests, credentials };
}

it('reads only metadata in the exact service, distinguishing sealed, replaced, and absent variables', async () => {
  const fakePrivateValue = 'private-provider-value';
  const h = boundary([
    response(page([variable('SEALED', 'sealed-id', { isSealed: true, value: fakePrivateValue }),
      variable('SHARED', 'shared-id', { serviceId: null })], 'next')),
    response(page([variable('OTHER', 'other-id', { serviceId: 'other-service' }),
      variable('REPLACED', 'replacement-id', { updatedAt: newRevision })])),
  ]);
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
  try {
    const result = await kit.invokeAction('variables-read', { ...readInput, owned: [
      ownership('SEALED', 'sealed-id'), ownership('REPLACED', 'retired-id'), ownership('MISSING', 'absent-id'),
    ] });
    expect(result).toEqual({ v: 1, variables: [
      { key: 'SEALED', providerId: 'sealed-id', providerRevision: oldRevision, present: true, secret: true, owned: true, drift: 'current' },
      { key: 'REPLACED', providerId: 'replacement-id', providerRevision: newRevision, present: true, secret: false, owned: false, drift: 'unknown' },
      { key: 'MISSING', providerId: 'absent-id', present: false, secret: true, owned: true, drift: 'changed' },
    ] });
    expect(h.requests.map(request => request.variables)).toEqual([
      { projectId, environmentId, after: null }, { projectId, environmentId, after: 'next' },
    ]);
    expect(h.requests.every(({ query }) => query.includes('isSealed') && !/\bvalue\b/.test(query))).toBe(true);
    expect(h.credentials[0]).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'cloud-api', method: 'POST' });
    expect(JSON.stringify(result)).not.toContain(fakePrivateValue);
  } finally { await kit.dispose(); }
});

it('merges reviewed values in one request, reconciles ownership, and deletes only exact owned keys', async () => {
  const rawToken = 'test-saved-telemetry-token';
  const ref = 'happier:shared-secret:v1:telemetry';
  const sealed = variable('SEALED', 'sealed-id', { isSealed: true });
  const changed = variable('CHANGED', 'changed-id', { updatedAt: newRevision });
  const replacement = variable('REPLACED', 'replacement-id');
  const reviewedOverwrite = variable('REVIEWED', 'reviewed-id');
  const h = boundary([
    response(page([sealed, changed, replacement, reviewedOverwrite, variable('DELETE', 'delete-id'), variable('FOREIGN', 'foreign-id')])),
    response({ variableCollectionUpsert: true }),
    response({ environmentPatchCommit: 'patch-acknowledgement' }),
    response({ workflowStatus: { status: 'Complete' } }),
    response(page([sealed, changed, replacement, { ...reviewedOverwrite, updatedAt: newRevision }, variable('FOREIGN', 'foreign-id'),
      variable('OTEL_EXPORTER_OTLP_HEADERS', 'headers-id', { updatedAt: newRevision }), variable('REGION', 'region-id')])),
  ]);
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret mutation'); };
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http,
    secrets: { async readSavedSecret(requestedRef, requested) {
      expect(requestedRef).toBe(ref);
      expect(requested?.resourceRevision).toBe(3);
      return rawToken;
    }, get: unsupported, set: unsupported, delete: unsupported, status: unsupported, saveShared: unsupported },
  } });
  try {
    const result = await kit.invokeAction('variables-sync', { ...syncInput,
      owned: [ownership('SEALED', 'sealed-id'), ownership('CHANGED', 'changed-id'),
        ownership('DELETE', 'delete-id'), ownership('REPLACED', 'retired-id')],
      keepTheirs: ['SEALED'], useOurs: ['REVIEWED'], set: [binding('CHANGED'), binding('FOREIGN'), binding('REVIEWED'), { ...binding('REGION'), phase: 'build' },
        { ...createDeploymentVariableBindingV1({ phase: 'build', name: 'OTEL_EXPORTER_OTLP_HEADERS',
          source: { kind: 'secret', ref, resourceRevision: 3 } }), valueFormat: 'otelAuthorizationHeader' }],
      remove: ['SEALED', 'DELETE', 'REPLACED', 'UNKNOWN'],
    });
    expect(result).toMatchObject({ v: 1, owned: [ownership('CHANGED', 'changed-id'),
      { ...ownership('REVIEWED', 'reviewed-id', newRevision), desiredRevision: 2 },
      { ...ownership('REGION', 'region-id'), desiredRevision: 2 },
      { ...ownership('OTEL_EXPORTER_OTLP_HEADERS', 'headers-id', newRevision), desiredRevision: 2 }],
      failures: [{ key: 'CHANGED', code: 'deployment_conflict' }, { key: 'FOREIGN', code: 'deployment_conflict' }],
      variables: expect.arrayContaining([
        expect.objectContaining({ key: 'SEALED', owned: false, secret: true }),
        expect.objectContaining({ key: 'REPLACED', owned: false, present: true }),
        expect.objectContaining({ key: 'OTEL_EXPORTER_OTLP_HEADERS', owned: true, secret: false, drift: 'current' }),
      ]),
    });
    expect(h.requests.slice(1).map(request => request.variables)).toEqual([
      { input: { projectId, environmentId, serviceId, replace: false, skipDeploys: true,
        variables: { REVIEWED: 'plain-value', REGION: 'plain-value', OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer%20${rawToken}` } } },
      { environmentId, patch: { services: { [serviceId]: { variables: { DELETE: null } } } } },
      { workflowId: 'patch-acknowledgement' },
      { projectId, environmentId, after: null },
    ]);
    expect(h.requests[2].query).toMatch(/environmentPatchCommit\(.*skipDeploys: true/);
    expect(JSON.stringify(result)).not.toContain(rawToken);
    expect(JSON.stringify(result)).not.toContain('plain-value');
  } finally { await kit.dispose(); }
});

it.each(['unacknowledged write', 'failed metadata read', 'missing key after acknowledgement'] as const)(
  'preserves observed ownership and reports an unknown outcome on %s', async failure => {
    const fakePrivateValue = 'private-transport-diagnostic';
    const before = response(page([]));
    const lost = new Error(fakePrivateValue);
    const h = boundary(failure === 'unacknowledged write' ? [before, lost] :
      [before, response({ variableCollectionUpsert: true }), failure === 'failed metadata read' ? lost : before]);
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
    try {
      const result = await kit.invokeAction('variables-sync', { ...syncInput, set: [binding('REGION')] });
      expect(result).toEqual({ v: 1, variables: [], owned: [], failures: [{ key: 'REGION', code: 'outcome_unknown' }] });
      expect(h.requests.filter(request => request.query.includes('mutation'))).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain(fakePrivateValue);
    } finally { await kit.dispose(); }
  },
);

it.each([
  [null, 'provider_request_failed'],
  [{ variableCollectionUpsert: true }, 'outcome_unknown'],
])('distinguishes GraphQL validation rejection from partial data (%j)', async (data, code) => {
  const h = boundary([response(page([])), {
    status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      data, errors: [{ message: 'Invalid variable', extensions: { code: 'BAD_USER_INPUT' } }],
    })),
  }]);
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
  try {
    expect(await kit.invokeAction('variables-sync', { ...syncInput, set: [binding('REGION')] }))
      .toMatchObject({ failures: [{ key: 'REGION', code }] });
    expect(h.requests).toHaveLength(2);
  } finally { await kit.dispose(); }
});

it('refuses to mutate when Railway does not confirm the exact environment and project', async () => {
  const before = page([variable('KEEP', 'keep-id')]);
  const h = boundary([response({ environment: { ...before.environment, projectId: 'another-project' } })]);
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
  try {
    await expect(kit.invokeAction('variables-sync', { ...syncInput, set: [binding('REGION')],
      owned: [ownership('KEEP', 'keep-id')], remove: ['KEEP'],
    })).rejects.toMatchObject({ code: 'provider_response_invalid' });
    expect(h.requests).toHaveLength(1);
  } finally { await kit.dispose(); }
});

it('settles two syncs of the same values even when service metadata stays unchanged', async () => {
  const existing = variable('UNCHANGED', 'existing-id');
  const retained = ownership('UNCHANGED', 'existing-id');
  const settled = response(page([existing, variable('NEW', 'new-id', { updatedAt: newRevision }),
    variable('UNCHANGED', 'foreign-id', { serviceId: 'other-service', updatedAt: newRevision })]));
  const acknowledged = response({ variableCollectionUpsert: true });
  const h = boundary([response(page([existing])), acknowledged, settled, settled, acknowledged, settled]);
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
  try {
    const set = [binding('UNCHANGED'), binding('NEW')];
    const owned = [
      { ...retained, desiredRevision: syncInput.desiredRevision },
      { ...ownership('NEW', 'new-id', newRevision), desiredRevision: syncInput.desiredRevision },
    ];
    const first = DeploymentTargetVariablesSyncResultV1ProtocolSchema.parse(
      await kit.invokeAction('variables-sync', { ...syncInput, owned: [retained], set }),
    );
    expect(first).toMatchObject({ owned, failures: [] });
    const second = await kit.invokeAction('variables-sync', { ...syncInput, owned: first.owned, set });
    expect(second).toMatchObject({ owned, failures: [] });
    expect(h.requests.filter(request => request.query.includes('mutation')).map(request => request.variables)).toEqual([
      { input: { projectId, environmentId, serviceId, replace: false, skipDeploys: true,
        variables: { UNCHANGED: 'plain-value', NEW: 'plain-value' } } },
      { input: { projectId, environmentId, serviceId, replace: false, skipDeploys: true,
        variables: { UNCHANGED: 'plain-value', NEW: 'plain-value' } } },
    ]);
  } finally { await kit.dispose(); }
});

it.each([
  { name: 'reconciles delayed success after Railway first reports the workflow missing',
    statuses: ['NotFound', 'Running', 'Complete'], failure: null, statusReads: 3 },
  { name: 'retains ownership on delayed provider failure',
    statuses: ['Running', 'Error'], failure: 'provider_request_failed', statusReads: 2 },
  { name: 'retains ownership when status access is denied after the accepted mutation',
    statuses: [403], failure: 'outcome_unknown', statusReads: 1 },
  { name: 'retains ownership when the Railway workflow wait is exhausted',
    statuses: ['Running'], failure: 'outcome_unknown', statusReads: 120 },
  { name: 'reconciles success on the last Railway workflow attempt',
    statuses: [...Array.from({ length: 119 }, () => 'Running'), 'Complete'], failure: null, statusReads: 120 },
])('Railway removal workflow $name', async ({ statuses, failure, statusReads }) => {
  const owned = [ownership('REMOVE_ME', 'remove-id')];
  let completed = false;
  const workflowIds: unknown[] = [];
  let metadataReads = 0;
  let commits = 0;
  const http = createPluginHttpFixture({
    async request(request) {
      const { query, variables } = JSON.parse(new TextDecoder().decode(request.body)) as {
        query: string; variables: { workflowId?: string };
      };
      if (query.includes('environmentPatchCommit')) {
        commits += 1;
        return response({ environmentPatchCommit: 'patch-ack' });
      }
      if (query.includes('workflowStatus')) {
        const status = statuses[Math.min(workflowIds.length, statuses.length - 1)];
        workflowIds.push(variables.workflowId);
        if (status === 403) return response(null, status);
        completed = status === 'Complete';
        return response({ workflowStatus: { status, error: 'private-provider-diagnostic' } });
      }
      metadataReads += 1;
      return response(page(completed ? [] : [variable('REMOVE_ME', 'remove-id')]));
    },
  });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http } });
  const realSetTimeout = globalThis.setTimeout;
  const delay = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
    realSetTimeout(run, ms === 1_000 ? 0 : ms)) as typeof setTimeout);
  try {
    const result = await kit.invokeAction('variables-sync', { ...syncInput, owned, remove: ['REMOVE_ME'] });
    expect(result).toMatchObject(failure ? {
      owned, failures: [{ key: 'REMOVE_ME', code: failure }],
      variables: [{ key: 'REMOVE_ME', present: true, owned: true }],
    } : { owned: [], failures: [], variables: [] });
    expect(workflowIds).toHaveLength(statusReads);
    expect(new Set(workflowIds)).toEqual(new Set(['patch-ack']));
    expect(commits).toBe(1);
    expect(metadataReads).toBe(failure ? 1 : 2);
    expect(JSON.stringify(result)).not.toContain('private-provider-diagnostic');
  } finally {
    delay.mockRestore();
    await kit.dispose();
  }
});

it('stops observing the Railway removal workflow when the invocation is cancelled', async () => {
  const owned = [ownership('REMOVE_ME', 'remove-id')];
  const controller = new AbortController();
  const reason = new Error('test invocation cancelled');
  let statusReads = 0;
  let metadataReads = 0;
  const http = createPluginHttpFixture({
    async request(request) {
      const { query } = JSON.parse(new TextDecoder().decode(request.body)) as { query: string };
      if (query.includes('environmentPatchCommit')) return response({ environmentPatchCommit: 'patch-ack' });
      if (query.includes('workflowStatus')) {
        statusReads += 1;
        setTimeout(() => controller.abort(reason), 1);
        return response({ workflowStatus: { status: 'Running' } });
      }
      metadataReads += 1;
      return response(page([variable('REMOVE_ME', 'remove-id')]));
    },
  });
  vi.useFakeTimers();
  try {
    const pending = variableActions['variables-sync'].run(
      { ...syncInput, owned, remove: ['REMOVE_ME'] },
      { services: { http }, now: Date.now, signal: controller.signal },
    );
    await Promise.all([expect(pending).rejects.toBe(reason), vi.runAllTimersAsync()]);
    expect(statusReads).toBe(1);
    expect(metadataReads).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps ownership when the removal workflow completes but the variable is still visible on Railway', async () => {
  const before = response(page([variable('PENDING', 'pending-id')]));
  const owned = [ownership('PENDING', 'pending-id')];
  const h = boundary([before, response({ environmentPatchCommit: 'pending-patch' }),
    response({ workflowStatus: { status: 'Complete' } }), before]);
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http: h.http } });
  try {
    const result = await kit.invokeAction('variables-sync', { ...syncInput, owned, remove: ['PENDING'] });
    expect(result).toMatchObject({ owned, failures: [{ key: 'PENDING', code: 'outcome_unknown' }],
      variables: [{ key: 'PENDING', present: true, owned: true }],
    });
    expect(h.requests.filter(request => request.query.includes('mutation'))).toHaveLength(1);
  } finally { await kit.dispose(); }
});

it.each([true, false])('opens Saved Secrets in parallel before Railway GraphQL (custody refused: %s)', async custodyRefused => {
  const h = boundary([
    response(page([])),
    response({ variableCollectionUpsert: true }),
    response(page([
      variable('SECRET_A', 'a-id', { isSealed: true, updatedAt: newRevision }),
      variable('SECRET_B', 'b-id', { isSealed: true, updatedAt: newRevision }),
    ])),
  ]);
  let inFlight = 0;
  let peak = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected secret mutation'); };
  const kit = await createPluginTestkit({
    manifest: plugin.manifest,
    module: plugin,
    services: {
      http: h.http,
      secrets: {
        async readSavedSecret(ref) {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          try {
            if (ref === 'happier:shared-secret:v1:a') {
              await Promise.race([firstGate, new Promise<void>(resolve => setTimeout(resolve, 150))]);
              if (custodyRefused) throw new PluginError({ code: 'secret_missing' });
              return 'val-a';
            }
            releaseFirst();
            return 'val-b';
          } finally {
            inFlight -= 1;
          }
        },
        get: unsupported, set: unsupported, delete: unsupported, status: unsupported, saveShared: unsupported,
      },
    },
  });
  try {
    const result = await kit.invokeAction('variables-sync', {
      ...syncInput,
      set: [
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_A', source: { kind: 'secret', ref: 'happier:shared-secret:v1:a', resourceRevision: 1 } }),
        createDeploymentVariableBindingV1({ phase: 'runtime', name: 'SECRET_B', source: { kind: 'secret', ref: 'happier:shared-secret:v1:b', resourceRevision: 1 } }),
      ],
    });
    expect(peak).toBe(2);
    if (custodyRefused) {
      expect(h.requests).toEqual([]);
      expect(result).toMatchObject({ owned: [], variables: [], failures: [{ key: 'SECRET_A', code: 'secret_missing' }] });
      return;
    }
    expect(result).toMatchObject({ failures: [], owned: [
      { ...ownership('SECRET_A', 'a-id', newRevision), desiredRevision: 2 },
      { ...ownership('SECRET_B', 'b-id', newRevision), desiredRevision: 2 },
    ] });
    expect(Object.keys((h.requests[1].variables as { input: { variables: Record<string, string> } }).input.variables)).toEqual(['SECRET_A', 'SECRET_B']);
  } finally { await kit.dispose(); }
});

it('runs upsertServiceVariables and environmentPatchCommit concurrently in 1 wave when both edits and removals are present (DN6)', async () => {
  let mutationInFlight = 0;
  let peakMutations = 0;
  let releaseUpsert!: () => void;
  const upsertGate = new Promise<void>(resolve => { releaseUpsert = resolve; });
  let reads = 0;

  const http = createPluginHttpFixture({
    async request(request) {
      const parsed = JSON.parse(new TextDecoder().decode(request.body)) as { query: string };
      if (parsed.query.includes('workflowStatus')) return response({ workflowStatus: { status: 'Complete' } });
      if (!parsed.query.includes('mutation')) {
        reads += 1;
        return reads === 1
          ? response(page([variable('REMOVE_ME', 'remove-id')]))
          : response(page([variable('ADD_ME', 'add-id', { updatedAt: newRevision })]));
      }
      mutationInFlight += 1;
      peakMutations = Math.max(peakMutations, mutationInFlight);
      try {
        if (parsed.query.includes('variableCollectionUpsert')) {
          await Promise.race([upsertGate, new Promise<void>(resolve => setTimeout(resolve, 150))]);
          return response({ variableCollectionUpsert: true });
        }
        releaseUpsert();
        return response({ environmentPatchCommit: 'patch-ack' });
      } finally {
        mutationInFlight -= 1;
      }
    },
  });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http } });
  try {
    const result = await kit.invokeAction('variables-sync', {
      ...syncInput,
      owned: [ownership('REMOVE_ME', 'remove-id')],
      set: [binding('ADD_ME')],
      remove: ['REMOVE_ME'],
    });
    expect(peakMutations).toBe(2);
    expect(result).toMatchObject({
      failures: [],
      owned: [{ ...ownership('ADD_ME', 'add-id', newRevision), desiredRevision: 2 }],
    });
  } finally { await kit.dispose(); }
});
