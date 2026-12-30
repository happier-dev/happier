import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit, type PluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { DOCKER_SANDBOXES_PLUGIN } from '../manifest.js';
import { DOCKER_ACCOUNT_SERVICE } from '../machine/dockerAccount.js';
import { sandboxFixture, endpointCredentialFixture, conflictFixture } from './fixtures.js';
import { createCloudClient, type CloudContext } from './nativeClient.js';
import { RECONCILIATION } from './schemas.js';

const resource = { sandboxName: sandboxFixture.name };
const launch = { imageRef: 'ubuntu:24.04', cpus: 2, memoryMib: 4096, timeoutSeconds: 3600 };
const json = (value: unknown, status = 200) => ({ status, body: new TextEncoder().encode(JSON.stringify(value)), headers: { 'content-type': 'application/json' } });
function vendor(options: { loseCreate?: boolean; createStatus?: number; pending?: boolean; incompleteCreate?: boolean; rateLimitedRead?: boolean; deleteStatus?: number; refusal?: number; mismatch?: boolean;
  failed?: boolean; exactRead?: 'typed404' | 'generic404'; removeOnDelete?: boolean; failExchangeAfterCheck?: boolean; missingAccessToken?: boolean;
  emptyList?: boolean; largeInventory?: boolean; requester?: string; rejectManagementOnce?: boolean; rejectEndpointOnce?: boolean } = {}) {
  const requests: HttpRequest[] = [];
  const run = vi.fn(); const dependency = vi.fn(); let status = options.failed ? 'failed' : options.pending ? 'creating' : 'running';
  let removed = false, exchanges = 0;
  let rateLimitedRead = options.rateLimitedRead;
  let rejectManagement = options.rejectManagementOnce;
  let rejectEndpoint = options.rejectEndpointOnce;
  const requester = options.requester ?? 'fixture';
  const http = vi.fn(async (request: HttpRequest): Promise<HttpResponse> => {
    requests.push(request); const url = new URL(request.url);
    if (url.hostname === 'hub.docker.com') return { ...(++exchanges > 1 && options.failExchangeAfterCheck
      ? json({ code: 'unavailable' }, 503) : json(options.missingAccessToken ? {} : { access_token: requester + '-management-token' })), finalUrl: request.url };
    const response = (() => {
      if (options.refusal) return json({ code: 'permissionDenied', message: 'private fixture-scoped-token' }, options.refusal);
      if (url.pathname.endsWith('/restore')) return json(sandboxFixture, 201);
      if (url.pathname.endsWith('/endpoint-credentials')) return json({ ...endpointCredentialFixture,
        token: requester + '-scoped-token',
        permissions: JSON.parse(new TextDecoder().decode(request.body)).permissions,
        expireTime: new Date(Date.now() + 60_000).toISOString(),
        ...(options.mismatch ? { audience: 'other-sandbox' } : {}) });
      if (url.hostname === 'sandbox.invalid') {
        if (rejectEndpoint) { rejectEndpoint = false; return json({ code: 'unauthenticated' }, 401); }
        if (url.pathname.endsWith('/files/content')) return { status: 204, headers: {}, body: new Uint8Array() };
        const body = JSON.parse(new TextDecoder().decode(request.body));
        const output = body.cmd[0] === 'mktemp' ? '/tmp/private-fixture\n'
          : body.cmd.join(' ').includes('uname') ? 'Linux\nx86_64\n/root\n' : undefined;
        return json({ exitCode: 0, stdout: output === undefined ? '/wA=' : Buffer.from(output).toString('base64'), stderr: 'gA==', incomplete: output === undefined });
      }
      if (rejectManagement) { rejectManagement = false; return json({ code: 'unauthenticated' }, 401); }
      if (request.method === 'DELETE') {
        removed = options.removeOnDelete === true;
        return { status: options.deleteStatus ?? 204, body: new Uint8Array(), headers: {} };
      }
      if (url.pathname.endsWith('/stop')) { status = 'stopping'; return json({ ...sandboxFixture, core: { ...sandboxFixture.core, status } }, 202); }
      if (url.pathname.endsWith('/sandboxes') && request.method === 'POST') {
        if (options.loseCreate) throw new Error('private fixture-management-token');
        if (options.createStatus === 409) return json(conflictFixture, 409);
        if (options.createStatus === 429) return json({ code: 'resourceExhausted' }, 429);
        if (options.incompleteCreate) return json({ name: sandboxFixture.name, uid: sandboxFixture.uid }, 202);
        return json({ ...sandboxFixture, core: { ...sandboxFixture.core, status } }, options.pending ? 202 : 201);
      }
      if (url.pathname.endsWith('/sandboxes')) {
        if (options.emptyList) return json({});
        if (!options.largeInventory) return json({ sandboxes: [sandboxFixture] });
        const sandboxes = Array.from({ length: 125 }, (_, index) => ({
          ...sandboxFixture, name: 'sandboxes/other-' + index, uid: 'other-' + index, displayName: 'other-' + index,
        })).concat({ ...sandboxFixture, displayName: 'happier-9faf6c23ca198bab1dd6389f65d065747773421c0fb0b150a0136c9e' });
        const filter = url.searchParams.get('filter');
        const matches = filter ? sandboxes.filter(item => 'display_name=' + item.displayName === filter) : sandboxes;
        const offset = Number(url.searchParams.get('pageToken') ?? 0);
        const pageSize = Number(url.searchParams.get('pageSize') ?? 25);
        return json({ sandboxes: matches.slice(offset, offset + pageSize),
          ...(offset + pageSize < matches.length ? { nextPageToken: String(offset + pageSize) } : {}) });
      }
      if (removed || options.exactRead === 'typed404') return json({ code: 'notFound' }, 404);
      if (options.exactRead === 'generic404') return json({}, 404);
      if (rateLimitedRead) { rateLimitedRead = false; return json({ code: 'resourceExhausted' }, 429); }
      return json({ ...sandboxFixture, core: { ...sandboxFixture.core, status,
        ...(options.failed ? { endpoint: undefined } : {}) } });
    })();
    return { ...response, finalUrl: request.url };
  });
  // Only real system boundaries (credential store, vendor HTTP, processes and
  // dependency inventory) are substituted; Action admission/schemas stay real.
  const services = { http: { request: http }, exec: { run }, managedServices: { dependencies: { status: dependency } },
    connectedAccounts: { getBinding: async () => ({ account: { service: DOCKER_ACCOUNT_SERVICE, accountId: requester + '-account' } }),
      materialize: async () => ({ kind: 'environment', env: { DOCKER_ID: requester + '-user', DOCKER_PAT: requester + '-pat' } }) },
  } as unknown as PluginTestServicesFixture;
  return { requests, run, dependency, services };
}
function admittedClient(h: ReturnType<typeof vendor>) {
  return createCloudClient({ signal: new AbortController().signal, invokedAtMs: 0,
    services: h.services as unknown as CloudContext['services'] });
}
async function withVendor(options: Parameters<typeof vendor>[0], test: (h: ReturnType<typeof vendor>, invoke: PluginTestkit['invokeAction']) => Promise<void>) {
  const h = vendor(options);
  const kit = await createPluginTestkit({ manifest: DOCKER_SANDBOXES_PLUGIN.manifest, module: DOCKER_SANDBOXES_PLUGIN, services: h.services });
  try { await test(h, (id, input) => kit.invokeAction(id, input, { surface: 'plugin' })); }
  finally { await kit.dispose(); }
}

describe('Docker cloud through registered Actions and vendor HTTP', () => {
  it('accepts an empty account inventory with the optional page array omitted', async () => {
    await withVendor({ emptyList: true }, async (_h, invoke) => {
      expect(await invoke('cloud-check', {})).toMatchObject({ available: true });
    });
  });
  it('binds a failed allocation and keeps its exact resource through guest failure and deletion', async () => {
    await withVendor({ failed: true, removeOnDelete: true }, async (h, invoke) => {
      const managedId = 'managed-fixture';
      const acquired = RECONCILIATION.result.parse(await invoke('cloud-acquire', { launch, managedId }));
      expect(acquired).toMatchObject({ kind: 'bound', resource: { origin: 'created', value: resource } });
      if (acquired.kind !== 'bound') throw new Error('Missing bound resource');
      const input = { resource: acquired.resource.value };
      const reconcile = { nativeOperation: { managedId, launch, ...acquired.resource.value } };
      await expect(invoke('cloud-exec', { ...input, argv: ['true'] })).rejects.toMatchObject({ code: 'docker_cloud_failed' });
      expect(await invoke('cloud-reconcile', reconcile)).toEqual(acquired);
      expect(await invoke('cloud-inspect', input)).toMatchObject({ availability: 'present', storage: 'retained' });
      const start = h.requests.length;
      expect(await invoke('cloud-destroy', input)).toEqual({ kind: 'confirmed' });
      expect(h.requests.slice(start).filter(r => r.url.endsWith('/sandboxes/fixture')).map(r => r.method))
        .toEqual(['GET', 'DELETE', 'GET']);
      expect(await invoke('cloud-inspect', input)).toMatchObject({ availability: 'absent' });
      expect(await invoke('cloud-reconcile', reconcile)).toEqual({ kind: 'rejected', code: 'managed_not_found' });
    });
  });
  it('returns the terminal Docker failure on first exec without requesting guest credentials', async () => {
    await withVendor({ failed: true }, async (h, invoke) => {
      await expect(invoke('cloud-exec', { resource, argv: ['true'] })).rejects.toMatchObject({ code: 'docker_cloud_failed' });
      expect(h.requests.filter(request => new URL(request.url).hostname !== 'hub.docker.com')
        .map(request => [request.method, new URL(request.url).pathname])).toEqual([['GET', '/sandboxes/v1/sandboxes/fixture']]);
    });
  });
  it('confirms Destroy for an exact typed absence without dispatching Delete', async () => {
    await withVendor({ exactRead: 'typed404' }, async (h, invoke) => {
      const nativeOperation = { managedId: 'managed-fixture', launch, ...resource };
      expect(await invoke('cloud-destroy', { nativeOperation })).toEqual({ kind: 'confirmed' });
      expect(h.requests.filter(r => r.url.endsWith('/sandboxes/fixture')).map(r => r.method)).toEqual(['GET']);
    });
  });
  it('retains ambiguity when a generic 404 or empty correlation search cannot prove absence', async () => {
    await withVendor({ exactRead: 'generic404', emptyList: true }, async (h, invoke) => {
      const correlation = { managedId: 'managed-fixture', requestId: 'fixture-request', launch };
      const nativeOperation = { managedId: correlation.managedId, launch, ...resource };
      expect(await invoke('cloud-reconcile', { nativeOperation })).toMatchObject({ kind: 'pending' });
      expect(await invoke('cloud-destroy', { nativeOperation })).toMatchObject({ kind: 'unknown' });
      expect(await invoke('cloud-reconcile', { correlation })).toMatchObject({ kind: 'unknown' });
      expect(h.requests.some(r => r.method === 'DELETE')).toBe(false);
    });
  });
  it('refuses before allocation when the independent Hub exchange fails after Check', async () => {
    await withVendor({ failExchangeAfterCheck: true }, async (h, invoke) => {
      expect(await invoke('cloud-check', {})).toMatchObject({ available: true });
      expect(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' }))
        .toEqual({ kind: 'rejected', code: 'docker_cloud_unavailable' });
      expect(h.requests.filter(r => new URL(r.url).hostname === 'connect.docker.com').map(r => r.method)).toEqual(['GET']);
    });
  });
  it('refuses before allocation when Hub responds without a management token', async () => {
    await withVendor({ missingAccessToken: true }, async (h, invoke) => {
      expect(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' }))
        .toEqual({ kind: 'rejected', code: 'docker_cloud_invalid_response' });
      expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([['POST', '/v2/auth/token']]);
    });
  });
  it('checks sandbox API access without walking a 126-sandbox inventory', async () => {
    await withVendor({ largeInventory: true }, async (h, invoke) => {
      expect(await invoke('cloud-check', {})).toMatchObject({ available: true });
      const reads = h.requests.filter(r => r.method === 'GET');
      expect(reads).toHaveLength(1);
      expect(new URL(reads[0]!.url).searchParams.get('pageSize')).toBe('1');
    });
  });
  it('recovers a restore by its deterministic name without reading unrelated sandbox pages', async () => {
    await withVendor({ largeInventory: true }, async (h, invoke) => {
      const launch = { snapshotName: 'snapshots/prepared-fixture' };
      expect(await invoke('cloud-reconcile', { correlation: { managedId: 'warm-fixture', requestId: 'fixture-request', launch } }))
        .toMatchObject({ kind: 'bound', resource: { value: resource } });
      expect(h.requests.filter(r => r.method === 'GET')).toHaveLength(1);
    });
  });
  it('does no work on activation; acquires, installs via native bootstrap and reports TTL without sbx', async () => {
    await withVendor({}, async (h, invoke) => {
      expect(h.requests).toHaveLength(0);
      const acquired = await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' });
      expect(acquired).toMatchObject({ kind: 'bound', resource: { origin: 'created', value: resource } });
      expect(await invoke('cloud-bootstrap', { resource })).toMatchObject({ kind: 'native', daemonStartup: 'native-process' });
      expect(await invoke('cloud-inspect', { resource })).toMatchObject({ availability: 'present', power: 'running', nativeExpiry: Date.parse('2026-11-15T18:00:00Z') });
      const create = h.requests.find(r => r.url.endsWith('/v1/sandboxes') && r.method === 'POST')!;
      expect(new Headers(create.headers).get('authorization')).toBe('Bearer fixture-management-token');
      expect(new Headers(create.headers).get('Idempotency-Key')).toBe('managed-fixture');
      expect(JSON.parse(new TextDecoder().decode(create.body))).toMatchObject({ imageRef: launch.imageRef,
        platform: { os: 'linux', architecture: 'amd64' },
        features: { timeouts: { timeout: '3600s' } }, labels: { 'happier-managed-id': 'managed-fixture' } });
      expect(h.run).not.toHaveBeenCalled(); expect(h.dependency).not.toHaveBeenCalled();
      expect(JSON.stringify(acquired)).not.toContain('token');
    });
  });
  it('uses scoped endpoint credentials for binary IO and never sends the management token or PAT to a guest', async () => {
    await withVendor({}, async (h, invoke) => {
      const result = await invoke('cloud-exec', { resource, argv: ['cat'], inputBase64: '/wA=' });
      expect(result).toMatchObject({ stdoutBase64: '/wA=', stderrBase64: 'gA==', stdoutTruncated: true, stderrTruncated: true,
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } } });
      expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
        ['POST', '/v2/auth/token'], ['GET', '/sandboxes/v1/sandboxes/fixture'],
        ['POST', '/sandboxes/v1/sandboxes/fixture/endpoint-credentials'],
        ['POST', '/fixture/v1/processes/exec'],
      ]);
      const largeStdin = Buffer.alloc(48 * 1024 + 1, 0xaa);
      const beforeLarge = h.requests.length;
      await invoke('cloud-exec', { resource, argv: ['cat'], inputBase64: largeStdin.toString('base64') });
      expect(h.requests.slice(beforeLarge).map(r => [r.method, new URL(r.url).pathname])).toEqual([
        ['POST', '/v2/auth/token'], ['GET', '/sandboxes/v1/sandboxes/fixture'],
        ['POST', '/sandboxes/v1/sandboxes/fixture/endpoint-credentials'],
        ['POST', '/fixture/v1/processes/exec'], ['PUT', '/fixture/v1/files/content'],
        ['POST', '/fixture/v1/processes/exec'],
      ]);
      expect(await invoke('cloud-put-file', { resource, guestPath: '/tmp/file', bytesBase64: '/wA=', mode: 384 })).toEqual({ kind: 'confirmed' });
      for (const request of h.requests.filter(r => r.url.startsWith('https://sandbox.invalid/'))) {
        expect(new Headers(request.headers).get('authorization')).toBe('Bearer fixture-scoped-token');
        expect(JSON.stringify(request)).not.toContain('fixture-pat');
        expect(JSON.stringify(request)).not.toContain('fixture-management-token');
      }
      const fileUploads = h.requests.filter(r => r.url.includes('/files/content'));
      expect(fileUploads).toHaveLength(2);
      expect(Buffer.from(fileUploads[0]!.body ?? [])).toEqual(largeStdin);
      expect([...fileUploads[1]!.body ?? []].join()).toBe('255,0');
    });
  });
  it('reuses credentials within one invocation and exchanges independently for another requester of the same sandbox', async () => {
    const first = vendor(), second = vendor({ requester: 'other' });
    const client = admittedClient(first);
    await client.execute(resource, ['true']);
    await client.execute(resource, ['true']);
    await admittedClient(second).execute(resource, ['true']);
    expect(first.requests.map(request => request.method)).toEqual(['POST', 'GET', 'POST', 'POST', 'POST']);
    expect(second.requests.map(request => request.method)).toEqual(['POST', 'GET', 'POST', 'POST']);
    expect(new Headers(second.requests[3]!.headers).get('authorization')).toBe('Bearer other-scoped-token');
    expect(JSON.stringify(second.requests)).not.toContain('fixture-scoped-token');
  });
  it('refreshes management and scoped credentials on authentication refusals, and refreshes again at expiry', async () => {
    const h = vendor({ rejectManagementOnce: true, rejectEndpointOnce: true });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      const client = admittedClient(h);
      await client.execute(resource, ['true']);
      clock.mockReturnValue(69_999);
      await client.execute(resource, ['true']);
      clock.mockReturnValue(70_000);
      await client.execute(resource, ['true']);
      expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
        ['POST', '/v2/auth/token'], ['GET', '/sandboxes/v1/sandboxes/fixture'],
        ['POST', '/v2/auth/token'], ['GET', '/sandboxes/v1/sandboxes/fixture'],
        ['POST', '/sandboxes/v1/sandboxes/fixture/endpoint-credentials'], ['POST', '/fixture/v1/processes/exec'],
        ['GET', '/sandboxes/v1/sandboxes/fixture'], ['POST', '/sandboxes/v1/sandboxes/fixture/endpoint-credentials'],
        ['POST', '/fixture/v1/processes/exec'], ['POST', '/fixture/v1/processes/exec'],
        ['GET', '/sandboxes/v1/sandboxes/fixture'], ['POST', '/sandboxes/v1/sandboxes/fixture/endpoint-credentials'],
        ['POST', '/fixture/v1/processes/exec'],
      ]);
    } finally { clock.mockRestore(); }
  });
  it('launches the prepared snapshot through native restore without cold image overrides', async () => {
    await withVendor({}, async (h, invoke) => {
      expect(await invoke('cloud-acquire', { launch: { snapshotName: 'snapshots/prepared-fixture' }, managedId: 'warm-fixture' }))
        .toMatchObject({ kind: 'bound', resource: { value: resource } });
      const restore = h.requests.find(r => r.url.endsWith('/snapshots/prepared-fixture/restore'))!;
      expect(JSON.parse(new TextDecoder().decode(restore.body))).toEqual({ displayName: expect.stringMatching(/^happier-[a-f0-9]{56}$/) });
      expect(h.requests.some(r => r.method === 'POST' && r.url.endsWith('/sandboxes'))).toBe(false);
    });
  });
  it('keeps a pending create identity and reconciles lost replies without a second POST', async () => {
    await withVendor({ loseCreate: true }, async (h, invoke) => {
      const acquired = await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' });
      expect(acquired).toMatchObject({ kind: 'pending', nativeOperationRef: { value: { managedId: 'managed-fixture', launch } } });
      expect(await invoke('cloud-reconcile', { correlation: { managedId: 'managed-fixture', requestId: 'fixture-request', launch } }))
        .toMatchObject({ kind: 'bound', resource: { value: resource } });
      expect(h.requests.filter(r => r.url.endsWith('/v1/sandboxes') && r.method === 'POST')).toHaveLength(1);
    });
    await withVendor({ pending: true }, async (_h, invoke) => {
      expect(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' })).toMatchObject({ kind: 'pending', nativeOperationRef: { value: { sandboxName: sandboxFixture.name } } });
    });
  });
  it('recovers the accepted sandbox id after a partial create response and a rate-limited exact read', async () => {
    await withVendor({ incompleteCreate: true, rateLimitedRead: true }, async (h, invoke) => {
      const acquired = RECONCILIATION.result.parse(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' }));
      expect(acquired).toMatchObject({ kind: 'pending', nativeOperationRef: { value: resource } });
      if (acquired.kind !== 'pending') throw new Error('Expected retained sandbox id');
      const input = { nativeOperation: acquired.nativeOperationRef.value };
      expect(await invoke('cloud-reconcile', input)).toMatchObject({ kind: 'pending', nativeOperationRef: { value: resource } });
      expect(await invoke('cloud-reconcile', input)).toMatchObject({ kind: 'bound', resource: { value: resource } });
      const sandboxRequests = h.requests.filter(request => new URL(request.url).hostname === 'connect.docker.com');
      expect(sandboxRequests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
        ['POST', '/sandboxes/v1/sandboxes'],
        ['GET', '/sandboxes/v1/' + resource.sandboxName],
        ['GET', '/sandboxes/v1/' + resource.sandboxName],
      ]);
    });
  });
  it('keeps an ambiguous create 429 recoverable and a definite create 403 rejected', async () => {
    await withVendor({ createStatus: 429 }, async (h, invoke) => {
      const acquired = RECONCILIATION.result.parse(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' }));
      if (acquired.kind !== 'pending') throw new Error('Expected ambiguous create to retain its correlation');
      expect(await invoke('cloud-reconcile', { nativeOperation: acquired.nativeOperationRef.value }))
        .toMatchObject({ kind: 'bound', resource: { value: resource } });
      expect(h.requests.filter(request => request.method === 'POST' && request.url.endsWith('/v1/sandboxes'))).toHaveLength(1);
    });
    await withVendor({ refusal: 403 }, async (_h, invoke) => {
      expect(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' }))
        .toMatchObject({ kind: 'rejected', code: 'credential_unavailable' });
    });
  });
  it('preserves vendor refusal codes while redacting vendor messages and treats accepted deletion as unsettled', async () => {
    await withVendor({ createStatus: 409 }, async (_h, invoke) => {
      expect(await invoke('cloud-acquire', { launch, managedId: 'managed-fixture' })).toMatchObject({ kind: 'rejected', code: 'docker_cloud_failedPrecondition' });
    });
    await withVendor({ refusal: 403 }, async (_h, invoke) => {
      const result = await invoke('cloud-check', {});
      expect(result).toMatchObject({ available: false, code: 'credential_unavailable' });
      expect(JSON.stringify(result)).not.toContain('fixture-scoped-token');
    });
    for (const deleteStatus of [202, 204, 404]) {
      await withVendor({ deleteStatus }, async (h, invoke) => {
        expect(await invoke('cloud-destroy', { resource })).toMatchObject({ kind: 'unknown' });
        expect(new Headers(h.requests.find(r => r.method === 'DELETE')!.headers).get('If-Match')).toBe('"fixture-etag"');
        expect(await invoke('cloud-power', { resource, intent: 'stop' })).toMatchObject({ kind: 'unknown' });
      });
    }
  });
  it('refuses a credential issued for another endpoint before disclosing it', async () => {
    await withVendor({ mismatch: true }, async (h, invoke) => {
      await expect(invoke('cloud-exec', { resource, argv: ['true'] })).rejects.toMatchObject({ code: 'docker_cloud_invalid_response' });
      expect(h.requests.some(r => r.url.startsWith('https://sandbox.invalid/'))).toBe(false);
    });
  });
  it('does not dispatch an allocation when cancellation already won admission', async () => {
    const h = vendor(), cancellation = new AbortController(); cancellation.abort();
    const native = createCloudClient({ signal: cancellation.signal, invokedAtMs: 0,
      services: h.services as unknown as CloudContext['services'] });
    await expect(native.acquire(launch, 'cancelled-fixture')).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.requests).toHaveLength(0);
  });
});
