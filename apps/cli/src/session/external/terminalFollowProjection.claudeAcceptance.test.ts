import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { mapPluginExternalTerminalSourceItem } from './pluginExternalSessionsAdapter';
import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createExternalSessionTerminalFollowProjector } from './terminalFollowProjection';
import { AgentRuntimeDaemonExternalSessionFollowEventV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonFacetProtocol';
import type { HostExternalTranscriptFollowEvent } from './privateContract';
import {
    SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
    SessionTranscriptObservationBatchInputV1Schema,
    SessionTranscriptObservationInputSchema,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { createRuntimeSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import type { RuntimeTranscriptProjectionSession } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';

async function createTranscriptHomeBoundary(sessionId: string) {
    type Observation = ReturnType<typeof SessionTranscriptObservationInputSchema.parse>;
    const committed = new Map<string, Observation>();
    const attempted: string[] = [];
    const firstCommit = Promise.withResolvers<void>();
    let repliesAvailable = false;
    function commit(row: Observation) {
        const original = committed.get(row.localId);
        attempted.push(row.localId);
        if (original) {
            expect(row).toEqual(original);
        } else {
            committed.set(row.localId, row);
            if (committed.size === 1) firstCommit.resolve();
        }
        return { ok: true, status: 'observed', localId: row.localId, id: row.localId,
            seq: [...committed.keys()].indexOf(row.localId) + 1, didWrite: !original, ingestedAt: row.createdAt };
    }
    const socket = {
        connected: true,
        emit: () => undefined,
        async emitWithAck(event: string, raw: unknown) {
            let reply: unknown;
            if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1) {
                reply = commit(SessionTranscriptObservationInputSchema.parse(raw));
            } else if (event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1) {
                reply = { ok: true, acks: SessionTranscriptObservationBatchInputV1Schema.parse(raw).observations.map(row => commit(SessionTranscriptObservationInputSchema.parse(row))) };
            } else {
                throw new Error(`Unexpected Home event: ${event}`);
            }
            if (!repliesAvailable) throw new Error('Home committed the row but its reply was lost');
            return reply;
        },
    };
    const outbox = createRuntimeSessionClientDurableMutationOutbox({
        token: 'test-token', sessionId, flushOnReady: false, getSocket: () => socket, requestReconnect: () => undefined,
    });
    await outbox.setSessionSyncPendingInputServerContract({
        mode: 'session_sync_v2_pending_input_v1', runtimeActivity: 'v2', pendingInput: 'v1',
        publisherAuthority: 'indeterminate', sessionConnectionEpoch: 1, socket,
        transcriptTransport: { mode: 'session_transcript_observation_v1' },
    });
    const admission = { signal: new AbortController().signal, requireDelivery: true };
    const enqueue = (localId: string, messageRole: 'agent' | 'user', content: unknown, timestamp: number) =>
        outbox.enqueueTranscriptMessage({
            v: 1, sessionId, mutationId: `transcript:${sessionId}:${localId}`,
            source: 'transcript_message_append', localId, messageRole, sidechainId: null,
            content: { t: 'plain', v: content }, createdAt: timestamp, updatedAt: timestamp,
            provenance: { kind: 'non_dependent', source: 'external' },
        }, { admission });
    const session = {
        sessionId,
        enqueueAgentMessageCommitted: (_provider, body, options) => enqueue(options.localId, 'agent', body, 100),
    } satisfies RuntimeTranscriptProjectionSession;
    return {
        session, committed, attempted, firstCommit: firstCommit.promise,
        accept: (localId: string, text: string) => enqueue(localId, 'user', { role: 'user', content: text }, 101),
        async restoreReplies() { repliesAvailable = true; await outbox.flush('connect'); },
        close: () => outbox.close(),
    };
}


type TerminalOperationsFixture = Readonly<{
    operations: Readonly<{
        startProviderSession(): Promise<void>;
        sendTurnPrompt(text: string): Promise<void>;
        resetOrDisposeRuntime(): Promise<void>;
    }>;
    nativeRuntime: Readonly<{
        observeSourceTranscript(input: Readonly<{ providerSessionId: string; sourceId: string; row: unknown }>): Promise<void>;
        observeTerminalLifecycle(evidence: unknown): Promise<void>;
        send(input: Readonly<{ v: 1; text: string }>, options: Readonly<Record<string, unknown>>): Promise<unknown>;
        setOnPromptAcceptedByProvider(listener: (identity: Readonly<{ localIds?: readonly string[] }>) => void): void;
    }>;
}>;

// Cross-package test composition follows terminalFollowProjection.claude.test.ts: runtime
// imports retain plugin compilation ownership while the actual internal path remains real.
const fixturesPath = '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit.js';
const operationsPath = '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations.testkit.js';
const fixtures = await import(fixturesPath) as {
    createTerminalHostFixture(): Readonly<{ service: NonNullable<AgentSessionHostServices['terminalHost']> }>;
    createEventsFixture(): Readonly<{ service: unknown }>;
    createPluginContextFixture(terminal: unknown, events: unknown): Readonly<{
        agentRuntime: Pick<AgentSessionHostServices, 'transcripts'>;
    }>;
    expectRuntimeEnvelope(runtime: unknown): TerminalOperationsFixture;
};
const leaf = await import(operationsPath) as {
    createClaudeUnifiedTerminalTurnOperations(params: unknown): unknown;
};

describe('Claude terminal acceptance and host transcript ordering', () => {
    it.each([
        { slowHome: false, loseReply: false }, { slowHome: true, loseReply: false }, { slowHome: false, loseReply: true },
    ])('orders absorbed Pending input after earlier output (runner: $slowHome, lost reply: $loseReply)', async ({ slowHome, loseReply }) => {
        const root = await mkdtemp(join(tmpdir(), 'claude-ordered-acceptance-'));
        const providerSessionId = '33333333-3333-3333-3333-333333333333';
        const projectDir = join(root, 'projects', '-tmp-claude-project');
        const transcriptPath = join(projectDir, `${providerSessionId}.jsonl`);
        await mkdir(projectDir, { recursive: true });
        await writeFile(transcriptPath, `${JSON.stringify({ type: 'assistant', uuid: 'history',
            timestamp: new Date(500).toISOString(), message: { role: 'assistant', content: 'history' } })}\n`);
        const contributionPath = '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/contribution.js';
        const contributionModule = await import(contributionPath);
        const contribution: AgentExternalSessionsContribution = contributionModule.createClaudeExternalSessionsContribution({
            env: { CLAUDE_CONFIG_DIR: root },
        });
        const invocation = () => ({
            signal: new AbortController().signal, deadlineAtMs: Date.now() + 30_000,
            maxSerializedBytes: 524_288, exec: createUnavailablePluginServices().exec,
            managedEndpointRead: async () => { throw new Error('File-backed fixture'); },
            ripgrep: { run: async () => { throw new Error('Transcript fixture has no content search'); } },
        });
        const identity = await contribution.resolveLinkIdentity({ ...invocation(),
            source: { kind: 'claudeConfig', configDir: root }, remoteSessionId: providerSessionId });
        if (!identity.ok) throw new Error(identity.code);
        const page = await contribution.pageTranscript({ ...invocation(), source: identity.value.source,
            remoteSessionId: providerSessionId, direction: 'older', maxItems: 200 });
        if (!page.ok || !page.value.tailCursor) throw new Error('Missing live source cursor');
        const terminal = fixtures.createTerminalHostFixture();
        const ctx = fixtures.createPluginContextFixture(terminal.service, fixtures.createEventsFixture().service);
        // The OS follow boundary is controlled; native queue parsing and acceptance remain real.
        vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mockResolvedValue({
            id: 'ordered-acceptance-follow',
            drainNow: async () => undefined,
            close: async () => undefined,
        });
        const envelope = fixtures.expectRuntimeEnvelope(leaf.createClaudeUnifiedTerminalTurnOperations({
            ctx, directory: '/tmp/claude-project', happierSessionId: 'ordered-acceptance-session',
            hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
            knownProviderSession: {
                providerSessionId, transcriptPath,
            },
        }));
        const order: string[] = [];
        let releaseCommit!: () => void;
        const commitGate = new Promise<void>((resolve) => { releaseCommit = resolve; });
        // Delay tests control outbox enqueue. The lost-reply case uses the real outbox and controls the transport.
        const sessionId = `ordered-acceptance-${providerSessionId}-${process.pid}`;
        const home = loseReply ? await createTranscriptHomeBoundary(sessionId) : undefined;
        const session = home?.session ?? {
            sessionId,
            enqueueAgentMessageCommitted: async () => {
                order.push('assistant-enqueue-started');
                await commitGate;
                order.push('assistant-custodied');
                return { persisted: true, delivered: true };
            },
        };
        const publish = createExternalSessionTerminalFollowProjector({
            sessionId: session.sessionId,
            agentId: 'claude',
            observeSourceTranscript: (input) => envelope.nativeRuntime.observeSourceTranscript(input),
            projectRuntimeEvent: (event) => projectRuntimeTranscriptEvent({ session, provider: 'claude', event,
                admission: { signal: new AbortController().signal, requireDelivery: true } }),
        });
        let priorOutput: Promise<void> | undefined;
        let disposeSource: (() => Promise<void>) | undefined;
        let sourceFailure: Error | undefined;
        let accepted: ReturnType<NonNullable<typeof home>['accept']> | undefined;
        try {
            await envelope.operations.startProviderSession();
            await envelope.operations.sendTurnPrompt('first prompt');
            await envelope.nativeRuntime.observeTerminalLifecycle({
                agentId: 'claude', type: 'prompt_submitted', source: 'hook', promptText: 'first prompt',
            });
            envelope.nativeRuntime.setOnPromptAcceptedByProvider((identity) => {
                for (const localId of identity.localIds ?? []) {
                    order.push(`accepted:${localId}`);
                    accepted = home?.accept(localId, 'be more concise');
                    void accepted?.catch(() => undefined);
                }
            });
            const sendNow = async () => {
                const steer = envelope.nativeRuntime.send({ v: 1, text: 'be more concise' }, {
                    deliverAs: 'steer', localInputId: 'pending-steer', localInputIds: ['pending-steer'],
                    userMessageSeq: 31, userMessageSeqs: [31],
                });
                void steer.catch(() => undefined);
                await vi.waitFor(() => expect(terminal.service.injectUserPrompt).toHaveBeenCalledTimes(2));
            };
            if (!home) await sendNow();
            const follow = vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mock.calls[0]?.[0];
            if (!follow) throw new Error('Native transcript follow was not bound');
            const emit = async (row: unknown, sequence: number) => await follow.onLine({
                line: JSON.stringify(row), sourcePath: transcriptPath, sequence,
            });
            const precedingToolResult = { type: 'user', uuid: 'tool-result-before-absorption', sessionId: providerSessionId,
                timestamp: new Date(home ? 1750 : 2500).toISOString(),
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'work', content: 'preceding output' }] } };
            const rows = [
                ...(home ? [precedingToolResult] : []),
                // Claude Code 2.1.302 can insert API bookkeeping before the next
                // prompt's native evidence; it has no transcript/lifecycle authority.
                ...(slowHome ? [
                    { type: 'api-request-shape', sessionId: providerSessionId, timestamp: new Date(1500).toISOString() },
                    { type: 'api-request-blob', sessionId: providerSessionId, message: { role: 'user', content: [] } },
                    { type: 'api-request', sessionId: providerSessionId, timestamp: new Date(1500).toISOString() },
                ] : []),
                { type: 'queue-operation', operation: 'enqueue', sessionId: providerSessionId,
                    content: 'be more concise', timestamp: new Date(2000).toISOString() },
                { type: 'queue-operation', operation: 'remove', sessionId: providerSessionId,
                    content: 'be more concise', timestamp: new Date(2001).toISOString() },
                ...(home ? [] : [precedingToolResult]),
                { type: 'attachment', uuid: 'absorbed-steer', parentUuid: 'tool-result-before-absorption',
                    isSidechain: false, sessionId: providerSessionId, timestamp: new Date(3000).toISOString(),
                    attachment: { type: 'queued_command', prompt: 'be more concise', commandMode: 'prompt', origin: { kind: 'human' } } },
            ];
            await appendFile(transcriptPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
            const fresh = await contribution.readAfterTranscript({ ...invocation(), source: identity.value.source,
                remoteSessionId: providerSessionId, cursor: page.value.tailCursor, maxItems: 200, projection: 'terminal' });
            if (!fresh.ok || fresh.value.outcome !== 'advanced') throw new Error('Missing fresh native rows');
            const event = { kind: 'data', providerSessionId,
                fromCursor: page.value.tailCursor, nextCursor: fresh.value.nextCursor,
                items: fresh.value.items.map(mapPluginExternalTerminalSourceItem) } satisfies HostExternalTranscriptFollowEvent;
            if (slowHome) {
                const { createRunnerAgentDaemonFacets } = await import('@/agent/runtime/session/process/runnerAgentDaemonFacets');
                const { createAgentSessionRunnerFactoryBinding } = await import('@/plugins/runtime/runner/agentSessionRunnerFactoryBinding');
                const { createHostTerminalTranscriptFollowService } = await import('@/agent/runtime/session/terminal/transcriptFollow');
                const lifetime = new AbortController();
                let delivered!: () => void;
                priorOutput = new Promise<void>(resolve => { delivered = resolve; });
                let sent = false;
                const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'happier.agent.claude',
                    pluginVersion: '0.0.0', agentId: 'claude', localAgentId: 'claude',
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'source-fixture', installSource: 'localPath' },
                    locator: { module: './agent/factory.js', export: 'createAgentRuntime', runtimeApiVersion: 1 },
                    normalizedModulePath: 'agent/factory.js', loadMode: 'immutable-js' });
                const facets = await createRunnerAgentDaemonFacets({ authority: { happyHomeDir: root,
                    publicReleaseRing: 'stable', path: join(root, 'authority.json'), sessionId: session.sessionId,
                    runner: { pid: 42, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'source-fixture' },
                    retainedAgent },
                    // Daemon transport is the genuine boundary. Native file codec, runner
                    // carrier, host source service, projector and Claude observer stay real.
                    dispatch: async input => {
                        const request = input.createRequest('A'.repeat(43));
                        const operation = request.operation;
                        if (operation.kind === 'voice.authority.snapshot') return { ok: true, result: {
                            kind: 'voice.authority.snapshot', agentSourceCustody: retainedAgent.sourceCustody, providers: [] } };
                        if (operation.kind === 'external_session.follow.open') return { ok: true, result: {
                            kind: 'external_session.follow.open', followId: operation.followId,
                            result: { status: 'following', startingCursor: page.value.tailCursor ?? null } } };
                        if (operation.kind === 'external_session.follow.close') return { ok: true, result: {
                            kind: 'external_session.follow.closed', followId: operation.followId } };
                        if (operation.kind === 'external_session.follow.next') {
                            if (!sent) { sent = true; return { ok: true, result: {
                                kind: 'external_session.follow.event', followId: operation.followId, eventId: 'native-batch',
                                event: AgentRuntimeDaemonExternalSessionFollowEventV1Schema.parse(event) } }; }
                            await new Promise<void>((_resolve, reject) => {
                                const signal = input.signal!;
                                const abort = () => reject(signal.reason);
                                if (signal.aborted) abort();
                                else signal.addEventListener('abort', abort, { once: true });
                            });
                        }
                        throw new Error(`Unexpected source transport operation: ${operation.kind}`);
                    } });
                const port = facets.externalSessionHostOperations.bindSession(session.sessionId);
                const source = createHostTerminalTranscriptFollowService({ signal: lifetime.signal,
                    loadCommittedLocalIdBaseline: async () => ({ complete: true, localIds: new Set<string>() }),
                    followProviderSession: (request, listener) => port.executeProviderSessionFollow({
                        agentId: 'claude', providerSessionId, options: { projection: 'terminal', signal: request.signal }, listener }),
                    publish: async (batch, admission) => { await publish(batch, admission); delivered(); },
                });
                disposeSource = async () => { lifetime.abort(); await source.releaseActiveBindings(); await facets.dispose(); };
                const followed = await source.bindProviderSession({ agentId: 'claude', providerSessionId, replay: 'fresh' });
                if (followed.status !== 'following') { delivered(); throw new Error(followed.code); }
                void followed.binding.failure.then(error => { sourceFailure = error; });
            } else priorOutput = publish(event);
            if (home) {
                await Promise.race([home.firstCommit, priorOutput]);
                expect(home.committed.size).toBe(1);
                await sendNow();
            } else {
                await vi.waitFor(() => expect(order).toEqual(['assistant-enqueue-started']));
            }
            for (const [index, row] of rows.entries()) await emit(row, index + 1);
            expect(order).toEqual(home ? [] : ['assistant-enqueue-started']);
            if (slowHome) {
                await new Promise(resolve => setTimeout(resolve, 5_100));
                expect(sourceFailure).toBeUndefined();
            }
            releaseCommit();
            await home?.restoreReplies();
            await priorOutput;
            if (home) {
                await vi.waitFor(() => expect(accepted).toBeDefined());
                await expect(accepted).resolves.toMatchObject({ delivered: true });
                const rows = [...home.committed.values()];
                expect(rows.map(row => row.messageRole)).toEqual(['agent', 'user']);
                expect(rows[1]).toMatchObject({ localId: 'pending-steer',
                    content: { t: 'plain', v: { role: 'user', content: 'be more concise' } } });
                expect(home.attempted.filter(id => id === rows[0]!.localId).length).toBeGreaterThan(1);
                return;
            }
            await vi.waitFor(() => expect(order).toEqual([
                'assistant-enqueue-started', 'assistant-custodied', 'accepted:pending-steer',
            ]));
        } finally {
            releaseCommit();
            await disposeSource?.();
            await home?.restoreReplies();
            await home?.close();
            if (!sourceFailure) await priorOutput;
            await envelope.operations.resetOrDisposeRuntime();
            await rm(root, { recursive: true, force: true });
        }
    });
});
