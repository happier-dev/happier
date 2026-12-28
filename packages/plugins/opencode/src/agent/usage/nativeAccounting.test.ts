import { expect, it } from 'vitest';
import { createOpenCodeExternalSessionsContribution } from '../surfaces/sessions/external/contribution.js';
import type { AgentExternalSessionsManagedEndpointRead, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';

function accountingRequest(
  managedEndpointRead: AgentExternalSessionsManagedEndpointRead,
  directory?: string,
): AgentExternalSessionsReadAccountingRequest {
  const unavailable = () => { throw new Error('Accounting fixture only admits managed endpoint reads'); };
  return {
    source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096', ...(directory === undefined ? {} : { directory }) },
    signal: new AbortController().signal,
    managedEndpointRead,
    ripgrep: { run: unavailable },
    exec: {
      agentCli: { checkReadiness: unavailable },
      systemTools: { resolve: unavailable },
      prepareNativeSocketDirectory: unavailable,
      withSpawnAdmission: unavailable,
      run: unavailable,
      spawn: unavailable,
      clients: { spawn: unavailable, connectJsonRpc: unavailable },
    },
  };
}

it('uses retained assistant API accounting once, including paid compaction, without part-summary duplication', async () => {
  let completed = 200;
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const path = new URL(pathAndQuery, 'http://test').pathname;
    const response = path === '/api/info' ? new Response('Not Found', { status: 404 })
      : new Response(JSON.stringify(path === '/global/health' ? { healthy: true, version: '1.2.20' }
        : path === '/experimental/session' || path === '/session' ? [{ id: 'oc-session', directory: '/native/opencode-project', time: { updated: 100 } }]
        : path === '/session/oc-session' ? { id: 'oc-session', directory: '/native/opencode-project', time: { updated: 100 } }
        : path === '/session/oc-session/message' ? [{ info: { id: 'oc-paid', sessionID: 'oc-session', role: 'assistant', modelID: 'model', cost: 0.25,
          time: { created: 100, completed }, tokens: { input: 10, output: completed === 200 ? 5 : 6, reasoning: 2, cache: { read: 3, write: 4 } }, summary: true },
          parts: [{ type: 'step-finish', cost: 0.25, tokens: { input: 10, output: 5 } }] }] : []), { headers: { 'content-type': 'application/json' } });
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers: Object.fromEntries(response.headers.entries()), body: response.body };
  };
  const request = {
    ...accountingRequest(managedEndpointRead),
    deadlineAtMs: Date.now() + 30_000,
    maxSerializedBytes: 100_000,
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const result = await contribution.readAccounting?.(request);
  expect(await contribution.resolveSource?.(request)).toMatchObject({ ok: true, value: { accountingSource: { accountingSources: ['opencode-native-accounting'] } } });
  expect(result).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ nativeSessionId: 'oc-session', inferenceId: 'oc-paid',
    project: { rootPath: '/native/opencode-project' },
    observation: { source: 'opencode-native-accounting', cost: { estimatedUsd: 0.25, costSource: 'pricing_estimate' }, tokens: { total: null, input: 10, output: 5, reasoning: 2, cacheRead: 3, cacheWrite: 4 } } }] } });
  if (!result?.ok || result.value.outcome !== 'advanced') return;
  expect(await contribution.readAccounting?.({ ...request, cursor: result.value.nextCursor, changedNativeSessionIds: [] })).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  completed = 201;
  expect(await contribution.readAccounting?.({ ...request, cursor: result.value.nextCursor, changedNativeSessionIds: ['oc-session'] })).toMatchObject({ ok: true, value: {
    outcome: 'advanced', observations: [{ inferenceId: 'oc-paid', observation: { tokens: { output: 6 } } }],
  } });
});

it('leaves the replies a fork copied to the conversation it came from, and then has the whole history', async () => {
  // OpenCode 1.2 and 2.2 copy a fork's messages with new ids and their original times.
  const reply = (id: string, sessionID: string, created: number) => ({ info: { id, sessionID, role: 'assistant', modelID: 'model', cost: 0.25,
    time: { created, completed: created + 5 }, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] });
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const path = new URL(pathAndQuery, 'http://test').pathname;
    const response = path === '/api/info' ? new Response('Not Found', { status: 404 })
      : new Response(JSON.stringify(path === '/global/health' ? { healthy: true, version: '1.2.20' }
        : path === '/experimental/session' || path === '/session'
          ? [{ id: 'first', time: { created: 100, updated: 120 } }, { id: 'fork', time: { created: 200, updated: 220 } }]
          : path === '/session/first/message' ? [reply('own-first', 'first', 110)]
            : path === '/session/fork/message' ? [reply('copied', 'fork', 110), reply('own-fork', 'fork', 210)] : []),
      { headers: { 'content-type': 'application/json' } });
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers: Object.fromEntries(response.headers.entries()), body: response.body };
  };
  const result = await createOpenCodeExternalSessionsContribution({ env: {} }).readAccounting?.({ ...accountingRequest(managedEndpointRead),
    deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000 });
  if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Fork accounting failed');
  expect(result.value.observations.map(row => row.inferenceId).sort()).toEqual(['own-first', 'own-fork']);
  expect(result.value.coverage).toEqual({ complete: true });
});

it('reads only a changed Session among retained histories and no messages for an unchanged frontier', async () => {
  const sessions = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, time: { updated: 100 } }));
  let output = 5;
  let bytes = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  const reads: string[] = [];
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const url = new URL(pathAndQuery, 'http://test');
    const path = url.pathname;
    const match = path.match(/^\/session\/(s\d+)\/message$/);
    const session = path.match(/^\/session\/(s\d+)$/);
    const firstPage = path === '/experimental/session' && !url.searchParams.has('cursor');
    const value = path === '/global/health' ? { healthy: true, version: '1.2.20' }
      : session ? sessions.find(item => item.id === session[1])
      : match ? Array.from({ length: 30 }, (_, i) => ({ info: { id: `${match[1]}-m${i}`, sessionID: match[1], role: 'assistant', modelID: 'model',
        time: { created: 100, completed: 200 }, tokens: { input: 10, output: match[1] === 's7' && i === 29 ? output : 5,
          reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [{ type: 'text', text: 'private vendor content' }] }))
      : firstPage ? sessions.slice(0, 10) : sessions.slice(10);
    const body = JSON.stringify(value);
    if (match) {
      reads.push(match[1]); bytes += Buffer.byteLength(body);
      peakInFlight = Math.max(peakInFlight, ++inFlight);
      await new Promise<void>(resolve => setImmediate(resolve));
      inFlight--;
    }
    const response = path === '/api/info' ? new Response('Not Found', { status: 404 }) : new Response(body);
    const headers: Record<string, string> = {};
    if (firstPage) headers['x-next-cursor'] = '100';
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers, body: response.body };
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const request = accountingRequest(managedEndpointRead);
  const first = await contribution.readAccounting!(request);
  expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced' } });
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Initial capture failed');
  expect(first.value.observations.map(observation => observation.inferenceId))
    .toEqual(sessions.flatMap(({ id }) => Array.from({ length: 30 }, (_, index) => `${id}-m${index}`)));
  const initialBytes = bytes;
  reads.length = 0; bytes = 0;
  expect(await contribution.readAccounting!({ ...request, cursor: first.value.nextCursor, changedNativeSessionIds: [] }))
    .toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect({ reads, bytes }).toEqual({ reads: [], bytes: 0 });

  sessions[7]!.time.updated = 101;
  const metadataOnly = await contribution.readAccounting!({ ...request, cursor: first.value.nextCursor, changedNativeSessionIds: ['s7'] });
  const checkpointBytes = metadataOnly.ok && metadataOnly.value.outcome === 'advanced'
    ? Buffer.byteLength(metadataOnly.value.nextCursor) : 0;
  expect(checkpointBytes).toBe(0);
  expect(metadataOnly).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect(reads).toEqual(['s7']);

  reads.length = 0; bytes = 0;
  output = 6;
  const settled = await contribution.readAccounting!({ ...request, cursor: first.value.nextCursor, changedNativeSessionIds: ['s7'] });
  expect(settled).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ nativeSessionId: 's7', inferenceId: 's7-m29',
    observation: { tokens: { input: 10, output: 6, total: null } } }] } });
  if (!settled.ok || settled.value.outcome !== 'advanced') throw new Error('Settlement failed');
  expect(settled.value.observations).toHaveLength(1);
  expect(reads).toEqual(['s7']);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThan(initialBytes / 10);
  // The coarse reconnect path still reconciles the full source.
  reads.length = 0; bytes = 0;
  peakInFlight = 0;
  expect(await contribution.readAccounting!({ ...request, cursor: settled.value.nextCursor })).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect(reads).toHaveLength(20);
  expect(bytes).toBe(initialBytes);
  expect(peakInFlight).toBe(2);
});

it('retains V2 paid compaction and disjoint reasoning through the shared wire normalization', async () => {
  let output = 5;
  const messageReads: string[] = [];
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const path = new URL(pathAndQuery, 'http://test').pathname;
    const value = path === '/api/info' ? { version: '2.0.15', pid: 1, urls: [], paths: {} }
      : path === '/api/session' ? { data: [{ id: 'v2-session', time: { updated: 100 } }] }
      : path === '/api/session/v2-session' ? { data: { id: 'v2-session', time: { updated: 100 } } }
      : path === '/api/session/v2-session/message' ? { data: [{ id: 'v2-compaction', type: 'compaction', status: 'completed',
        model: { providerID: 'p', id: 'm' }, time: { created: 200 }, cost: 0.2,
        tokens: { input: 10, output, reasoning: 2, cache: { read: 3, write: 4 } }, summary: 'PRIVATE' }] } : {};
    if (path.endsWith('/message')) messageReads.push(path);
    const response = new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    return { ok: true, status: 200, statusText: 'OK', headers: {}, body: response.body };
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const request = accountingRequest(managedEndpointRead);
  const result = await contribution.readAccounting?.(request);
  expect(result).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'v2-compaction',
    accounting: { outputIncludesReasoning: false, inputIncludesCache: false },
    observation: { modelId: 'm', tokens: { total: null, output: 5, reasoning: 2 }, cost: { estimatedUsd: 0.2 } } }] } });
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Initial V2 capture failed');
  messageReads.length = 0;
  output = 6;
  expect(await contribution.readAccounting!({ ...request, cursor: result.value.nextCursor, changedNativeSessionIds: ['v2-session'] }))
    .toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'v2-compaction', observation: { tokens: { output: 6, total: null } } }] } });
  expect(messageReads).toEqual(['/api/session/v2-session/message']);
});

it('does not read messages outside a consented directory on a shared endpoint invalidation', async () => {
  const messageReads: string[] = [];
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const path = new URL(pathAndQuery, 'http://test').pathname;
    const value = path === '/global/health' ? { healthy: true, version: '1.2.20' }
      : path === '/experimental/session' || path === '/session' ? [{ id: 'included', directory: '/included', time: { updated: 100 } }]
      : path === '/session/foreign' ? { id: 'foreign', directory: '/other', time: { updated: 100 } } : [];
    if (path.endsWith('/message')) messageReads.push(path);
    const response = path === '/api/info' ? new Response('Not Found', { status: 404 }) : new Response(JSON.stringify(value));
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers: {}, body: response.body };
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const request = accountingRequest(managedEndpointRead, '/included');
  const first = await contribution.readAccounting!(request);
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Initial directory capture failed');
  messageReads.length = 0;
  expect(await contribution.readAccounting!({ ...request, cursor: first.value.nextCursor, changedNativeSessionIds: ['foreign'] }))
    .toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect(messageReads).toEqual([]);
});

it('reads exact paid messages in a consented directory and walks all pages after a stream gap', async () => {
  const reads: string[] = [];
  const startedExactReads: string[] = [];
  let startedBeforeFirstResponse: readonly string[] = [];
  let olderResponseArrivedFirst = false;
  let olderResponseArrived = false;
  const sessionId = 'ses-paid';
  const directory = '/consented';
  const session = { id: sessionId, location: { directory }, time: { updated: 100 } };
  const paid = (id: string, output: number) => ({ id, type: 'assistant', model: { id: 'm', providerID: 'p' },
    time: { created: 100, completed: 200 }, cost: 0.1, tokens: { input: 10, output } });
  let latest = [paid('msg-head', 3)];
  let older = paid('msg-old', 2);
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const url = new URL(pathAndQuery, 'http://fixture');
    reads.push(`${url.pathname}${url.search}`);
    const cursor = url.searchParams.get('cursor');
    const exactPrefix = `/api/session/${sessionId}/message/`;
    const exactId = url.pathname.startsWith(exactPrefix) ? url.pathname.slice(exactPrefix.length) : undefined;
    const value = exactId ? { data: exactId === older.id ? older : latest.find(message => message.id === exactId) }
      : url.pathname === '/api/info' ? { version: '2.0.15', pid: 1, urls: [], paths: {} }
      : url.pathname === '/api/session' ? cursor ? { data: [session] } : {
        data: [{ id: 'ses-unrelated', location: { directory }, time: { updated: 100 } }], cursor: { next: 'directory-page-2' } }
      : url.pathname === `/api/session/${sessionId}` ? { data: session }
      : url.pathname === '/api/session/ses-foreign' ? { data: { id: 'ses-foreign', location: { directory: '/other' } } }
      : url.pathname === `/api/session/${sessionId}/message` ? cursor ? { data: [older] } : {
        data: latest, cursor: { next: 'message-page-2' } }
      : url.pathname === '/api/session/ses-unrelated/message' ? { data: [] } : undefined;
    if (exactId) startedExactReads.push(exactId);
    if (exactId === 'msg-new') {
      await new Promise<void>(resolve => setImmediate(resolve));
      startedBeforeFirstResponse = [...startedExactReads];
      olderResponseArrivedFirst = olderResponseArrived;
    }
    if (exactId === 'msg-old') olderResponseArrived = true;
    const response = value ? Response.json(value) : new Response('Not Found', { status: 404 });
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers: {}, body: response.body };
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const request = accountingRequest(managedEndpointRead, directory);
  const initial = await contribution.readAccounting!(request);
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Initial capture failed');
  expect(initial.value.observations.map(row => row.inferenceId)).toEqual(['msg-head', 'msg-old']);

  const extra = Array.from({ length: 4 }, (_, index) => paid(`msg-new-${index}`, 8 + index));
  const newest = paid('msg-new', 5);
  latest = [newest, ...extra, ...latest];
  older = paid('msg-old', 4);
  const addressedMessages = [newest, older, ...extra];
  reads.length = 0;
  const addressedRequest = { ...request, cursor: initial.value.nextCursor, changedNativeSessionIds: [sessionId],
    changedNativeInferences: addressedMessages.map(message => ({ nativeSessionId: sessionId, inferenceId: message.id })) };
  const addressed = await contribution.readAccounting!(addressedRequest);
  if (!addressed.ok || addressed.value.outcome !== 'advanced') throw new Error('Addressed capture failed');
  expect(addressed.value.observations.map(row => [row.inferenceId, row.observation.tokens?.output]))
    .toEqual(addressedMessages.map(message => [message.id, message.tokens.output]));
  expect(reads.filter(read => read !== '/api/info')).toEqual([
    `/api/session/${sessionId}`, ...addressedMessages.map(message => `/api/session/${sessionId}/message/${message.id}`),
  ]);
  expect(startedBeforeFirstResponse).toEqual(['msg-new', 'msg-old']);
  expect(olderResponseArrivedFirst).toBe(true);

  // A malformed exact response discards the whole read. Reusing the persisted
  // cursor after the provider recovers must surface every change again.
  latest = latest.filter(message => message.id !== newest.id);
  await expect(contribution.readAccounting!(addressedRequest)).resolves.toEqual({ ok: true, value: { outcome: 'read_failed' } });
  latest = [newest, ...latest];
  await expect(contribution.readAccounting!(addressedRequest)).resolves.toEqual(addressed);

  reads.length = 0;
  const foreignRequest = { ...request, cursor: addressed.value.nextCursor, changedNativeSessionIds: ['ses-foreign'],
    changedNativeInferences: [{ nativeSessionId: 'ses-foreign', inferenceId: 'msg-foreign' }] };
  await expect(contribution.readAccounting!(foreignRequest)).resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect(reads.filter(read => read !== '/api/info')).toEqual(['/api/session/ses-foreign']);

  reads.length = 0;
  older = paid('msg-old', 7);
  const recovered = await contribution.readAccounting!({ ...request, cursor: addressed.value.nextCursor });
  expect(recovered).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [
    { inferenceId: 'msg-old', observation: { tokens: { output: 7 } } },
  ] } });
  expect(reads).toContain('/api/session?cursor=directory-page-2');
  expect(reads).toContain(`/api/session/${sessionId}/message?cursor=message-page-2`);
});

it('clears partial coverage only after a full read sees all repaired messages', async () => {
  const sessions = [{ id: 'ses-first' }, { id: 'ses-second' }];
  const repaired = new Set<string>();
  const reads: string[] = [];
  const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
    const path = new URL(pathAndQuery, 'http://fixture').pathname;
    const session = sessions.find(({ id }) => path === `/api/session/${id}` || path.startsWith(`/api/session/${id}/`));
    const message = session && { id: `msg-${session.id}`, type: 'assistant', status: 'completed',
      time: { created: 100, completed: 200 }, ...(repaired.has(session.id) ? { tokens: { input: 10, output: 5 } } : {}) };
    const value = path === '/api/info' ? { version: '2.0.15', pid: 1, urls: [], paths: {} }
      : path === '/api/session' ? { data: sessions }
      : session && path === `/api/session/${session.id}` ? { data: session }
      : session && path === `/api/session/${session.id}/message` ? { data: [message] }
      : session && path === `/api/session/${session.id}/message/${message?.id}` ? { data: message } : undefined;
    if (path !== '/api/info') reads.push(pathAndQuery);
    const response = value ? Response.json(value) : new Response('Not Found', { status: 404 });
    return { ok: response.ok, status: response.status, statusText: response.statusText, headers: {}, body: response.body };
  };
  const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
  const request = accountingRequest(managedEndpointRead);
  const partial = { complete: false, reason: 'native_accounting_unavailable' };
  const fullReadPaths = ['/api/session', '/api/session/ses-first/message', '/api/session/ses-second/message'];
  const readFull = async (cursor?: string) => {
    reads.length = 0;
    const result = await contribution.readAccounting!({ ...request, cursor });
    expect([...reads].sort()).toEqual(fullReadPaths);
    return result;
  };
  const repairAddressed = async (cursor: string, nativeSessionId: string) => {
    const inferenceId = `msg-${nativeSessionId}`;
    repaired.add(nativeSessionId);
    reads.length = 0;
    const result = await contribution.readAccounting!({ ...request, cursor, changedNativeSessionIds: [nativeSessionId],
      changedNativeInferences: [{ nativeSessionId, inferenceId }] });
    expect(reads).toEqual([`/api/session/${nativeSessionId}`, `/api/session/${nativeSessionId}/message/${inferenceId}`]);
    if (!result.ok || result.value.outcome !== 'advanced') throw new Error('Addressed repair did not advance');
    expect(result.value.coverage).toEqual(partial);
    expect(result.value.observations.map(row => row.inferenceId)).toEqual([inferenceId]);
    return result.value.nextCursor;
  };

  const initial = await readFull();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Initial read did not advance');
  expect(initial.value.coverage).toEqual(partial);
  expect(initial.value.observations).toEqual([]);

  const firstRepair = await repairAddressed(initial.value.nextCursor, 'ses-first');
  expect(await readFull(firstRepair)).toEqual({ ok: true, value: { outcome: 'unchanged' } });

  const secondRepair = await repairAddressed(firstRepair, 'ses-second');
  const recovered = await readFull(secondRepair);
  expect(recovered).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: true }, observations: [] } });
  if (!recovered.ok || recovered.value.outcome !== 'advanced') throw new Error('Coverage recovery did not advance');
  expect(await readFull(recovered.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
});
