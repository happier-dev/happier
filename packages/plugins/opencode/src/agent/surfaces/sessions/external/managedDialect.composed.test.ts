import { describe, expect, it, vi } from 'vitest';

import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type {
  AgentExternalSessionsManagedEndpointRead,
  AgentExternalSessionSource,
} from '@happier-dev/plugin-sdk/sessions/external';

import { createOpenCodeExternalSessionsContribution } from './contribution.js';
import { resolveOpenCodeExternalSessionsManagedService } from './managedServer.js';

/**
 * One composed proof that the executable Happier resolves for a browse-owned
 * OpenCode server decides **both** halves of that server's contract: the
 * readiness route the managed-service declaration probes, and the request routes
 * every External Sessions read then uses against it.
 *
 * The gap this pins: a beta-only machine resolves `opencode2`, whose server
 * mounts `/api/*` and no `/global/*` at all
 * (`comparators/opencode` at `10765ff2a9da8c3b88e4de873aa383a49c318912`,
 * `packages/protocol/src/api.ts`). Declaring V1 readiness left that server
 * permanently unhealthy, and V1 request routes would 404 on every read even once
 * it was reachable.
 *
 * Only the process/tool boundary (`ExecService.systemTools`) and the HTTP
 * boundary (the host's managed-endpoint reader) are faked; the contribution,
 * candidate walk, transcript projection and route selection are the real code.
 */

const V2_EXECUTABLE = '/usr/local/bin/opencode2';
const STABLE_EXECUTABLE = '/usr/local/bin/opencode';

function createExec(executablePath: string): Readonly<{
  exec: ExecService;
  resolve: ReturnType<typeof vi.fn>;
}> {
  const resolve = vi.fn(async () => ({ executablePath }));
  // Boundary fixture: the composed code under test reads only `executablePath`
  // from the host's system-tool resolution, and the real `ExecService` carries
  // process/spawn surfaces this test must never reach.
  const exec = { systemTools: { resolve } } as unknown as ExecService;
  return { exec, resolve };
}

type RecordedRequest = string;

function createManagedEndpointRead(
  respond: (pathAndQuery: string) => unknown,
): Readonly<{
  read: AgentExternalSessionsManagedEndpointRead;
  requests: RecordedRequest[];
}> {
  const requests: RecordedRequest[] = [];
  const read: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    requests.push(pathAndQuery);
    const value = respond(pathAndQuery);
    const response = value instanceof Response ? value : Response.json(value);
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers),
      body: response.body,
    };
  };
  return { read, requests };
}

const MANAGED_SOURCE: AgentExternalSessionSource = {
  kind: 'opencodeServer',
  managedEndpoint: true,
  directory: '/tmp/project',
};

const ATTACHED_SOURCE: AgentExternalSessionSource = {
  kind: 'opencodeServer',
  baseUrl: 'http://127.0.0.1:4096',
  directory: '/tmp/project',
};

const V2_SESSION = {
  id: 'ses_v2',
  title: 'Beta session',
  time: { created: 1_700_000_000_000, updated: 1_700_000_100_000 },
  location: { directory: '/tmp/project' },
};

const V2_MESSAGE = {
  id: 'msg_v2',
  type: 'user',
  text: 'hello from the beta server',
  time: { created: 1_700_000_050_000 },
};

function v2Response(pathAndQuery: string): unknown {
  const path = pathAndQuery.split('?')[0] ?? '';
  if (path === '/api/info') return { version: '2.0.15', pid: 123, urls: [], paths: { tmp: '/tmp' } };
  if (path === '/api/session') return { data: [V2_SESSION], cursor: { next: 'vendor-next' } };
  if (path === '/api/session/active') return { data: { [V2_SESSION.id]: { type: 'running' } } };
  if (path === `/api/session/${V2_SESSION.id}`) return { data: V2_SESSION };
  if (path === `/api/session/${V2_SESSION.id}/message`) return { data: [V2_MESSAGE], cursor: {} };
  throw new Error(`unexpected V2 request: ${pathAndQuery}`);
}

const V1_SESSION = {
  id: 'ses_v1',
  title: 'Stable session',
  time: { created: 1_700_000_000_000, updated: 1_700_000_100_000 },
  directory: '/tmp/project',
};

function v1Response(pathAndQuery: string): unknown {
  const path = pathAndQuery.split('?')[0] ?? '';
  if (path === '/global/health') return { healthy: true };
  if (path === '/experimental/session') return [V1_SESSION];
  if (path === `/session/${V1_SESSION.id}`) return V1_SESSION;
  throw new Error(`unexpected V1 request: ${pathAndQuery}`);
}

function invocation(read: AgentExternalSessionsManagedEndpointRead, exec: ExecService) {
  return {
    signal: new AbortController().signal,
    deadlineAtMs: Date.now() + 60_000,
    maxSerializedBytes: 256_000,
    managedEndpointRead: read,
    exec,
  };
}

describe('managed External Sessions dialect', () => {
  it('declares V2 readiness for a browse-owned server whose resolved executable is opencode2', async () => {
    const { exec, resolve } = createExec(V2_EXECUTABLE);

    const spec = await resolveOpenCodeExternalSessionsManagedService({
      source: MANAGED_SOURCE,
      signal: new AbortController().signal,
      exec,
    });

    expect(spec?.healthCheck).toMatchObject({
      kind: 'http',
      alternatives: [
        { target: { kind: 'servicePath', path: '/api/health' } },
        { target: { kind: 'servicePath', path: '/api/info' } },
      ],
    });
    expect(resolve).toHaveBeenCalledOnce();
  });

  it('keeps the legacy readiness route for a browse-owned stable opencode server', async () => {
    const { exec } = createExec(STABLE_EXECUTABLE);

    const spec = await resolveOpenCodeExternalSessionsManagedService({
      source: MANAGED_SOURCE,
      signal: new AbortController().signal,
      exec,
    });

    expect(spec?.healthCheck).toMatchObject({
      target: { kind: 'servicePath', path: '/global/health' },
    });
  });

  it('negotiates an attached server without inferring its dialect from a local executable', async () => {
    // Happier did not spawn this process, so no executable fact exists for it.
    // The local resolver is not consulted for any of the readiness routes.
    const { exec, resolve } = createExec(V2_EXECUTABLE);

    const spec = await resolveOpenCodeExternalSessionsManagedService({
      source: ATTACHED_SOURCE,
      signal: new AbortController().signal,
      exec,
    });

    expect(spec?.healthCheck).toMatchObject({
      kind: 'http',
      alternatives: [
        { target: { kind: 'servicePath', path: '/api/info' } },
        { target: { kind: 'servicePath', path: '/global/health' } },
        { target: { kind: 'servicePath', path: '/api/health' }, response: { required: { healthy: 'true' } } },
      ],
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'URL-attached', source: ATTACHED_SOURCE, legacyStatus: 404 },
    { kind: 'owned', source: MANAGED_SOURCE, legacyStatus: 405 },
  ])('lists candidates from a healthy $kind preview server', async ({ source, legacyStatus }) => {
    const { exec, resolve } = createExec(V2_EXECUTABLE);
    const { read, requests } = createManagedEndpointRead((pathAndQuery) => {
      if (pathAndQuery === '/api/info') return new Response(null, { status: 404 });
      if (pathAndQuery === '/global/health') return new Response(null, { status: legacyStatus });
      if (pathAndQuery === '/api/health') return { healthy: true };
      return v2Response(pathAndQuery);
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    await expect(contribution.listCandidates({
      ...invocation(read, exec),
      source,
      maxItems: 10,
    })).resolves.toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: V2_SESSION.id }] } });
    expect(requests.at(-1)).toBe('/api/session?directory=%2Ftmp%2Fproject&limit=10');
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'transport error', status: null },
    { failure: 'HTTP 503', status: 503 },
    { failure: 'HTML fallback', status: 200 },
  ])('keeps preview Browse unavailable after a legacy $failure', async ({ status }) => {
    const { exec } = createExec(V2_EXECUTABLE);
    const { read } = createManagedEndpointRead((pathAndQuery) => {
      if (pathAndQuery === '/api/info') return new Response(null, { status: 404 });
      if (pathAndQuery === '/global/health') {
        if (status === null) throw new Error('Legacy health transport failed');
        return new Response('<html>proxy</html>', { status });
      }
      if (pathAndQuery === '/api/health') return { healthy: true };
      return v2Response(pathAndQuery);
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    await expect(contribution.listCandidates({
      ...invocation(read, exec),
      source: ATTACHED_SOURCE,
      maxItems: 10,
    })).resolves.toMatchObject({ ok: false, code: 'agent_unavailable' });
  });

  it('reads attached dialect and candidates from the portable managed response body', async () => {
    const { exec } = createExec(V2_EXECUTABLE);
    const { read } = createManagedEndpointRead(v2Response);
    // The host boundary promises the portable reader subset, not a DOM stream.
    const portableRead: AgentExternalSessionsManagedEndpointRead = async (request) => {
      const response = await read(request);
      const body = response.body;
      return {
        ...response,
        body: body === null ? null : {
          cancel: (reason?: unknown) => body.cancel(reason),
          getReader: () => body.getReader(),
        },
      };
    };
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const result = await contribution.listCandidates({
      ...invocation(portableRead, exec),
      source: MANAGED_SOURCE,
      maxItems: 10,
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.candidates.map(candidate => candidate.remoteSessionId))
      .toEqual([V2_SESSION.id]);
  });

  // Without the folder a linked conversation can't be continued where it ran, and
  // the list can't tell that it is linked: a link names its folder in the source.
  it.each([['v2', V2_EXECUTABLE, v2Response], ['v1', STABLE_EXECUTABLE, v1Response]] as const)(
    'gives the folder of a listed %s conversation', async (_dialect, executable, respond) => {
      const { exec } = createExec(executable);
      const { read } = createManagedEndpointRead(respond);
      const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
      const request = { ...invocation(read, exec), source: { kind: 'opencodeServer', managedEndpoint: true } as const };
      const listed = await contribution.listCandidates({ ...request, maxItems: 10 });
      if (!listed.ok) throw new Error('Expected a list');
      const [candidate] = listed.value.candidates;
      const linked = await contribution.resolveLinkIdentity({ ...request, remoteSessionId: candidate!.remoteSessionId });
      if (!linked.ok) throw new Error('Expected a link');
      expect(candidate).toMatchObject({ cwd: '/tmp/project', resolvedSource: linked.value.source });
    });

  it('lists candidates over the V2 session route and envelope', async () => {
    const { exec } = createExec(V2_EXECUTABLE);
    const { read, requests } = createManagedEndpointRead(v2Response);
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const result = await contribution.listCandidates({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      maxItems: 10,
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.candidates.map((candidate) => candidate.remoteSessionId))
      .toEqual([V2_SESSION.id]);
    expect(requests).toEqual([
      '/api/info',
      '/api/session?directory=%2Ftmp%2Fproject&limit=10',
    ]);
  });

  it('continues a V2 candidate page through the server opaque cursor', async () => {
    const { exec } = createExec(V2_EXECUTABLE);
    const { read, requests } = createManagedEndpointRead(v2Response);
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const first = await contribution.listCandidates({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      maxItems: 1,
    });
    expect(first.ok).toBe(true);
    const nextCursor = first.ok ? first.value.nextCursor : null;
    expect(nextCursor).toBeTypeOf('string');

    await contribution.listCandidates({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      maxItems: 1,
      ...(nextCursor ? { cursor: nextCursor } : {}),
    });

    expect(requests[3]).toBe('/api/session?limit=1&cursor=vendor-next');
  });

  it.each(['v1', 'v2'] as const)('lists and opens a %s conversation whose native records are larger than one reply', async (dialect) => {
    const { exec } = createExec(dialect === 'v2' ? V2_EXECUTABLE : STABLE_EXECUTABLE);
    // OpenCode 1 keeps every permission rule in its session record; both keep whole tool outputs in a message.
    const rules = 'x'.repeat(3_000);
    const session = dialect === 'v2' ? { ...V2_SESSION, summary: rules } : { id: V2_SESSION.id, title: 'Stable session',
      time: V2_SESSION.time, directory: '/tmp/project', permission: [{ permission: rules, pattern: '*', action: 'allow' }] };
    const message = dialect === 'v2' ? { ...V2_MESSAGE, metadata: { native: rules } } : {
      info: { id: 'msg_v1', role: 'user', sessionID: V2_SESSION.id, time: V2_MESSAGE.time, system: rules },
      parts: [{ id: 'prt_v1', type: 'text', text: V2_MESSAGE.text }],
    };
    const { read } = createManagedEndpointRead((pathAndQuery) => {
      const path = (pathAndQuery.split('?')[0] ?? '').replace(/^\/api\/session/, '/session');
      const reply = (value: unknown) => dialect === 'v2' ? { data: value, cursor: {} } : value;
      if (path === '/session' || path === '/experimental/session') return reply([session]);
      if (path === `/session/${V2_SESSION.id}`) return reply(session);
      if (path === `/session/${V2_SESSION.id}/message`) return reply([message]);
      return dialect === 'v2' ? v2Response(pathAndQuery) : v1Response(pathAndQuery);
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const input = { ...invocation(read, exec), source: MANAGED_SOURCE, maxItems: 10, maxSerializedBytes: 2_000 };

    await expect(contribution.listCandidates(input)).resolves.toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: V2_SESSION.id }] },
    });
    const page = await contribution.pageTranscript({ ...input, remoteSessionId: V2_SESSION.id, direction: 'older' });
    expect(page).toMatchObject({ ok: true });
    expect(JSON.stringify(page)).toContain(V2_MESSAGE.text);
  });

  it.each([
    { leadingRecordType: 'model-switched', skipped: undefined },
    // OpenCode's own note to the model, for example that its instructions changed.
    { leadingRecordType: 'system', skipped: undefined },
    { leadingRecordType: 'unknown-record', skipped: [{ code: 'unsupported_record_skipped', severity: 'required', count: 1, positions: [0] }] },
  ])('pages a completed V2 transcript with a $leadingRecordType record', async ({ leadingRecordType, skipped }) => {
    const { exec } = createExec(V2_EXECUTABLE);
    const { read, requests } = createManagedEndpointRead((pathAndQuery) => {
      if (!pathAndQuery.startsWith(`/api/session/${V2_SESSION.id}/message?`)) {
        return v2Response(pathAndQuery);
      }
      return {
        data: [{
          id: 'msg_idle',
          type: 'idle',
          outcome: 'succeeded',
          time: { created: 1_700_000_070_000 },
        }, {
          id: 'msg_reply',
          type: 'assistant',
          content: [{ type: 'text', text: 'Completed reply' }],
          time: { created: 1_700_000_060_000 },
        }, V2_MESSAGE, {
          id: 'msg_control',
          type: leadingRecordType,
          model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' },
          time: { created: 1_700_000_040_000 },
        }],
        cursor: {},
      };
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const page = await contribution.pageTranscript({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      remoteSessionId: V2_SESSION.id,
      direction: 'older',
      maxItems: 10,
    });

    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error('Expected a transcript page');
    // One unknown record is a gap in the page, not a page that can't be trusted.
    expect(page.value.truncated ?? false).toBe(false);
    expect(page.value.diagnostics).toEqual(skipped);
    expect(page.ok && page.value.items.map((item) => item.messageRole)).toEqual(['user', 'agent']);
    expect(requests).toEqual([
      '/api/info',
      `/api/session/${V2_SESSION.id}`,
      `/api/session/${V2_SESSION.id}/message?limit=10`,
      `/api/session/${V2_SESSION.id}`,
    ]);
  });

  it('keeps a dual-health OpenCode server on the V1 routes', async () => {
    const { exec } = createExec(STABLE_EXECUTABLE);
    const { read, requests } = createManagedEndpointRead((pathAndQuery) => {
      if (pathAndQuery === '/api/info') return new Response(null, { status: 404 });
      if (pathAndQuery === '/api/health') return { healthy: true };
      return v1Response(pathAndQuery);
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const result = await contribution.listCandidates({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      maxItems: 10,
    });

    expect(result.ok).toBe(true);
    expect(requests).toEqual([
      '/api/info',
      '/global/health',
      '/experimental/session?directory=%2Ftmp%2Fproject&limit=11',
    ]);
  });

  it('does not treat an unrelated 200 HTML /api/info response as V2', async () => {
    const { exec } = createExec(STABLE_EXECUTABLE);
    const requests: string[] = [];
    const read: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
      requests.push(pathAndQuery);
      if (pathAndQuery === '/api/info') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/html' },
          body: new Response('<html>proxy landing page</html>').body,
        };
      }
      const value = v1Response(pathAndQuery);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        body: new Response(JSON.stringify(value)).body,
      };
    };
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const result = await contribution.listCandidates({
      ...invocation(read, exec),
      source: MANAGED_SOURCE,
      maxItems: 10,
    });

    expect(result.ok).toBe(true);
    expect(requests).toEqual([
      '/api/info',
      '/global/health',
      '/experimental/session?directory=%2Ftmp%2Fproject&limit=11',
    ]);
  });
});
