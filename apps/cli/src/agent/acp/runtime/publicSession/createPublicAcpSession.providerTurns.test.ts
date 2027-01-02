import { describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { createAntigravityBackgroundContinuation } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/backgroundContinuation';
import { projectKimiTerminalEvidence } from '../../../../../../../packages/plugins/kimi/src/agent/acp/failures';
import { createKimiWireSource } from '../../../../../../../packages/plugins/kimi/src/agent/acp/wireSource';
import { kimiExternalSessionsContribution } from '../../../../../../../packages/plugins/kimi/src/agent/externalSessions/contribution';
import { writeKimiFixture } from '../../../../../../../packages/plugins/kimi/src/agent/externalSessions/__fixtures__/kimiCode.test-support';
import { projectKimiChildTasks, resolveKimiAgentToolName } from '../../../../../../../packages/plugins/kimi/src/agent/acp/childTasks';
import type { AgentAcpProviderTurnSourceFactory, AgentAcpProviderTurnSourceHost, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { TestInteractions, type TestInteractionRequester } from '@/agent/acp/testkit/interactionsFixture';
import { writeProviderTurnAgent } from '../../testkit/providerTurnAgent';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createMemberTranscriptFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import type { MemberTranscriptFilesystemWithNativeHome } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { createPublicAcpSession, createPublicAcpSessionFromAwaitableAdapter, type PublicAcpAwaitableAdapter, type PublicAcpSessionRuntime, type PublicAcpComposerDependencies } from './createPublicAcpSession';

it('reopens the exact local Kimi journal reported at native ACP open', async () => {
  await withTempDir('kimi-retained-acp-', async directory => {
    const home = join(await realpath(directory), 'isolated-home');
    const nativeSessionId = 'owned';
    const journal = await writeKimiFixture(home, nativeSessionId);
    const decoy = await writeKimiFixture(join(directory, 'elsewhere'), nativeSessionId);
    const retainedFixture = new URL('../../../../../../../packages/plugins/kimi/src/agent/externalSessions/__fixtures__/kimi-2.9.1-initial.jsonl', import.meta.url);
    await writeFile(journal.wirePath, await readFile(retainedFixture));
    await writeFile(join(home, 'session_index.jsonl'), JSON.stringify({
      sessionId: nativeSessionId, sessionDir: journal.sessionDir, workDir: directory,
    }) + '\n');
    const signal = new AbortController().signal;
    const executable = writeProviderTurnAgent(directory);
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'retained-kimi', cwd: directory }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' }, env: { KIMI_CODE_HOME: home } },
      providerTurnSource: createKimiWireSource(), definition: { mcp: { policy: 'pass_through' } },
    }, {
      pluginId: 'happier.agent.kimi', agentId: 'kimi', signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
        kind: 'binary', executablePath: process.execPath, args: [executable],
      } }) },
      interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    try {
      const currentId = runtime.getProviderSessionId?.();
      expect(currentId).toBe(nativeSessionId);
      const source = runtime.describeExternalTranscriptSource?.({ providerSessionId: nativeSessionId, nativeSessionLogPath: null });
      expect(source).toEqual({ kind: 'kimiCodeHome', homeDir: home, sessionDirectory: journal.sessionDir });
      if (!source) throw new Error('Native Kimi journal was not reported');
      const request = { ...createExternalSessionsInvocationFixture(signal), source,
        remoteSessionId: nativeSessionId, direction: 'older' as const, maxItems: 10,
        maxSerializedBytes: 100_000, recordedNativeSource: true as const };
      await expect(kimiExternalSessionsContribution.pageTranscript(request)).resolves.toMatchObject({ ok: true, value: { items: [
        { raw: { role: 'user', content: { text: 'Remember the orchard label orchard-rainier. Reply stored.' } } },
        { raw: { role: 'agent', content: { data: { type: 'message', message: 'stored' } } } },
      ] } });
      await rm(journal.wirePath);
      expect(await readFile(decoy.wirePath, 'utf8')).toContain('A short question');
      await expect(kimiExternalSessionsContribution.resolveLinkIdentity(request)).resolves.toMatchObject({
        ok: false, code: 'candidate_not_found',
      });
    } finally { await runtime.dispose(); }
  });
});

it.each([
  { nativeCode: 'turn.agent_busy', manualCompaction: true },
  { nativeCode: 'turn.agent_busy', manualCompaction: false },
  { nativeCode: 'turn.agent_busy', manualCompaction: true, cancelReason: 'user' },
  { nativeCode: 'turn.agent_busy', manualCompaction: true, cancelReason: 'hostShutdown' },
  { nativeCode: 'turn.agent_busy', manualCompaction: true, cancelReason: 'sessionDispose' },
  { nativeCode: 'turn.some_other_failure', manualCompaction: true },
] as const)('settles an unread input from $nativeCode with a manual compaction ($manualCompaction, cancel: $cancelReason)', async scenario => {
  const { nativeCode, manualCompaction } = scenario;
  const cancelReason = 'cancelReason' in scenario ? scenario.cancelReason : undefined;
  await withTempDir('kimi-compaction-acp-', async directory => {
    const cwd = await realpath(directory);
    const home = join(cwd, 'native-home');
    const journal = await writeKimiFixture(home, 'owned');
    const wire = (event: object) => JSON.stringify(event) + '\n';
    await writeFile(journal.wirePath, wire({ type: 'metadata', protocol_version: '1.5' }));
    await writeFile(join(home, 'session_index.jsonl'), wire({ sessionId: 'owned', sessionDir: journal.sessionDir, workDir: cwd }));
    const script = writeProviderTurnAgent(cwd, { firstPromptError: {
      code: -32600, message: 'another turn is already in progress', data: { code: nativeCode },
    } });
    let waitingForCompaction = false;
    const openWireSource = createKimiWireSource();
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' }, env: { KIMI_CODE_HOME: home } },
      definition: { mcp: { policy: 'pass_through' }, sessionUpdates: { project: () => null, projectTerminalEvidence: projectKimiTerminalEvidence } },
      providerTurnSource: async host => {
        const source = await openWireSource(host);
        return {
          ...source,
          capturePromptRefusalRecovery() {
            const recover = source.capturePromptRefusalRecovery?.();
            return async signal => {
              const recovery = await recover?.(signal) ?? null;
              waitingForCompaction = recovery !== null;
              return recovery;
            };
          },
        };
      },
    }, {
      pluginId: 'happier.agent.kimi', agentId: 'kimi', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => { events.push(event); });
    try {
      if (manualCompaction) await appendFile(journal.wirePath, wire({ type: 'full_compaction.begin', agentId: 'main', source: 'manual' }));
      const delivery = { kind: 'newTurn', turnId: 'original-turn' } as const;
      await runtime.send({ inputIds: ['original-input'], input: { text: 'Follow up' }, delivery });
      if (nativeCode === 'turn.agent_busy' && manualCompaction) {
        expect(await runtime.requestExtension('test/status', {})).toMatchObject({ prompts: 1 });
        if (cancelReason) {
          await expect.poll(() => waitingForCompaction).toBe(true);
          expect(await runtime.cancel?.({ turnId: delivery.turnId, reason: cancelReason })).toMatchObject({ status: 'requested' });
          await expect.poll(() => events.find(event => event.kind === 'input-rejected')).toMatchObject({
            inputIds: ['original-input'],
            diagnostic: { code: cancelReason === 'user' ? 'input_stopped_before_read' : 'host_retired_before_dispatch' },
            retryable: cancelReason !== 'user',
          });
          expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-accepted' }));
          expect(await runtime.requestExtension('test/status', {})).toMatchObject({ prompts: 1 });
          return;
        }
        await appendFile(journal.wirePath, wire({ type: 'full_compaction.complete', agentId: 'main' }));
        await expect.poll(() => events.filter(event => event.kind === 'input-accepted')).toEqual([
          expect.objectContaining({ inputIds: ['original-input'], delivery }),
        ]);
        await expect.poll(() => events.filter(event => event.kind === 'turn-complete')).toEqual([
          expect.objectContaining({ turnId: delivery.turnId }),
        ]);
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-rejected' }));
        expect(await runtime.requestExtension('test/status', {})).toMatchObject({ prompts: 2 });
      } else {
        await expect.poll(() => events.find(event => event.kind === 'input-rejected')).toMatchObject({
          inputIds: ['original-input'], diagnostic: { code: 'acp_input_rejected_before_effect' },
        });
        expect(await runtime.requestExtension('test/status', {})).toMatchObject({ prompts: 1 });
      }
    } finally { subscription.dispose(); await runtime.dispose(); }
  });
});

it.skipIf(process.platform === 'win32').each([
  'owned', 'foreign', 'missing', 'owned-child', 'unmatched-child', 'foreign-child',
] as const)('opens a Kimi journal through the admitted member filesystem (%s)', async kind => {
  await withTempDir('kimi-member-acp-', async directory => {
    const memberHome = join(directory, 'unmounted-member');
    const nativeHome = join(memberHome, 'session', 'native-home');
    const mountedHome = join(directory, 'mounted-by-member');
    const sessionDir = join(nativeHome, 'sessions', 'workspace', 'owned');
    const journal = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const index = join(nativeHome, 'session_index.jsonl');
    const mount = (path: string) => join(mountedHome, relative(memberHome, path));
    await mkdir(dirname(mount(journal)), { recursive: true });
    const header = JSON.stringify({ type: 'metadata', protocol_version: '1.5' }) + '\n';
    const childId = 'agent-child';
    const childScenario = kind.endsWith('-child');
    const childJournal = join(sessionDir, 'agents', childId, 'wire.jsonl');
    const records = (rows: readonly unknown[]) => rows.map(row => JSON.stringify(row) + '\n').join('');
    if (kind !== 'missing') await writeFile(mount(index), JSON.stringify({ sessionId: 'owned', sessionDir, workDir: directory }) + '\n');
    if (kind === 'foreign') {
      const foreign = join(mountedHome, 'other-session.jsonl');
      await writeFile(foreign, header);
      await symlink(foreign, mount(journal));
    } else await writeFile(mount(journal), header);
    if (childScenario) {
      await mkdir(dirname(mount(childJournal)), { recursive: true });
      const childWire = header + records([
        { agentId: childId, type: 'turn.prompt', turnId: 0, origin: { kind: 'system_trigger' } },
        { agentId: childId, type: 'context.append_loop_event', event: { type: 'content.part', turnId: '0',
          part: { type: 'text', text: 'CHILD_JOURNAL' } } },
        { agentId: childId, type: 'turn.ended', turnId: 0, reason: 'completed' },
      ]);
      if (kind === 'foreign-child') {
        const foreign = join(mountedHome, 'other-session.jsonl');
        await writeFile(foreign, childWire);
        await symlink(foreign, mount(childJournal));
      } else await writeFile(mount(childJournal), childWire);
    }
    const imported: unknown[] = [];
    const openedPaths: string[] = [];
    const memberTranscriptFilesystem: MemberTranscriptFilesystemWithNativeHome = {
      home: memberHome, nativeHome,
      // The runner sees an unmounted path. Only the admitted OS channel can
      // observe the backing files; transcript authorization remains real.
      async open(configuration, signal) {
        const target = configuration.memberTranscript!;
        openedPaths.push(target.path);
        const effect = createMemberTranscriptFilesystemEffect({ home: mount(target.home), path: mount(target.path) }, signal);
        return { async request(request) {
          const result = await effect.execute(request) as Readonly<{ path: string }>;
          return { ...result, path: target.path };
        }, async dispose() {} };
      },
    };
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'fixture', agentId: 'kimi', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: { kind: 'binary',
        executablePath: process.execPath, args: [writeProviderTurnAgent(directory, {
          firstPromptUpdates: childScenario ? [
            { sessionUpdate: 'tool_call', toolCallId: '0:agent-launch', title: 'Agent', kind: 'other', status: 'pending' },
            { sessionUpdate: 'tool_call_update', toolCallId: '0:agent-launch', status: 'completed',
              rawOutput: `agent_id: ${childId}\nactual_subagent_type: explore\nstatus: completed\nstop_reason: completed\n\n[summary]\nCHILD_PREVIEW\n\nresume_hint: Continue with Agent(...)` },
          ] : [],
        })] } }) },
      interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
      resolveMemberTranscriptFilesystem: async () => memberTranscriptFilesystem,
      sidechainSession: { async enqueueAgentMessageCommitted(_provider, body) {
        imported.push(body);
        return { persisted: true, delivered: false };
      } },
    };
    const opening = createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd: directory }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' }, env: { KIMI_CODE_HOME: nativeHome } },
      providerTurnSource: createKimiWireSource(),
      definition: { mcp: { policy: 'pass_through' }, toolNameResolver: resolveKimiAgentToolName,
        sessionUpdates: { project: () => null, projectToolChildObservations: projectKimiChildTasks } },
    }, dependencies);
    if (kind === 'foreign') {
      await expect(opening).rejects.toMatchObject({ code: 'access_denied' });
      return;
    }
    if (kind === 'missing') {
      await expect(opening).rejects.toMatchObject({ failureCause: {
        code: 'provider_session_state_unavailable_for_resume', phase: 'thread_open', providerErrorCode: 'kimi_session_state_not_found',
      } });
      return;
    }
    const runtime = await opening;
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => { events.push(event); });
    try {
      if (childScenario) {
        await appendFile(mount(journal), records([
          { type: 'turn.prompt', agentId: 'main', turnId: 0, origin: { kind: 'user' } },
          { type: 'subagent.spawned', parentAgentId: 'main', runInBackground: false, subagentId: childId,
            parentToolCallId: kind === 'unmatched-child' ? 'different-launch' : 'agent-launch' },
        ]));
      }
      await runtime.send({ inputIds: ['input'], input: { text: 'first' }, delivery: { kind: 'newTurn', turnId: 'parent' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'parent')).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', turnId: 'parent', text: 'FOREGROUND' }));
      if (childScenario) {
        const child = events.find(event => event.kind === 'tool-call' && event.toolName === 'SubAgent');
        if (child?.kind !== 'tool-call') throw new Error('Missing exact child row');
        const childMessage = kind === 'owned-child' ? 'CHILD_JOURNAL' : 'CHILD_PREVIEW';
        const previews = events.flatMap(event => event.kind === 'transcript-message-committed' && event.sidechainId === child.toolCallId
          ? [{ type: 'message', message: event.text, sidechainId: event.sidechainId }] : []);
        expect([...imported, ...previews]).toEqual([{ type: 'message', message: childMessage, sidechainId: child.toolCallId }]);
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'CHILD_JOURNAL' }));
        if (kind === 'unmatched-child') expect(openedPaths).not.toContain(childJournal);
      }
    } finally { subscription.dispose(); await runtime.dispose(); }
  });
});

it.each((['kimi', 'antigravity'] as const).flatMap(agent => [
  { agent, starter: 'owner', between: 'guest', rights: 'owner' },
  { agent, starter: 'guest', between: 'owner', rights: 'guest' },
  { agent, starter: 'owner', between: 'owner', rights: 'owner' },
] as const))('gives a turn $agent starts itself after work of the $starter and a message of the $between the $rights\'s rights', async ({ agent, starter, between, rights }) => {
  await withTempDir('own-turn-person-', async directory => {
    const cwd = await realpath(directory);
    const home = join(cwd, 'kimi-home');
    const sessionDir = join(home, 'sessions', 'workspace', 'owned');
    const wire = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const journal = async (...rows: readonly Readonly<Record<string, unknown>>[]) =>
      await appendFile(wire, rows.map(row => JSON.stringify({ agentId: 'main', ...row }) + '\n').join(''));
    await mkdir(dirname(wire), { recursive: true });
    await writeFile(wire, JSON.stringify({ type: 'metadata', protocol_version: '1.5' }) + '\n');
    await writeFile(join(home, 'session_index.jsonl'), JSON.stringify({ sessionId: 'owned', sessionDir, workDir: cwd }) + '\n');
    const signal = new AbortController().signal;
    const script = writeProviderTurnAgent(directory, { settleToolDuringPrompt: agent === 'kimi' });
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' }, env: { KIMI_CODE_HOME: home } },
      definition: { mcp: { policy: 'pass_through' } },
      providerTurnSource: agent === 'kimi' ? createKimiWireSource() : createAntigravityBackgroundContinuation(),
    }, {
      pluginId: `happier.agent.${agent}`, agentId: agent, signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    const native = createNativeAgentSessionOperations(runtime, 'public', undefined, undefined, undefined, undefined, undefined, {
      context: { signal } as AgentSessionRuntimeContext, cwd, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    const unsubscribe = native.subscribeRuntimeEvents(event => { events.push(event as AgentSessionRuntimeEvent); });
    const turnRequester = createTurnRequester({ sessionId: 'public', ownAccountId: 'owner', createdHere: true, readLastTypedSender: async () => null, didOthersWrite: async () => false });
    native.setSelfStartedTurnLimit!(turnRequester.limit);
    const ask = async (turnId: string, accountId: 'owner' | 'guest', seq: number) => {
      const actionRequestAttributionV1 = { requestRef: turnId, requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId: 'public' }, origin: null };
      turnRequester.observe({ role: 'user', localId: turnId, content: { type: 'text', text: turnId }, meta: {}, actionRequestAttributionV1,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: accountId === 'owner' ? 'owner' : 'sharedEditor' } });
      await native.sendTurnPrompt(turnId, { localId: turnId, turnId, userMessageSeq: seq, userMessageSeqs: [seq], actionRequestAttributionV1,
        agentStartCaller: { kind: 'session', sessionId: 'public', starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId)).toBe(true);
    };
    const prompted = (turnId: number, origin: Readonly<Record<string, unknown>>) => ({ type: 'turn.prompt', turnId, origin });
    try {
      await ask('starts-work', starter, 1);
      if (agent === 'kimi') await journal(prompted(0, { kind: 'user' }),
        { type: 'context.append_loop_event', event: { type: 'tool.call', turnId: 0, uuid: 'call', toolCallId: 'background', name: 'Bash', args: {} } },
        { type: 'task.started', info: { taskId: 'task', parentToolCallId: 'background', detached: true } },
        { type: 'turn.ended', turnId: 0, reason: 'completed' }, prompted(1, { kind: 'user' }), { type: 'turn.ended', turnId: 1, reason: 'completed' });
      await ask('message-between', between, 2);
      expect(native.readActiveTurnAdmissionWitness?.()).toBeNull();

      if (agent === 'kimi') await journal(prompted(2, { kind: 'task', taskId: 'task' }));
      else await runtime.requestExtension('test/update', { update: { sessionUpdate: 'tool_call_update', toolCallId: '0:background', status: 'completed', rawOutput: 'finished' } });
      await expect.poll(() => events.find(event => event.kind === 'turn-start' && event.startedBy === 'provider'), { timeout: 5_000 })
        .toMatchObject({ causedByTurnId: 'starts-work' });
      expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({ actionRequestAttributionV1: { requester: { accountId: rights } } });
    } finally { unsubscribe(); await native.resetOrDisposeRuntime('session_closed'); }
  });
});

describe('public ACP provider continuation', () => {
  it('retains the originating authority after a later turn and publishes lifecycle/output/terminal in order', async () => {
    await withTempDir('public-provider-turn-', async directory => {
      let host: AgentAcpProviderTurnSourceHost | undefined;
      const events: AgentSessionRuntimeEvent[] = [];
      const requestInteraction = vi.fn<TestInteractionRequester>(async request => {
        if (request.kind === 'questions') throw new Error('Unexpected questions');
        return { requestId: 'fixture-interaction', kind: request.kind, status: 'approved',
          ...(request.kind === 'approval' && request.nativeChoices
            ? { nativeChoice: { requirementId: request.nativeChoices.requirementId, choiceId: 'allow' } } : {}) };
      });
      const script = writeProviderTurnAgent(directory);
      const dependencies: PublicAcpComposerDependencies = {
        pluginId: 'fixture', agentId: 'fixture', signal: new AbortController().signal, isCurrent: () => true,
        systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
          kind: 'binary', executablePath: process.execPath, args: [script],
        } }) },
        interactions: new TestInteractions(requestInteraction),
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
      };
      const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd: directory }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
        definition: { mcp: { policy: 'pass_through' } },
        providerTurnSource: async value => { host = value; return { catchUp: async () => {}, dispose() {} }; },
      }, dependencies);
      const subscription = runtime.watch(event => events.push(event));
      const terminal = (turnId: string) => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId);
      try {
        expect(runtime.runtimeCapabilities?.providerContinuations).toEqual({ supported: true });
        expect(host).toBeDefined();
        await runtime.send({ inputIds: ['input-1'], input: { text: 'first' }, delivery: { kind: 'newTurn', turnId: 'parent' },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        await expect.poll(() => terminal('parent')).toBe(true);
        await runtime.send({ inputIds: ['input-2'], input: { text: 'second' }, delivery: { kind: 'newTurn', turnId: 'later' },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } });
        await expect.poll(() => terminal('later')).toBe(true);
        expect(host!.registerContinuation({ id: 'task', parentToolCallId: '0:background' })).toBe(true);
        const sink = host!.beginContinuation({ id: 'task', turnId: '2' });
        expect(sink).not.toBeNull();
        await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'BACKGROUND' } });
        await sink!.update({ sessionUpdate: 'plan', entries: [
          { content: 'Check background result', status: 'in_progress', priority: 'high' },
        ] });
        const permission = await runtime.requestExtension('test/permission', { toolCallId: '2:execute' });
        expect(permission).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
        expect(requestInteraction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          permissionContext: expect.objectContaining({ causalPermissionAuthority: {
            kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
          } }),
        }));
        await sink!.finish({ kind: 'completed' });
        const started = events.find(event => event.kind === 'turn-start' && event.startedBy === 'provider');
        expect(started).toMatchObject({ causedByTurnId: 'parent', continuationId: 'task', agentTurnId: '2' });
        if (!started || started.kind !== 'turn-start') throw new Error('Missing continuation start');
        await expect.poll(() => terminal(started.turnId)).toBe(true);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', turnId: started.turnId, text: 'BACKGROUND' }));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'provider-continuation-registered', parentTurnId: 'parent', parentToolCallId: '0:background' }));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', turnId: started.turnId,
          toolName: 'TodoWrite', input: { todos: [{ content: 'Check background result', status: 'in_progress', priority: 'high' }] },
        }));
        host!.releaseToolCalls(['0:background']);
        expect(host!.registerContinuation({ id: 'other', parentToolCallId: '0:background' })).toBe(false);
        expect(host!.beginContinuation({ id: 'task', turnId: '3' })).toBeNull();
      } finally { subscription.dispose(); await runtime.dispose(); }
    });
  });
});

async function withPublicContinuation(run: (fixture: {
  runtime: PublicAcpSessionRuntime;
  host: AgentAcpProviderTurnSourceHost;
  events: AgentSessionRuntimeEvent[];
  requestInteraction: ReturnType<typeof vi.fn>;
  setCatchUp(handler: () => Promise<void>): void;
  listen(handler: (event: AgentSessionRuntimeEvent) => Promise<void>): void;
}) => Promise<void>, adapter: PublicAcpAwaitableAdapter = {}, fixtureOptions?: Parameters<typeof writeProviderTurnAgent>[1],
sourceOptions?: Readonly<{
  claimLiveUpdate?(update: Readonly<Record<string, unknown>>): boolean;
  hasUnattributedWork?(): boolean;
  onForegroundTurnFinished?(): readonly string[];
  source?: AgentAcpProviderTurnSourceFactory;
}>) {
  await withTempDir('public-continuation-lifetime-', async directory => {
    let host: AgentAcpProviderTurnSourceHost | undefined;
    let catchUp = async () => {};
    const events: AgentSessionRuntimeEvent[] = [];
    let listener: ((event: AgentSessionRuntimeEvent) => Promise<void>) | undefined;
    const requestInteraction = vi.fn<TestInteractionRequester>(async request => {
        if (request.kind === 'questions') throw new Error('Unexpected questions');
        return { requestId: 'fixture-interaction', kind: request.kind, status: 'approved',
          ...(request.kind === 'approval' && request.nativeChoices
            ? { nativeChoice: { requirementId: request.nativeChoices.requirementId, choiceId: 'allow' } } : {}) };
      });
    const runtime = await createPublicAcpSessionFromAwaitableAdapter({ kind: 'create', sessionId: 'public', cwd: directory }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
      providerTurnSource: async value => {
        host = value;
        if (sourceOptions?.source) return await sourceOptions.source(value);
        return { ...sourceOptions, catchUp: () => catchUp(), dispose() {} };
      },
    }, {
      pluginId: 'fixture', agentId: 'fixture', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
        kind: 'binary', executablePath: process.execPath, args: [writeProviderTurnAgent(directory, fixtureOptions)],
      } }) }, interactions: new TestInteractions(requestInteraction),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    }, adapter);
    const subscription = runtime.watch(async event => { await listener?.(event); events.push(event); });
    try {
      await runtime.send({ inputIds: ['input-parent'], input: { text: 'first' }, delivery: { kind: 'newTurn', turnId: 'parent' },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'parent')).toBe(true);
      if (!sourceOptions?.source) expect(host!.registerContinuation({ id: 'task', parentToolCallId: '0:background' })).toBe(true);
      await run({ runtime, host: host!, events, requestInteraction, setCatchUp: handler => { catchUp = handler; }, listen: handler => { listener = handler; } });
    } finally { subscription.dispose(); await runtime.dispose(); }
  });
}

it('settles a background tool on its originating turn during a provider continuation', async () => {
  await withPublicContinuation(async ({ host, events }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    if (!sink) throw new Error('Missing provider continuation');
    await sink.update({
      sessionUpdate: 'tool_call_update', toolCallId: '0:background', status: 'failed',
      rawOutput: 'background result',
    });
    await sink.finish({ kind: 'completed' });

    expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === '0:background'))
      .toEqual([expect.objectContaining({ turnId: 'parent', isError: true, output: expect.objectContaining({ output: 'background result' }) })]);
    expect(events.filter(event => event.kind === 'tool-call' && event.toolCallId === '0:background'))
      .toEqual(expect.arrayContaining([expect.objectContaining({ turnId: 'parent' })]));
    expect(events.some(event => event.kind === 'tool-call' && event.toolCallId === '0:background' && event.turnId !== 'parent'))
      .toBe(false);
  }, {}, { settleToolDuringPrompt: false }, { onForegroundTurnFinished: () => ['0:background'] });
});

it('routes autonomous live updates through the admitted provider turn under the one authority all background work shares', async () => {
  let deliver: ((update: Readonly<Record<string, unknown>>) => Promise<void>) | undefined;
  await withPublicContinuation(async ({ runtime, host, events, requestInteraction }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    if (!sink) throw new Error('Missing provider continuation');
    deliver = sink.update;
    await runtime.requestExtension('test/late', {});
    await expect.poll(() => events.some(event => event.kind === 'message-delta' && event.text === 'LATE_FOREGROUND')).toBe(true);
    await expect(runtime.requestExtension('test/permission', { toolCallId: '1:late', reusable: true }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction).toHaveBeenCalledWith(expect.objectContaining({ allowSessionPersistence: true }),
      expect.objectContaining({ permissionContext: expect.objectContaining({
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      }) }));
    expect(requestInteraction.mock.calls[0]?.[1]?.permissionContext).not.toHaveProperty('requireExplicitApproval');
    await sink.finish({ kind: 'completed' });
  }, {}, undefined, {
    hasUnattributedWork: () => true,
    claimLiveUpdate(update) {
      if (!deliver || update.sessionUpdate !== 'agent_message_chunk') return false;
      void deliver(update);
      return true;
    },
  });
});

it('lets the user\'s own turn follow the session mode while provider continuations keep their admitted policy', async () => {
  await withPublicContinuation(async ({ runtime, host, events, requestInteraction }) => {
    await runtime.send({ inputIds: ['input-held'], input: { text: 'HOLD_TURN' }, delivery: { kind: 'newTurn', turnId: 'held' }, verifiedPresentOwner: true,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
    await expect(runtime.requestExtension('test/permission', { toolCallId: '1:foreground' }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction.mock.calls[0]?.[1]?.permissionContext).toMatchObject({ followsSessionPolicy: true });
    await runtime.requestExtension('test/end-turn', {});
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'held')).toBe(true);

    const sink = host.beginContinuation({ id: 'task', turnId: '2' });
    if (!sink) throw new Error('Missing provider continuation');
    await expect(runtime.requestExtension('test/permission', { toolCallId: '2:background' }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction.mock.calls[1]?.[1]?.permissionContext).toMatchObject({
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    });
    expect(requestInteraction.mock.calls[1]?.[1]?.permissionContext).not.toHaveProperty('followsSessionPolicy');
    await sink.finish({ kind: 'completed' });
  });
});

it('keeps the admitted policy for a turn the Session owner did not send', async () => {
  await withPublicContinuation(async ({ runtime, requestInteraction }) => {
    // Another Session's Agent, a Team member and a Workflow all arrive without the owner proof.
    await runtime.send({ inputIds: ['input-held'], input: { text: 'HOLD_TURN' }, delivery: { kind: 'newTurn', turnId: 'held' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
    await expect(runtime.requestExtension('test/permission', { toolCallId: '1:foreground' }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction.mock.calls[0]?.[1]?.permissionContext).not.toHaveProperty('followsSessionPolicy');
    await runtime.requestExtension('test/end-turn', {});
  });
});

it('withdraws a permission request the provider stops waiting for, without cancelling its turn', async () => {
  await withPublicContinuation(async ({ runtime, host, events, requestInteraction }) => {
    requestInteraction.mockImplementation((request, options) => new Promise(resolve => {
      options?.signal?.addEventListener('abort', () => resolve({
        requestId: 'fixture-interaction', kind: request.kind, status: 'requesterAborted',
      } as Awaited<ReturnType<TestInteractionRequester>>), { once: true });
    }));
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    if (!sink) throw new Error('Missing provider continuation');
    const permission = runtime.requestExtension('test/permission', { toolCallId: '1:subagent-read' });
    await expect.poll(() => requestInteraction.mock.calls.length).toBe(1);

    // Log 2026-11-28-13-33-10: agy fails a subagent's tool about 60 s after its permission request goes unanswered.
    await sink.update({ sessionUpdate: 'tool_call_update', toolCallId: '1:subagent-read', status: 'in_progress' });
    await sink.update({ sessionUpdate: 'tool_call_update', toolCallId: '1:subagent-read', status: 'failed', rawOutput: 'timed out' });

    await expect(permission).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(events.some(event => event.kind === 'turn-complete' && event.turnId !== 'parent')).toBe(false);
    await sink.finish({ kind: 'completed' });
  });
});

it('keeps an Antigravity permission request open after its foreground turn ends', async () => {
  let approve: (() => void) | undefined;
  let withdrawn = false;
  await withPublicContinuation(async ({ runtime, events, requestInteraction }) => {
    requestInteraction.mockImplementation((request, options) => new Promise(resolve => {
      options?.signal?.addEventListener('abort', () => {
        withdrawn = true;
        resolve({ requestId: 'fixture-interaction', kind: request.kind, status: 'requesterAborted' } as Awaited<ReturnType<TestInteractionRequester>>);
      }, { once: true });
      approve = () => resolve({ requestId: 'fixture-interaction', kind: request.kind, status: 'approved',
        ...(request.kind === 'approval' && request.nativeChoices
          ? { nativeChoice: { requirementId: request.nativeChoices.requirementId, choiceId: 'allow' } } : {}),
      } as Awaited<ReturnType<TestInteractionRequester>>);
    }));
    await runtime.send({ inputIds: ['input-held'], input: { text: 'HOLD_TURN' }, delivery: { kind: 'newTurn', turnId: 'held' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
    await expect.poll(() => events.some(event => event.kind === 'tool-call' && event.toolCallId === '1:subagent-read')).toBe(true);
    const permission = runtime.requestExtension('test/permission', { toolCallId: '1:subagent-read' });
    await expect.poll(() => requestInteraction.mock.calls.length).toBe(1);

    await runtime.requestExtension('test/end-turn', {});
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'held')).toBe(true);
    expect(withdrawn).toBe(false);

    await runtime.send({ inputIds: ['input-later'], input: { text: 'next' }, delivery: { kind: 'newTurn', turnId: 'later' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'later')).toBe(true);
    expect(withdrawn).toBe(false);

    approve!();
    await expect(permission).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  }, {}, { pendingPermissionOnHeldPrompt: true }, { source: createAntigravityBackgroundContinuation() });
});

it('keeps the shared background authority for native work the provider resumes with no attributable task', async () => {
  await withPublicContinuation(async ({ runtime, host, requestInteraction }) => {
    const sink = host.beginContinuation({ turnId: 'unattributed-1' });
    if (!sink) throw new Error('Missing provider continuation');
    await expect(runtime.requestExtension('test/permission', { toolCallId: 'unattributed:execute', reusable: true }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction).toHaveBeenCalledWith(expect.objectContaining({ allowSessionPersistence: true }),
      expect.objectContaining({ permissionContext: expect.objectContaining({
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      }) }));
    await sink.finish({ kind: 'completed' });
  }, {}, undefined, { hasUnattributedWork: () => true });
});

it('asks explicitly for unattributed native work once background tasks were admitted under different authorities', async () => {
  await withPublicContinuation(async ({ runtime, host, events, requestInteraction }) => {
    await runtime.send({ inputIds: ['input-later'], input: { text: 'second' }, delivery: { kind: 'newTurn', turnId: 'later' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'later')).toBe(true);
    expect(host.registerContinuation({ id: 'later-task', parentToolCallId: '1:background' })).toBe(true);
    const sink = host.beginContinuation({ turnId: 'unattributed-2' });
    if (!sink) throw new Error('Missing provider continuation');
    await expect(runtime.requestExtension('test/permission', { toolCallId: 'unattributed:execute', reusable: true }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction).toHaveBeenCalledWith(expect.objectContaining({ allowSessionPersistence: false }),
      expect.objectContaining({ permissionContext: expect.objectContaining({
        causalPermissionAuthority: null, requireExplicitApproval: true,
      }) }));
    await sink.finish({ kind: 'completed' });
  }, {}, undefined, { hasUnattributedWork: () => true });
});

it('projects an Antigravity background failure and resumed output through the same ACP lifecycle', async () => {
  await withTempDir('public-antigravity-continuation-', async directory => {
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd: directory }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
      providerTurnSource: createAntigravityBackgroundContinuation({ settleMs: 20, stallMs: 1000 }),
    }, {
      pluginId: 'fixture', agentId: 'antigravity', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
        kind: 'binary', executablePath: process.execPath, args: [writeProviderTurnAgent(directory, {
          settleToolDuringPrompt: false, nativeBackground: true,
        })],
      } }) }, interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => events.push(event));
    try {
      await runtime.send({ inputIds: ['input-parent'], input: { text: 'first' }, delivery: { kind: 'newTurn', turnId: 'parent' },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId !== 'parent'), { timeout: 500 }).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-result', turnId: 'parent',
        toolCallId: '0:background', isError: true }));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-start', startedBy: 'provider', causedByTurnId: 'parent', continuationId: '0:background',
      }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'AFTER_BACKGROUND' }));
      expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === '0:background')).toHaveLength(1);
      const nested = events.find(event => event.kind === 'tool-call' && event.toolCallId === 'nested');
      if (!nested || nested.kind !== 'tool-call') throw new Error('Missing nested Antigravity command');
      expect(events.some(event => event.kind === 'tool-result' && event.toolCallId === 'nested')).toBe(false);
      await runtime.requestExtension('test/finish-nested', {});
      await expect.poll(() => events.filter(event => event.kind === 'tool-result' && event.toolCallId === 'nested'))
        .toEqual([expect.objectContaining({ turnId: nested.turnId, output: expect.objectContaining({ output: 'nested finished' }) })]);
    } finally { subscription.dispose(); await runtime.dispose(); }
  });
});

it('settles a tool that completes without any output', async () => {
  await withPublicContinuation(async ({ host, events }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    // Cursor completes an answered question, a mode switch and a plan with a bare status.
    await sink!.update({ sessionUpdate: 'tool_call', toolCallId: '1:silent', title: 'Pantry', kind: 'think', status: 'pending', rawInput: {} });
    await sink!.update({ sessionUpdate: 'tool_call_update', toolCallId: '1:silent', status: 'completed' });
    await sink!.finish({ kind: 'completed' });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete')).toBe(true);
    expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === '1:silent'))
      .toEqual([expect.objectContaining({ isError: false })]);
  });
});

it('keeps the output a tool sends after it was reported as done', async () => {
  await withPublicContinuation(async ({ host, events }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    await sink!.update({ sessionUpdate: 'tool_call', toolCallId: '1:late', title: 'Read', kind: 'read', status: 'pending', rawInput: {} });
    await sink!.update({ sessionUpdate: 'tool_call_update', toolCallId: '1:late', status: 'completed' });
    await sink!.update({ sessionUpdate: 'tool_call_update', toolCallId: '1:late', status: 'completed', rawOutput: 'two eggs' });
    await sink!.finish({ kind: 'completed' });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete')).toBe(true);
    expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === '1:late').at(-1))
      .toMatchObject({ isError: false, output: { output: 'two eggs' } });
  });
});


it('projects ACP output aliases with the selected content fallback and preserves literal output', async () => {
  await withPublicContinuation(async ({ host, events }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    if (!sink) throw new Error('Missing provider continuation');
    const content = [{ type: 'content', content: { type: 'text', text: 'tool response' } }];
    const cases = [
      { fields: { content }, expected: content },
      { fields: { output: '', content }, expected: content },
      { fields: { rawOutput: '', content }, expected: content },
      { fields: { rawOutput: '  ', content }, expected: content },
      { fields: { rawOutput: 'actual result', content }, expected: 'actual result' },
      { fields: { rawOutput: '' }, expected: '' },
    ];
    for (const [index, { fields }] of cases.entries()) {
      const toolCallId = `1:result-${index}`;
      await sink.update({ sessionUpdate: 'tool_call', toolCallId, title: 'Read', kind: 'read', status: 'pending', rawInput: {} });
      await sink.update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', ...fields });
    }
    await sink.finish({ kind: 'completed' });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete')).toBe(true);
    expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId.startsWith('1:result-'))).toEqual(cases.map(({ expected }, index) =>
      expect.objectContaining({ toolCallId: `1:result-${index}`, output: expect.objectContaining({ output: expected }) })));
  });
});

it('uses the awaitable plugin invocation for a native permission request', async () => {
  await withPublicContinuation(async ({ runtime, host, events, requestInteraction }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    await expect(runtime.requestExtension('test/permission', { toolCallId: '1:projected' }))
      .resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(requestInteraction).toHaveBeenCalledWith(expect.objectContaining({
      subject: { kind: 'tool', name: 'Read', input: { file_path: 'projected.txt' } },
    }), expect.anything());
    expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', toolName: 'Read',
      input: expect.objectContaining({ file_path: 'projected.txt' }) }));
    await sink!.finish({ kind: 'completed' });
  }, { resolveToolName: async request => request.toolCallId === '1:projected'
    ? { toolName: 'Read', input: { file_path: 'projected.txt' } }
    : request.toolName });
});

it('does not overwrite a provider turn admitted while a foreground prompt is being projected', async () => {
  await withPublicContinuation(async ({ runtime, host, events }) => {
    const pending = runtime.send({ inputIds: ['racing-input'], input: { text: 'Racing foreground' },
      delivery: { kind: 'newTurn', turnId: 'racing-turn' } });
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    expect(await pending).toMatchObject({ status: 'rejected', retryable: true,
      diagnostic: { code: 'acp_turn_already_active' } });
    await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'KEPT' } });
    await sink!.finish({ kind: 'completed' });
    await expect.poll(() => events.some(event => event.kind === 'message-delta' && event.text === 'KEPT')).toBe(true);
    const start = events.find(event => event.kind === 'turn-start' && event.startedBy === 'provider');
    if (!start || start.kind !== 'turn-start') throw new Error('Missing provider turn');
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === start.turnId)).toBe(true);
    expect(events.some(event => 'turnId' in event && event.turnId === 'racing-turn')).toBe(false);
  });
});

it.each(['permission', 'elicitation'] as const)('waits for the host to admit the provider start before %s', async interaction => {
  await withPublicContinuation(async ({ runtime, host, requestInteraction, listen }) => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    listen(async event => {
      if (event.kind === 'turn-start' && event.startedBy === 'provider') { entered(); await gate; }
    });
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    const permission = runtime.requestExtension!(`test/${interaction}`, { toolCallId: '1:execute' });
    try {
      await started;
      await runtime.requestExtension!('test/status', {});
      expect(requestInteraction).not.toHaveBeenCalled();
    } finally { release(); }
    expect(await permission).toMatchObject(interaction === 'permission'
      ? { outcome: { outcome: 'selected', optionId: 'allow' } } : { action: 'accept' });
    await sink!.finish({ kind: 'completed' });
  });
});

it.each(['completed', 'cancelled', 'failed', 'hostCancel'] as const)(
  'preserves a fast provider terminal while start publication is held (%s)', async outcome => {
    await withPublicContinuation(async ({ runtime, host, events, listen }) => {
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const reached = new Promise<void>(resolve => { entered = resolve; });
      let turnId: string | undefined;
      listen(async event => {
        if (event.kind === 'turn-start' && event.startedBy === 'provider') {
          turnId = event.turnId; entered(); await gate;
        }
      });
      const sink = host.beginContinuation({ id: 'task', turnId: '1' });
      expect(sink).not.toBeNull();
      await reached;
      let cancelling: Promise<unknown> | undefined;
      try {
        if (outcome === 'hostCancel') cancelling = runtime.cancel!({ turnId: turnId!, reason: 'user' });
        else await sink!.finish(outcome === 'failed' ? { kind: 'failed', message: 'fixture failure' } : { kind: outcome });
      } finally { release(); }
      await cancelling;
      const kind = outcome === 'completed' ? 'turn-complete' : outcome === 'failed' ? 'turn-failed' : 'turn-cancelled';
      await expect.poll(() => events.some(event => event.kind === kind && event.turnId === turnId)).toBe(true);
      expect(events.filter(event => ['turn-complete', 'turn-failed', 'turn-cancelled'].includes(event.kind)
        && 'turnId' in event && event.turnId === turnId)).toHaveLength(1);
    });
  });

it('rejects unknown parents, reused continuations, foreign requests and sources retired by disposal', async () => {
  await withPublicContinuation(async ({ runtime, host, requestInteraction }) => {
    expect(host.registerContinuation({ id: 'unknown', parentToolCallId: 'missing' })).toBe(false);
    expect(host.registerContinuation({ id: 'task', parentToolCallId: '0:background' })).toBe(false);
    expect(host.beginContinuation({ id: 'unregistered', turnId: '1' })).toBeNull();
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    expect(await runtime.requestExtension!('test/permission', { sessionId: 'foreign', toolCallId: '1:execute' }))
      .toEqual({ outcome: { outcome: 'cancelled' } });
    expect(requestInteraction).not.toHaveBeenCalled();
    await sink!.finish({ kind: 'completed' });
    expect(host.beginContinuation({ id: 'task', turnId: '2' })).toBeNull();
    await runtime.dispose();
    expect(host.signal.aborted).toBe(true);
    expect(host.registerContinuation({ id: 'retired', parentToolCallId: '0:background' })).toBe(false);
    await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'stale' } });
  });
});

it('observes a retired source catch-up rejection after a failed terminal', async () => {
  await withPublicContinuation(async ({ runtime, host, events, setCatchUp }) => {
    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    setCatchUp(async () => { entered(); await gate; });
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    try {
      await sink!.finish({ kind: 'failed', message: 'fixture failure' });
      await reached;
      await expect.poll(() => events.filter(event => event.kind === 'turn-failed')).toHaveLength(1);
      await runtime.dispose();
    } finally { release(); }
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events.filter(event => event.kind === 'turn-failed')).toHaveLength(1);
  });
});

it.each(['process exit', 'source failure'] as const)('publishes runtime termination after the failed turn for %s', async failure => {
  await withPublicContinuation(async ({ runtime, host, events, setCatchUp }) => {
    const status = await runtime.requestExtension!('test/status', {});
    if (!status || typeof status !== 'object' || !('pid' in status) || typeof status.pid !== 'number') {
      throw new Error('Missing fixture process identity');
    }
    setCatchUp(async () => { throw new Error('journal unavailable'); });
    expect(host.beginContinuation({ id: 'task', turnId: '1' })).not.toBeNull();
    await expect.poll(() => events.some(event => event.kind === 'turn-start' && event.startedBy === 'provider')).toBe(true);
    if (failure === 'process exit') process.kill(status.pid, 'SIGTERM');
    else host.fail(new Error('Journal unavailable'));
    await expect.poll(() => events.filter(event => event.kind === 'turn-failed')).toHaveLength(1);
    await expect.poll(() => events.filter(event => event.kind === 'runtime-ended')).toHaveLength(1);
    expect(events.findIndex(event => event.kind === 'turn-failed'))
      .toBeLessThan(events.findIndex(event => event.kind === 'runtime-ended'));
  });
});


it.each(['hold', 'reject'] as const)('keeps the public runtime usable after a native close does not complete (%s)', async close => {
  await withPublicContinuation(async ({ runtime, host, events }) => {
    expect(host.beginContinuation({ id: 'task', turnId: '1' })).not.toBeNull();
    await expect.poll(() => events.some(event => event.kind === 'turn-start' && event.startedBy === 'provider')).toBe(true);
    const turn = events.find((event): event is Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }> =>
      event.kind === 'turn-start' && event.startedBy === 'provider');
    if (!turn) throw new Error('Missing continuation');
    await runtime.requestExtension!(`test/${close}-close`, {});
    await expect(runtime.cancel!({ turnId: turn.turnId, reason: 'user' })).resolves.toMatchObject({ status: 'requested' });
    await expect.poll(() => events.some(event => event.kind === 'turn-cancelled' && event.turnId === turn.turnId)).toBe(true);
    expect(await runtime.send({ inputIds: ['next'], input: { text: 'Successor.' }, delivery: { kind: 'newTurn', turnId: 'next' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    })).toEqual({ status: 'admitted' });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'next')).toBe(true);
  });
}, 10_000);

it('delivers the next input after stopping a prompt that must reload its native session', async () => {
  await withPublicContinuation(async ({ runtime, events }) => {
    await runtime.send({ inputIds: ['held-input'], input: { text: 'HOLD_TURN' },
      delivery: { kind: 'newTurn', turnId: 'held' } });
    await expect.poll(() => events.some(event => event.kind === 'input-accepted' && event.inputIds.includes('held-input'))).toBe(true);
    await runtime.requestExtension('test/hold-load', {});
    if (!runtime.cancel) throw new Error('Expected the ACP runtime to support cancellation');
    const stopping = runtime.cancel({ turnId: 'held', reason: 'user' });
    let successor: ReturnType<typeof runtime.send> | undefined;
    try {
      await expect.poll(() => events.some(event => event.kind === 'turn-cancelled' && event.turnId === 'held')).toBe(true);
      await expect.poll(() => runtime.requestExtension('test/status', {})).toMatchObject({ loads: 1 });
      successor = runtime.send({ inputIds: ['waiting-input'], input: { text: 'Successor.' },
        delivery: { kind: 'newTurn', turnId: 'successor' } });
      await runtime.requestExtension('test/status', {});
    } finally {
      await runtime.requestExtension('test/release-load', {});
      await stopping;
    }
    await expect(successor).resolves.toEqual({ status: 'admitted' });
    await expect.poll(() => events.find(event => 'inputIds' in event && event.inputIds.includes('waiting-input')))
      .toMatchObject({ kind: 'input-accepted', delivery: { kind: 'newTurn', turnId: 'successor' } });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'successor')).toBe(true);
  });
});

it('retires the public runtime when native cancellation recovery fails', async () => {
  await withPublicContinuation(async ({ runtime, host, events }) => {
    expect(host.beginContinuation({ id: 'task', turnId: '1' })).not.toBeNull();
    await expect.poll(() => events.some(event => event.kind === 'turn-start' && event.startedBy === 'provider')).toBe(true);
    const turn = events.find((event): event is Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }> =>
      event.kind === 'turn-start' && event.startedBy === 'provider');
    if (!turn) throw new Error('Missing continuation');
    await runtime.requestExtension!('test/reject-load', {});
    await expect(runtime.cancel!({ turnId: turn.turnId, reason: 'user' })).rejects.toThrow('Native reload rejected');
    await expect.poll(() => events.some(event => event.kind === 'runtime-ended')).toBe(true);
    expect(await runtime.send({ inputIds: ['after-failed-recovery'], input: { text: 'Successor.' },
      delivery: { kind: 'newTurn', turnId: 'after-failed-recovery' },
    })).toMatchObject({ status: 'unavailable' });
  });
});

it('publishes the resolved continuation tool name without resolving it again', async () => {
  await withPublicContinuation(async ({ runtime, host, events }) => {
    const sink = host.beginContinuation({ id: 'task', turnId: '1' });
    expect(sink).not.toBeNull();
    await sink!.update({ sessionUpdate: 'tool_call', toolCallId: '1:broken',
      title: 'NativeTool', kind: 'other', status: 'in_progress', rawInput: {} });
    await sink!.update({ sessionUpdate: 'plan', entries: [{ content: 'Check the result', status: 'in_progress' }] });
    await sink!.finish({ kind: 'completed' });
    await expect.poll(() => events.some(event => event.kind === 'tool-call' && event.toolCallId === '1:broken' && event.toolName === 'ResolvedTool')).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', toolName: 'TodoWrite',
      input: { todos: [{ content: 'Check the result', status: 'in_progress' }] } }));
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId !== 'parent')).toBe(true);
    expect(await runtime.send({ inputIds: ['after-projection'], input: { text: 'Successor.' },
      delivery: { kind: 'newTurn', turnId: 'after-projection' },
    })).toEqual({ status: 'admitted' });
    await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'after-projection')).toBe(true);
  }, { resolveToolName: async input => {
    if (input.toolCallId === '1:broken') {
      if (input.toolName === 'ResolvedTool') throw new Error('Resolved names must not be resolved again');
      return 'ResolvedTool';
    }
    return input.toolName === 'TodoWrite' ? 'IncorrectlyRenamedPlan' : input.toolName;
  } });
});

it.each(['Connection aborted', 'Upstream cancelled the request'])(
  'retains an ordinary provider failure containing cancellation words: %s', async message => {
    await withPublicContinuation(async ({ host, events }) => {
      const sink = host.beginContinuation({ id: 'task', turnId: '1' });
      expect(sink).not.toBeNull();
      await sink!.finish({ kind: 'failed', message });
      await expect.poll(() => events.some(event => event.kind === 'turn-failed')).toBe(true);
      expect(events.some(event => event.kind === 'turn-cancelled')).toBe(false);
    });
  });

it('preserves independent step usage identities and totals across continuations and resumed publication', async () => {
  const snapshots: Array<Array<{ observationId: string; total: number | null }>> = [];
  for (let attachment = 0; attachment < 2; attachment += 1) {
    await withPublicContinuation(async ({ host, events }) => {
      for (let turn = 0; turn < 2; turn += 1) {
        if (turn > 0) expect(host.registerContinuation({ id: 'next', parentToolCallId: '0:background' })).toBe(true);
        const sink = host.beginContinuation({ id: turn === 0 ? 'task' : 'next', turnId: String(turn + 1) });
        expect(sink).not.toBeNull();
        for (const step of [0, 1, 0]) {
          await sink!.update({ sessionUpdate: 'usage_update', key: `native-step-${turn}-${step}`, scope: 'turn_delta',
            inputTokens: 150, outputTokens: 10, cacheReadTokens: 30, cacheWriteTokens: 20, totalTokens: 160 });
        }
        await sink!.finish({ kind: 'completed' });
        await expect.poll(() => events.filter(event => event.kind === 'turn-complete')).toHaveLength(turn + 2);
      }
      const usage = events.filter((event): event is Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' }> => event.kind === 'usage-observed');
      expect(usage.map(event => event.scope)).toEqual(Array(6).fill('turn_delta'));
      expect(usage.map(event => event.tokens?.total)).toEqual(Array(6).fill(160));
      expect(usage.map(event => event.observationId)).toEqual([
        'native-step-0-0', 'native-step-0-1', 'native-step-0-0', 'native-step-1-0', 'native-step-1-1', 'native-step-1-0',
      ]);
      snapshots.push(usage.map(event => ({ observationId: event.observationId, total: event.tokens!.total })));
    });
  }
  expect(snapshots[1]).toEqual(snapshots[0]);
});
