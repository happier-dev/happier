import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { SESSION_WAKE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionScheduledWakeV1Schema } from '@happier-dev/protocol/actions/specs/session/control';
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
        connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; } }).control;
      expect(wakeTools().sort()).toEqual(['session_wake_cancel', 'session_wake_list', 'session_wake_schedule']);
      session.getAgentStartRunCaller = () => ({ hostSessionId: session.sessionId, callingRunId: 'nested-run', callingRunDepth: 0 });
      expect(wakeTools()).toEqual([]);
    } finally {
      inventory.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps the person of the scheduling turn with the wake', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-wake-person-'));
    const sessionId = 'wake-person-session';
    const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'wake-input', requester: { serverId: 'home', accountId: 'contributor' },
      persona: { serverId: 'home', sessionId }, origin: null });
    const session: HappyMcpSessionClient = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata(), overrides: {
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0 } });
    session.getActiveTurnAdmissionWitness = () => ({ turnId: 'wake-turn', inputId: 'wake-input', userMessageSeq: 1, userMessageSeqs: [1],
      actionRequestAttributionV1: attribution, agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
    const wakes = createScheduledSessionWakes({ homeDir: home, deviceKeyFile: join(home, 'device-key.json'), home: 'home', accountId: 'owner-account',
      sessionId, connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; } });
    session.sessionWakeControl = wakes.control;
    const runtime = createHappierMcpServer(session, { authorityScope: 'session', sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: createActionSettingsProvider() });
    try {
      const at = new Date(Date.now() + 60_000).toISOString();
      expect(await runtime.executeTool({ toolName: 'action_execute', args: { actionId: 'session.wake.schedule', input: { at } } })).toMatchObject({ ok: true });
      vi.setSystemTime(new Date(at));
      const people: unknown[] = [];
      await wakes.flushDue(async input => {
        people.push(input.actionRequestAttributionV1?.requester);
        return { status: 'accepted', localId: input.localId };
      }, new AbortController().signal);
      expect(people).toEqual([attribution.requester]);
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
        getActiveTurnAdmissionWitness: () => ({ turnId: 'wake-turn', inputId: 'wake-input',
          userMessageSeq: 1, userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }),
      },
    });
    session.sessionWakeControl = createScheduledSessionWakes({ homeDir: home, deviceKeyFile: join(home, 'device-key.json'),
      home: 'home', accountId: 'owner-account', sessionId,
      connection: { readEpoch: () => 0, subscribe: () => () => undefined }, onError: error => { throw error; } }).control;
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
