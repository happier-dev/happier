import { expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { SESSION_MCP_BEARER_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { connectSessionMcpClient, readSessionMcpContextFromEnvironment } from '@/mcp/runtime/sessionMcpLocalClient';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

const accountChanges = [
  ['settings.set', { anchor: 'session.composer.inactiveResume', value: false }],
  ['secrets.delete', { secretId: 'owner-secret', expectedUpdatedAt: 1 }],
  ['secrets.export', { target: { contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'account', vaultId: 'vault' },
    secrets: [{ secretId: 'owner-secret', expectedUpdatedAt: 1 }] }],
  ['connectedServices.accounts.rename', { account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' }, label: 'Changed' }],
] as const;

const call = async (tools: Client, actionId: string, input: unknown) => {
  const reply = CallToolResultSchema.parse(await tools.callTool({ name: 'action_execute', arguments: { actionId, input } }));
  const content = reply.content.find(row => row.type === 'text');
  if (content?.type !== 'text') throw new Error('Missing tool response');
  return { isError: reply.isError === true, text: content.text };
};

/** Home's own answers about the one computer and Session. */
const registerHomeRoutes: NonNullable<Parameters<typeof withAdmittedSessionRun>[0]['registerHomeRoutes']> = home => {
  const machine = { active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null, ...MachinePublishedRowV1Schema.parse({ id: 'admitted-machine', installationId: 'admitted-installation', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, storageMode: 'plain', kind: 'persistent',
    keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 },
    access: { custodian: { accountId: 'alice', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } }) };
  home.get('/v1/machines/admitted-machine', async () => ({ machine }));
  home.post('/v1/machines/read-batch', async () => ({ results: [{ machineId: machine.id, status: 'found', machine }] }));
  home.get('/v2/sessions/admitted-session', async () => ({ session: createSessionRecordFixture({ id: 'admitted-session', encryptionMode: 'plain',
    active: true, share: null, metadata: JSON.stringify(createTestMetadata({ machineId: 'admitted-machine' })) }) }));
};

it.each([
  { sender: 'a guest', accountId: 'guest', refused: true },
  { sender: 'the owner', accountId: 'alice', refused: false },
])('a Run keeps the person who asked for it: $sender', async ({ accountId, refused }) => {
  await withAdmittedSessionRun({ resume: true, accountSettings: { workDepthLimit: 2 }, tools: { async executeAccountAction(operation) {
    const { witness } = operation;
    return await createActionExecutor({}).execute(operation.actionId, operation.input, { surface: 'mcp', defaultSessionId: 'admitted-session',
      runtimeAccountId: 'alice', serverId: 'home', ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
      ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}) });
  } }, parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes, async run(fixture) {
    const { session, directory, credentials } = fixture;
    const persona = { serverId: session.getServerBinding().serverId, sessionId: session.sessionId };
    // The Session's own turn: the Home's receipt names who sent the message, and the native host admits it.
    const parentTurn = createNativeAgentSessionOperations({
      async send() { return { status: 'admitted' }; }, watch: () => ({ dispose() {} }), dispose() {},
    }, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: {} as AgentSessionRuntimeContext, cwd: directory, connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    await parentTurn.sendTurnPrompt('Start a Run for this.', { localId: 'message-1', turnId: 'turn-1', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId: session.sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: 'message-1', persona, messageRole: 'user', origin: null,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: refused ? 'sharedEditor' : 'owner' } }) });
    // The Session runs on its Agent's default and the first Run on a model of its own, so a child that takes the Session's shows.
    const readAppliedChildSelection = async () => ({ status: 'applied' as const, backendTarget: { kind: 'agent' as const, identity: fixture.agentIdentity },
      modelId: null, connectedServices: null });
    const readRoleSources = createRoleSourceReader({});
    const roles = createSessionRoleContext({ readMetadata: () => session.getMetadataSnapshot(), readRoleSources, readAppliedChildSelection,
      readOrganization: async () => ({ manager: null, origin: null }), readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) });
    const parentTools = createHappierMcpServer(applyRunnerMcpSessionContext(session, {
      getSessionRoleContext: () => roles, readRoleSources,
      getBackendTarget: () => ({ kind: 'agent', identity: fixture.agentIdentity }),
      getPermissionMode: () => 'yolo',
      getActiveTurnAdmissionWitness: () => parentTurn.readActiveTurnAdmissionWitness?.() ?? null,
      getActiveTurnPermissionWitness: () => parentTurn.readActiveTurnAdmissionWitness?.() ?? null,
    }), { authorityScope: 'account', credentials, sessionCredentials: credentials });
    const parent = new Client({ name: 'session-agent', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await parentTools.mcp.connect(serverTransport);
    await parent.connect(clientTransport);

    // What the Agent of each Run does with the tools it was given. The first Run starts two more; theirs would pass the depth limit.
    const runs: { depth: number; model: string | null | undefined; replies: Awaited<ReturnType<typeof call>>[]; children: Awaited<ReturnType<typeof call>>[] }[] = [];
    const failures: unknown[] = [];
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Tidy the Account.',
      permissionMode: 'yolo', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
    fixture.nativeOpen.mockImplementation(async opened => {
      let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const emit = (event: Record<string, unknown>) => listener?.({ ...event, sessionId: opened.sessionId, sequence: ++sequence,
        emittedAtMs: Date.now() } as AgentSessionRuntimeEvent);
      return {
        watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: `native-${opened.sessionId}` });
          return { dispose() { listener = undefined; } }; },
        async send(request) {
          const { turnId } = request.delivery;
          emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
          emit({ kind: 'turn-start', turnId, startedBy: 'host' });
          void (async () => {
            const bridge = opened.mcpServers?.happier;
            if (!bridge || !('command' in bridge)) throw new Error(`Missing Run tools: ${JSON.stringify(opened.mcpServers)}`);
            const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(bridge.env ?? {}),
              bearerToken: bridge.env?.[SESSION_MCP_BEARER_ENV] });
            try {
              const run: (typeof runs)[number] = { depth: runs.length, model: opened.configuration?.model.value, replies: [], children: [] };
              if (run.depth > 2) return;
              runs.push(run);
              for (const [actionId, input] of accountChanges) run.replies.push(await call(tools.client, actionId, input));
              for (const choice of run.depth === 0 ? [{}, { modelId: 'chosen-model' }] : [{}]) {
                run.children.push(await call(tools.client, 'execution.run.start', { ...start, ...choice }));
              }
            } finally { await tools.close(); }
          })().catch(error => { failures.push(error); }).finally(() => {
            emit({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ summary: 'Done.', deliverables: [] }) });
            emit({ kind: 'turn-complete', turnId });
          });
          return { status: 'admitted' };
        },
        async cancel(request) { emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
          return { status: 'requested', turnId: request.turnId }; },
        async dispose() {},
      } satisfies AgentSessionRuntime;
    });
    try {
      const started = await call(parent, 'execution.run.start', { ...start, modelId: 'run-model' });
      expect(started, JSON.stringify([started.text, fixture.readHomeBoundary(), fixture.daemonObservations])).toMatchObject({ isError: false });
      await vi.waitFor(() => { expect([failures, runs.map(run => run.children.map(child => child.isError ? child.text : 'started'))])
        .toEqual([[], [['started', 'started'], [expect.stringContaining('work_depth_exceeded')], [expect.stringContaining('work_depth_exceeded')]]]); }, { timeout: 60_000 });
      expect(runs.map(run => run.model).sort()).toEqual(['chosen-model', 'run-model', 'run-model']);
      const refusal = expect.objectContaining({ isError: true, text: expect.stringContaining('Ask the Session owner to send this request') });
      for (const run of runs) {
        expect.soft(run.replies, `depth ${run.depth}`).toEqual(accountChanges.map(() => refused ? refusal : expect.not.objectContaining({
          text: expect.stringContaining('Ask the Session owner to send this request') })));
      }
      // Reopening a Run after a restart reads its stored start.
      for (const reply of [started, ...runs[0]!.children]) {
        const { runId } = JSON.parse(reply.text) as { runId: string };
        expect.soft((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ launch: {
          actionRequestAttributionV1: { requester: { accountId } } } });
      }
    } finally {
      await parent.close();
      await parentTools.mcp.close();
      await parentTurn.resetOrDisposeRuntime();
    }
  } });
}, 120_000);

it('a Run\'s later turns act for the person each one came from, on every road that starts them', async () => {
  await withAdmittedSessionRun({ resume: true, tools: { async executeAccountAction(operation) {
    const { witness } = operation;
    return await createActionExecutor({}).execute(operation.actionId, operation.input, { surface: 'mcp', defaultSessionId: 'admitted-session',
      runtimeAccountId: 'alice', serverId: 'home', ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
      ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}) });
  } }, parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes, async run(fixture) {
    const { session, directory, credentials } = fixture;
    const persona = { serverId: session.getServerBinding().serverId, sessionId: session.sessionId };
    let messages = 0;
    /** One turn of the Session: Home's receipt names its sender, and that turn's Agent makes the call. */
    const askIn = async (accountId: 'guest' | 'alice', actionId: string, input: unknown) => {
      const id = `turn-${++messages}`;
      const turn = createNativeAgentSessionOperations({ async send() { return { status: 'admitted' }; }, watch: () => ({ dispose() {} }), dispose() {} },
        session.sessionId, undefined, undefined, undefined, undefined, undefined, {
          context: {} as AgentSessionRuntimeContext, cwd: directory, connectedAccounts: [],
          capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
          cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        });
      await turn.sendTurnPrompt('Do this.', { localId: id, turnId: id, userMessageSeq: messages, userMessageSeqs: [messages],
        agentStartCaller: { kind: 'session', sessionId: session.sessionId, starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: id, persona, messageRole: 'user', origin: null,
          inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId,
            sessionRelationship: accountId === 'alice' ? 'owner' : 'sharedEditor' } }) });
      const tools = createHappierMcpServer(applyRunnerMcpSessionContext(session, { getPermissionMode: () => 'yolo',
        getActiveTurnAdmissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
        getActiveTurnPermissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
      }), { authorityScope: 'account', credentials, sessionCredentials: credentials });
      const client = new Client({ name: 'session-agent', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await tools.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      try { return await call(client, actionId, input); }
      finally { await client.close(); await tools.mcp.close(); await turn.resetOrDisposeRuntime(); }
    };

    // The Agent of every Run turn tries one thing only the owner's own work may do, then answers.
    let ownersOnly: readonly [string, object] = accountChanges[0];
    const turns: string[] = [];
    const failures: unknown[] = [];
    let answer: object = { summary: 'Done.', deliverables: [] };
    fixture.nativeOpen.mockImplementation(async opened => {
      let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const emit = (event: Record<string, unknown>) => listener?.({ ...event, sessionId: opened.sessionId, sequence: ++sequence,
        emittedAtMs: Date.now() } as AgentSessionRuntimeEvent);
      return {
        watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: 'native-run' });
          return { dispose() { listener = undefined; } }; },
        async send(request) {
          const { turnId } = request.delivery;
          emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
          emit({ kind: 'turn-start', turnId, startedBy: 'host' });
          void (async () => {
            const bridge = opened.mcpServers?.happier;
            if (!bridge || !('command' in bridge)) throw new Error('Missing Run tools');
            const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(bridge.env ?? {}),
              bearerToken: bridge.env?.[SESSION_MCP_BEARER_ENV] });
            try {
              const { text } = await call(tools.client, ...ownersOnly);
              turns.push(text.includes('Ask the Session owner to send this request') ? 'guest' : 'owner');
            }
            finally { await tools.close(); }
          })().catch(error => { failures.push(error); }).finally(() => {
            emit({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify(answer) });
            emit({ kind: 'turn-complete', turnId });
          });
          return { status: 'admitted' };
        },
        async cancel(request) { emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
          return { status: 'requested', turnId: request.turnId }; },
        async dispose() {},
      } satisfies AgentSessionRuntime;
    });
    const settled = async (runId: string, expected: readonly string[]) => {
      await vi.waitFor(() => { expect([failures, turns]).toEqual([[], expected]); }, { timeout: 60_000 });
      await vi.waitFor(async () => { expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
        { signal: new AbortController().signal, callerAuthority: 'present_user' })).toMatchObject({
        run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }); }, { timeout: 60_000, interval: 500 });
    };
    const accepted = (reply: Awaited<ReturnType<typeof call>>) => {
      expect(reply, JSON.stringify([reply.text, fixture.readHomeBoundary()])).toMatchObject({ isError: false });
      return JSON.parse(reply.text) as { runId: string; result?: { runId: string } };
    };
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Tidy the Account.',
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', childSelection: 'agentDefault' };

    // A guest's turn ensures a Run; then the owner and the guest take turns in that one Run.
    const { runId, ...ensured } = accepted(await askIn('guest', 'execution.run.ensure_or_start', { start }));
    expect(ensured).toMatchObject({ created: true });
    await settled(runId, ['guest']);
    const resume = { runId, message: 'Go on.', resume: true };
    accepted(await askIn('alice', 'execution.run.send', { ...resume, localInputId: 'second' }));
    await settled(runId, ['guest', 'owner']);
    accepted(await askIn('guest', 'execution.run.send', { ...resume, localInputId: 'third' }));
    await settled(runId, ['guest', 'owner', 'guest']);

    // The owner's review: a guest's follow-up is the guest's work.
    turns.length = 0;
    // A review is read-only, so its Agent asks for the Session above this one instead.
    ownersOnly = ['session.status.get', { sessionId: { selector: 'manager' } }];
    answer = { summary: 'Reviewed.', overviewMarkdown: 'Reviewed.', findings: [], questions: [], assumptions: [] };
    const review = accepted(await askIn('alice', 'execution.run.start', { ...start, intent: 'review', permissionMode: 'read_only' }));
    await settled(review.runId, ['owner']);
    answer = { answerMarkdown: 'Because.' };
    const followUp = accepted(await askIn('guest', 'execution.run.action', { runId: review.runId, actionId: 'review.follow_up',
      input: { findingIds: [], messageMarkdown: 'Why?' } }));
    expect(followUp.result?.runId).toEqual(expect.any(String));
    await vi.waitFor(() => { expect([failures, turns]).toEqual([[], ['owner', 'guest']]); }, { timeout: 60_000 });
  } });
}, 240_000);
