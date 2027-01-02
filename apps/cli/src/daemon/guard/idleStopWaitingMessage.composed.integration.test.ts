import { randomUUID } from 'node:crypto';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, decodePlainMachineStoredContent } from '@happier-dev/protocol';
import { MachineUpdateMetadataRequestSchema, MachineUpdateMetadataResponseSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import { Socket } from 'socket.io-client';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionStopRecordV1StoredSchema } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { fetchSessionSystemRecordsPage } from '@/session/transport/http/sessionSystemRecordsHttp';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { answersMessageSentDuringIdleStop, startIdleStopComputer } from './idleStopWaitingMessage.testkit';

const holdGuardReply = vi.hoisted(() => ({ current: undefined as ((method: string) => Promise<void> | undefined) | undefined }));

vi.mock('node:http', async importOriginal => {
  const http = await importOriginal<typeof import('node:http')>();
  const request = ((options: RequestOptions | string | URL, ...args: unknown[]) => {
    const reply = args[0];
    if (!holdGuardReply.current || typeof options !== 'object' || options instanceof URL
      || options.path !== '/v1/session-rpc/call' || typeof reply !== 'function') {
      return Reflect.apply(http.request, http, [options, ...args]);
    }
    let method: string | undefined;
    const outgoing = http.request(options, async (incoming: IncomingMessage) => {
      if (method) await holdGuardReply.current?.(method);
      reply(incoming);
    });
    const send = outgoing.end;
    outgoing.end = ((body: unknown, ...endArgs: unknown[]) => {
      if (typeof body === 'string') method = JSON.parse(body).packet?.method;
      return Reflect.apply(send, outgoing, [body, ...endArgs]);
    }) as typeof outgoing.end;
    return outgoing;
  }) as typeof http.request;
  return { ...http, request };
});

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // An ordinary computer's daemon runs outside the test host's jobs slice.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n') : filesystem.readFile(...args),
  };
});

let computer: Awaited<ReturnType<typeof startIdleStopComputer>>;
let cleanup: (() => Promise<void>) | undefined;
beforeAll(async () => {
  const send = Socket.prototype.emitWithAck;
  const release = Promise.withResolvers<void>();
  const published = Promise.withResolvers<unknown>();
  let heldStartupWrite = false;
  const wire = vi.spyOn(Socket.prototype, 'emitWithAck').mockImplementation(async function (this: Socket, event, ...args) {
    if (event === 'machine-update-metadata' && !heldStartupWrite) {
      const request = MachineUpdateMetadataRequestSchema.parse(args[0]);
      const metadata = decodePlainMachineStoredContent(request.metadata);
      if (metadata && typeof metadata === 'object' && 'agentInventory' in metadata) {
        heldStartupWrite = true;
        await release.promise;
        let reply: unknown;
        try {
          reply = await send.call(this, event, ...args);
          return reply;
        } finally {
          published.resolve(reply);
        }
      }
    }
    return await send.call(this, event, ...args);
  });
  try {
    computer = await startIdleStopComputer({
      registerCleanup: next => { cleanup = next; },
      async beforeSavePolicy(revision) {
        // Commit the delayed startup facts after the person reads the policy, before they save.
        release.resolve();
        const reply = MachineUpdateMetadataResponseSchema.parse(await published.promise);
        if (!('result' in reply) || reply.result !== 'success') throw new Error('Startup metadata write was refused');
        expect(reply.version).toBeGreaterThan(revision);
      },
    });
  } finally {
    release.resolve();
    wire.mockRestore();
  }
}, 120_000);
afterAll(async () => { await cleanup?.(); }, 120_000);

it('answers a message once when it arrives while the idle stop is ending the runner', async () => {
  await answersMessageSentDuringIdleStop(computer);
}, 300_000);

it('stays stopped when the person stops the Session while the idle stop is ending the runner', async () => {
  const { fixture, person, readNative, readSession, startSession, observeStops } = computer;
  const localId = randomUUID();
  let sessionId = '';
  const moments: string[] = [];
  let acted: Promise<readonly unknown[]> | undefined;
  const observed = observeStops((stopping, moment) => {
    if (stopping !== sessionId) return;
    moments.push(moment);
    if (acted || moment !== 'signal') return;
    acted = (async () => {
      const sent = await fetch(`${fixture.home.baseUrl}/v2/sessions/${sessionId}/pending`, { method: 'POST',
        headers: { authorization: `Bearer ${fixture.home.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'IDLE_STOP_HELD' },
            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
      return [sent.status, await person('session.stop', { sessionId })];
    })();
  });
  try {
    sessionId = await startSession('IDLE_STOP_OWN_FIRST');
    await computer.waitForIdleStop(sessionId, () => acted !== undefined);
    const results = await acted;
    expect(results, JSON.stringify(results)).toMatchObject([200, { ok: true }]);
    // Longer than the answered case above needs to start and finish its turn.
    await new Promise(resolve => setTimeout(resolve, 20_000));
  } finally { observed.mockRestore(); }
  expect(moments, 'the person stopped it before the idle stop was done').toEqual(['signal', 'person_stop', 'exit']);
  expect(await readSession(sessionId)).toMatchObject({ turns: [{ status: 'completed' }], pending: [{ localId }] });
  expect((await readNative()).filter(row => row.inputIds.includes(localId))).toEqual([]);
}, 300_000);

it('keeps an idle Session running while a task it handed off still works, and that task gets its message', async () => {
  const { person, readNative, readSession, startSession } = computer;
  let sessionId = '';
  let stopped = false;
  const observed = computer.observeStops((stopping, moment) => { stopped ||= moment === 'signal' && stopping === sessionId; });
  try {
    sessionId = await startSession('IDLE_STOP_RUN_PARENT');
    await vi.waitFor(async () => expect((await readSession(sessionId)).turns).toMatchObject([{ status: 'completed' }]),
      { timeout: 60_000, interval: 250 });
    const started = await person('execution.run.start', { sessionId, intent: 'delegate',
      backendTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
      instructions: 'IDLE_STOP_HOLD', permissionMode: 'default', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming' });
    if (!started.ok) throw new Error(JSON.stringify(started));
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const readRun = async () => {
      const read = await person('execution.run.get', { sessionId, runId });
      if (!read.ok) throw new Error(JSON.stringify(read));
      return ExecutionRunGetResponseSchema.parse(read.result).run;
    };
    await vi.waitFor(async () => expect((await readNative()).filter(row => row.text.includes('IDLE_STOP_HOLD'))).toHaveLength(1),
      { timeout: 30_000, interval: 250 });
    // Past the idle minute in which an idle Session is stopped.
    await new Promise(resolve => setTimeout(resolve, 90_000));
    expect(stopped, 'the idle stop ended a working task').toBe(false);
    expect(await readRun()).toMatchObject({ status: 'running' });
    const localId = randomUUID();
    const accepted = await person('session.message.send', { sessionId, localId, message: 'IDLE_STOP_TO_RUN',
      recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' });
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
    await computer.releaseHeldAgent();
    await vi.waitFor(async () => expect((await readNative()).filter(row => row.inputIds.includes(localId))).toHaveLength(1),
      { timeout: 30_000, interval: 250 });
    await vi.waitFor(async () => expect((await readRun()).status).not.toBe('running'), { timeout: 30_000, interval: 250 });
  } finally { observed.mockRestore(); }
}, 300_000);

it('keeps the person’s stop when an idle notice is still settling', async () => {
  const { fixture, person, startSession, waitForIdleStop } = computer;
  const sessionId = await startSession('IDLE_STOP_PERSON_FIRST');
  const idleSessionId = await startSession('IDLE_STOP_COMPUTER_ONLY');
  const method = `${sessionId}:${SESSION_RPC_METHODS.SESSION_GUARD_NOTICE}`;
  const releaseNotice = Promise.withResolvers<void>();
  let receivedNotice = false;
  const hold = (received: string) => {
    if (received !== method) return;
    receivedNotice = true;
    return releaseNotice.promise;
  };
  holdGuardReply.current = hold;
  const send = Socket.prototype.emitWithAck;
  const wire = vi.spyOn(Socket.prototype, 'emitWithAck').mockImplementation(async function (this: Socket, event, ...args) {
    const response = await send.call(this, event, ...args);
    if (event === 'rpc-call') await hold((args[0] as { method: string }).method);
    return response;
  });
  const readStops = async (target: string) => {
    const page = await runWithServerHttpBaseUrl(fixture.home.baseUrl, () => fetchSessionSystemRecordsPage({
      token: fixture.home.token, sessionId: target, namespace: 'activity', kind: 'session_stop.v1',
    }));
    return page.records.map(({ content }) => SessionStopRecordV1StoredSchema.parse(content.t === 'plain' ? content.v : undefined));
  };
  try {
    await waitForIdleStop(sessionId, () => receivedNotice);
    expect(await readStops(sessionId)).toMatchObject([{ rule: 'idle_sessions', status: 'requested' }]);
    expect(await person('session.stop', { sessionId })).toMatchObject({ ok: true });
    releaseNotice.resolve();
    await vi.waitFor(async () => expect(await readStops(idleSessionId))
      .toMatchObject([{ rule: 'idle_sessions', status: 'stopped' }]), { timeout: 150_000, interval: 250 });
    expect(await readStops(sessionId)).toMatchObject([{ rule: 'idle_sessions', status: 'cancelled' }]);
  } finally {
    releaseNotice.resolve();
    wire.mockRestore();
    holdGuardReply.current = undefined;
  }
}, 300_000);

it('dispatches Office selections for the owner and a Full guest on fresh and Guard-resumed Sessions', async () => {
  const { fixture, readNative, readSession, startSession, submitInitialInput, observeStops, waitForIdleStop } = computer;
  const guest = await fixture.home.createMachineMember('view');
  const selection = 'Prices B6';
  const structuredInput = {
    v: 1,
    composerAttachments: [{
      v: 1, instanceId: 'prices-b6', attachment: { pluginId: 'happier.document-previews', localId: 'office-selection' },
      key: 'prices-b6', presentation: { label: selection, typeLabel: 'Office selection' },
      value: {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'prices', machineId: fixture.machineId, path: 'prices.xlsx' },
          place: { format: 'xlsx', sheet: 'Prices', range: 'B6' }, sha256: 'a'.repeat(64), label: selection },
        cells: [{ ref: 'B6', value: 24, text: '€24' }], outline: [],
      },
    }],
  } satisfies import('@happier-dev/protocol').HappierStructuredInputV1;
  const completed = { status: 'completed', issue: null };
  const settledTurns = (sessionId: string, count: number, accountId?: string) => vi.waitFor(async () => {
    const { turns, pending } = await readSession(sessionId, accountId);
    expect(turns).toHaveLength(count);
    expect(pending).toEqual([]);
    expect(turns.every(turn => turn.status === 'completed' || turn.status === 'failed')).toBe(true);
    return turns.map(turn => ({
      status: turn.status,
      issue: turn.lastRuntimeIssueJson ? JSON.parse(turn.lastRuntimeIssueJson) : null,
    }));
  }, { timeout: 60_000, interval: 250 });

  let idleSession = '';
  let exited = false;
  const observed = observeStops((sessionId, moment) => { if (moment === 'exit' && sessionId === idleSession) exited = true; });
  try {
    idleSession = await startSession('IDLE_STOP_CUSTODY_BASELINE', undefined, guest);
    expect(await settledTurns(idleSession, 1, guest.accountId), 'guest baseline').toEqual([completed]);
    const freshOwner = await startSession('IDLE_STOP_CUSTODY_OWNER', undefined, undefined, structuredInput);
    expect(await settledTurns(freshOwner, 1), 'fresh owner').toEqual([completed]);
    const freshGuest = await startSession('IDLE_STOP_CUSTODY_GUEST', undefined, guest, structuredInput);
    expect(await settledTurns(freshGuest, 1, guest.accountId), 'fresh guest').toEqual([completed]);

    await waitForIdleStop(idleSession, () => exited);
    const localId = randomUUID();
    const response = await fetch(`${fixture.home.baseUrl}/v2/sessions/${idleSession}/pending`, { method: 'POST',
      headers: { authorization: `Bearer ${guest.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'IDLE_STOP_CUSTODY_RESUME' },
          meta: withSessionInputRequestV1({ happierStructuredInputV1: structuredInput },
            { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
    expect(response.status, await response.text()).toBe(200);
    expect(await settledTurns(idleSession, 2, guest.accountId), 'resumed guest').toEqual([completed, completed]);

    const native = await readNative();
    expect(native.filter(row => row.inputIds.includes(localId)), 'resumed guest text delivery')
      .toMatchObject([{ open: { kind: 'resume' }, text: expect.stringContaining('IDLE_STOP_CUSTODY_RESUME') }]);
    const delivered = native.filter(row => row.text.includes('B6: €24 (stored value 24)'));
    expect(delivered.map(row => ({ kind: row.open.kind,
      input: row.text.match(/IDLE_STOP_CUSTODY_(?:OWNER|GUEST|RESUME)/u)?.[0] })), 'Office selection deliveries').toEqual([
      { kind: 'create', input: 'IDLE_STOP_CUSTODY_OWNER' },
      { kind: 'create', input: 'IDLE_STOP_CUSTODY_GUEST' },
      { kind: 'resume', input: 'IDLE_STOP_CUSTODY_RESUME' },
    ]);

    const withdrawnGuest = await fixture.home.createMachineMember('view');
    expect(await withdrawnGuest.withdrawAccess()).toEqual({ kind: 'removed', effectiveAccess: 'none' });
    await expect(submitInitialInput('IDLE_STOP_CUSTODY_WITHDRAWN', withdrawnGuest, structuredInput))
      .resolves.toMatchObject({ ok: false, effectAttempted: false });
    expect((await fixture.home.readWorkflowSessionEffects(withdrawnGuest.accountId)).sessions).toEqual([]);
    expect((await readNative()).some(row => row.text.includes('IDLE_STOP_CUSTODY_WITHDRAWN'))).toBe(false);
  } finally { observed.mockRestore(); }
}, 300_000);
