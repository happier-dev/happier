import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { SESSION_WAKE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionScheduledWakeV1Schema } from '@happier-dev/protocol/actions/specs/session/control';
import { settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import type { SessionProviderInputConsumer } from '@/api/session/sessionClientPort';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createHappierMcpServer } from './createHappierMcpServer';
import type { HappyMcpSessionClient } from './startHappyServer';
import { createSessionMcpToolInventory } from './server/sessionMcpToolInventory';
import { createScheduledSessionWakes } from '@/agent/runtime/session/contextOnly/scheduledSessionWakes';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';

describe('Session built-in Happier tools selection', () => {
  it('registers no built-in tools in the real MCP inventory after opt-out', async () => {
    const session = createMutableApiSessionClientFixture({ metadata: createTestMetadata({
      mcpSelectionV1: { v: 1, managedServersEnabled: false, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [] },
    }) });
    const runtime = createHappierMcpServer(session);
    const client = new Client({ name: 'restricted-session', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([]);
      expect(runtime.toolNames).toEqual([]);
    } finally {
      await client.close();
      await runtime.mcp.close();
    }
  });

  it('only advertises scheduled wakes while the Session owns their action port', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-wake-tools-'));
    const session: HappyMcpSessionClient = createMutableApiSessionClientFixture({ metadata: createTestMetadata() });
    const inventory = createSessionMcpToolInventory({ client: session, happierToolsEnabled: true,
      actionSettingsProvider: createActionSettingsProvider(), hasAuthenticatedRuntime: true,
      requiredDirectActionIds: SESSION_WAKE_ACTION_IDS_V1 });
    const wakeTools = () => inventory([]).tools.map(tool => tool.name).filter(name => name.startsWith('session_wake_'));
    try {
      expect(wakeTools()).toEqual([]);
      session.sessionWakeControl = createScheduledSessionWakes({ homeDir: home, deviceKeyFile: join(home, 'device-key.json'),
        home: 'home', accountId: 'owner-account', sessionId: session.sessionId,
        connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; }, onRefusal: async (_localId, refusal) => { throw new Error(refusal.code); } }).control;
      expect(wakeTools().sort()).toEqual(['session_wake_cancel', 'session_wake_list', 'session_wake_schedule']);
      session.getAgentStartRunCaller = () => ({ hostSessionId: session.sessionId, callingRunId: 'nested-run', callingRunDepth: 0 });
      expect(wakeTools()).toEqual([]);
    } finally {
      inventory.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps the person and permission mode of each scheduled turn after reopening', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-wake-person-'));
    const sessionId = 'wake-person-session';
    const accountId = 'owner-account';
    const deviceKeyFile = join(home, 'device-key.json');
    const attribution = (requestRef: string, requesterAccountId: string) => ActionRequestAttributionV1Schema.parse({
      requestRef, requester: { serverId: 'home', accountId: requesterAccountId }, persona: { serverId: 'home', sessionId }, origin: null,
    });
    const session: HappyMcpSessionClient = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ permissionMode: 'yolo' }), overrides: {
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0 } });
    let witness: AgentInvocationTurnAdmissionWitness | null = null;
    session.getActiveTurnAdmissionWitness = () => witness;
    const openWakes = () => createScheduledSessionWakes({ homeDir: home, deviceKeyFile, home: 'home', accountId,
      sessionId, connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; }, onRefusal: async (_localId, refusal) => { throw new Error(refusal.code); } });
    session.sessionWakeControl = openWakes().control;
    const openRuntime = () => createHappierMcpServer(session, { authorityScope: 'session', sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: createActionSettingsProvider() });
    let runtime = openRuntime();
    try {
      const at = new Date(Date.now() + 60_000).toISOString();
      const execute = (actionId: string, input: unknown) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
      const publicWakes: Array<ReturnType<typeof SessionScheduledWakeV1Schema.parse>> = [];
      for (const [reason, person, admittedPermissionCeiling, nativeRealtime] of [
        ['default wake', 'contributor', 'default', false],
        ['owner wake', accountId, 'default', false],
        ['another default wake', 'contributor', 'default', false],
        ['other contributor wake', 'other-contributor', 'default', false],
        ['safe mode wake', 'contributor', 'safe-yolo', true],
      ] as const) {
        const inputId = `input-${reason}`;
        witness = { turnId: `turn-${reason}`, inputId, callerPermissionMode: 'yolo',
          ...(nativeRealtime ? {
            nativeRealtimeAdmission: { admissionId: inputId, occurrenceId: 'wake-occurrence', attemptId: 'wake-attempt' },
            userMessageSeq: null, userMessageSeqs: [], signal: new AbortController().signal,
          } : { userMessageSeq: 1, userMessageSeqs: [1] }),
          actionRequestAttributionV1: attribution(inputId, person),
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling } };
        const scheduled = await execute('session.wake.schedule', { at, reason });
        expect(scheduled).toMatchObject({ ok: true });
        const wake = SessionScheduledWakeV1Schema.parse('result' in scheduled ? scheduled.result : null);
        publicWakes.push({ ...wake, reason });
      }
      const reopened = openWakes();
      await runtime.mcp.close();
      session.sessionWakeControl = reopened.control;
      runtime = openRuntime();
      const listed = await execute('session.wake.list', {});
      expect(listed.ok).toBe(true);
      expect('result' in listed ? listed.result : null).toEqual({ wakes: publicWakes });
      vi.setSystemTime(new Date(at));
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(JSON.stringify, {
        batcher: combinePermissionModeQueuedPrompts,
      });
      let consume: SessionProviderInputConsumer | undefined;
      registerPermissionModeMessageQueueBinding({ session: { sessionId, onUserMessage: handler => { consume = handler; }, updateMetadata() {} },
        queue, getCurrentPermissionMode: () => 'yolo', setCurrentPermissionMode() {} });
      const names = (...reasons: string[]) => publicWakes.filter(wake => reasons.some(reason => reason === wake.reason));
      const signal = new AbortController().signal;
      for (const [person, permission, mode, expectedWakes] of [
        ['contributor', 'default', 'default', names('default wake', 'another default wake')],
        [accountId, undefined, 'yolo', names('owner wake')],
        ['other-contributor', 'default', 'default', names('other contributor wake')],
        ['contributor', 'safe-yolo', 'safe-yolo', names('safe mode wake')],
      ] as const) {
        const requestedCeilings: unknown[] = [];
        await reopened.flushDue(async ({ localId, text, inputAdmission: { request } }) => {
          requestedCeilings.push(request.permission.requestedPermissionCeiling);
          const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
          const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'yolo', inputAdmissionReceipt });
          consume?.({ role: 'user', localId, content: { type: 'text', text }, inputAdmissionReceipt,
            actionRequestAttributionV1: request.actionRequestAttributionV1, meta: withSessionInputAuthorityV1({}, authority) });
          return { status: 'accepted', localId };
        }, signal);
        expect(requestedCeilings).toEqual([permission]);
        expect(queue.size()).toBe(1);
        const queued = await queue.waitForMessagesAndGetAsString(signal);
        expect(queued?.message.text).toBe(`Scheduled Session wake\n${JSON.stringify(expectedWakes)}`);
        expect(queued?.message.actionRequestAttributionV1?.requester?.accountId).toBe(person);
        expect(queued?.mode.permissionMode).toBe(mode);
      }
      expect(await execute('session.wake.list', {})).toMatchObject({ ok: true, result: { wakes: [] } });
    } finally {
      vi.useRealTimers();
      await runtime.mcp.close();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('schedules, lists and cancels through the signed Session Action surface', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-wake-actions-'));
    const sessionId = 'wake-actions-session';
    const session: HappyMcpSessionClient = createMutableApiSessionClientFixture({
      sessionId,
      metadata: createTestMetadata(),
      overrides: {
        getWorkDepth: () => 0,
        getHostTurnWorkDepth: () => 0,
      },
    });
    session.getActiveTurnAdmissionWitness = () => ({ turnId: 'wake-turn', inputId: 'wake-input',
      userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
    session.sessionWakeControl = createScheduledSessionWakes({ homeDir: home, deviceKeyFile: join(home, 'device-key.json'),
      home: 'home', accountId: 'owner-account', sessionId,
      connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; }, onRefusal: async (_localId, refusal) => { throw new Error(refusal.code); } }).control;
    const runtime = createHappierMcpServer(session, {
      authorityScope: 'session',
      sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: createActionSettingsProvider(),
    });
    const execute = (actionId: string, input: unknown) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
    try {
      const scheduled = await execute('session.wake.schedule', { inMinutes: 5, reason: 'dispose after verification' });
      expect(scheduled).toMatchObject({ ok: true });
      const wake = SessionScheduledWakeV1Schema.parse('result' in scheduled ? scheduled.result : null);
      const listed = await execute('session.wake.list', {});
      expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { wakes: [wake] } });
      await expect(execute('session.wake.cancel', { wakeId: wake.wakeId })).resolves.toMatchObject({ ok: true, result: { cancelled: true } });
      await expect(execute('session.wake.list', {})).resolves.toMatchObject({ ok: true, result: { wakes: [] } });
    } finally {
      await runtime.mcp.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
