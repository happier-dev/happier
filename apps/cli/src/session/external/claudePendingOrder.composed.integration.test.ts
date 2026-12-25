import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { bindSessionProviderInputOutcome, createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { ACCEPTED_PENDING_SETTLEMENT_EVENT_V1, AcceptedPendingSettlementRequestV1Schema, AcceptedPendingSettlementResponseV1Schema } from '@happier-dev/protocol/sessions/pending/acceptedPendingSettlementV1';
import { SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1, SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { createRuntimeTranscriptProjector } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { bindNativeSessionSteerClaim } from '@/testkit/backends/nativeSessionSteerClaim.composed.test-support';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import type { AgentState, UserMessage } from '@/api/types';

import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/claude/src/manifest';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';

let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 120_000);
afterAll(async () => { await home?.close(); });

it('keeps retained-query output ahead of Send now and claims a second prompt while the first reply is held', async () => {
    let olderCommitted = false;
    let firstAcceptanceCommitted = false;
    const releaseFirstAcceptance = Promise.withResolvers<void>();
    let holdOlderReply = true;
    let firstInput: string | undefined;
    const fixture = await home.createSession('', {
        enqueueImmediately: false,
        enqueueViaAccountHttp: true,
        async deliverSocketReply({ event, request, response }) {
            if ((event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 || event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1)
                && holdOlderReply) {
                olderCommitted = true;
                throw new Error('Dropped transcript acknowledgement after Home committed the row');
            }
            if (event === ACCEPTED_PENDING_SETTLEMENT_EVENT_V1
                && AcceptedPendingSettlementRequestV1Schema.parse(request).localId === firstInput
                && AcceptedPendingSettlementResponseV1Schema.parse(response).ok) {
                firstAcceptanceCommitted = true;
                await releaseFirstAcceptance.promise;
            }
            return response;
        },
    });
    const { client, sessionId } = fixture;
    const cwd = '/tmp/claude-project';
    const turnId = 'retained-query-turn';
    const exec = createSdkExecFixture();
    const operations = createClaudeAgentSdkTurnOperations({
        ctx: createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service }),
        directory: cwd, launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId, publishSdkMessages: true,
    });
    const capabilities = readAgentSessionCapabilities(PLUGIN_MANIFEST.contributes.agents[0]);
    if (!capabilities) throw new Error('Claude Session capability declaration missing');
    const lifetime = new AbortController();
    let agentState: AgentState = {};
    const publications = createNativeAgentSessionPublications({
        agentId: 'claude', signal: lifetime.signal, isCurrent: () => true, supportsInFlightSteer: true,
        session: { updateAgentState(updater) { agentState = updater(agentState); } },
    });
    const context = { signal: lifetime.signal, agent: { id: 'claude' },
        session: { services: publications.services } } as unknown as AgentSessionRuntimeContext;
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd }, context);
    const { host } = bindNativeSessionSteerClaim({
        session: runtime, sessionId, cwd, context, capabilities, publications, readAgentState: () => agentState,
    });
    const outcomeBinding = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
    const unbindOutcome = bindSessionProviderInputOutcome({ runtime: host,
        observe: outcomeBinding.observeProviderInputOutcome, wakePendingMaterialization: () => client.wakePendingMaterialization() });
    const project = createRuntimeTranscriptProjector();
    const runtimeMessageDeltaBridge = createKeyedStreamedTranscriptBridge({ provider: 'claude', createSessionForStream: () => client });
    let projection = Promise.resolve();
    const unbindTranscript = host.subscribeRuntimeEvents(event => {
        projection = project({ session: client, provider: 'claude', runtimeMessageDeltaBridge, event, priorProjection: projection }).then(() => undefined);
        void projection.catch(() => undefined);
    });
    const deliveries: UserMessage[] = [];
    client.onUserMessage(message => { deliveries.push(message); });
    async function sendClaimedInput(localId: string) {
        await expect(client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'materialized', localId });
        const messages = deliveries.filter(message => message.localId === localId);
        expect(messages).toHaveLength(1);
        await host.steerInFlightTurn(messages[0]!.content.text, { localId });
    }
    try {
        await host.sendTurnPrompt('start retained query', { localId: 'initial-query', turnId });
        await client.updateAgentState(() => agentState);
        await client.enqueueSessionTurnMutation({ v: 1, sessionId, mutationId: randomUUID(), observedAt: Date.now(), action: 'begin', turnId });
        await client.awaitTurnPublication(turnId, lifetime.signal);
        const providerSessionId = randomUUID();
        await exec.emit({ type: 'system', subtype: 'init', session_id: providerSessionId });
        await exec.emit({ type: 'assistant', uuid: randomUUID(), session_id: providerSessionId, parent_tool_use_id: null, message: { id: 'tool-call-row', role: 'assistant', content: [
            { type: 'tool_use', id: 'prior-tool', name: 'Read', input: { file_path: '/tmp/test.txt' } },
        ] } });
        await vi.waitFor(() => expect(olderCommitted, 'Home committed the earlier tool row').toBe(true));
        const olderRows = await fixture.readTranscript();
        expect(olderRows).toHaveLength(1);
        firstInput = await fixture.enqueueOwnerInput('first Send now');
        await fixture.sendOwnerInputNow(firstInput);
        const firstSend = sendClaimedInput(firstInput);
        void firstSend.catch(() => undefined);
        await vi.waitFor(() => expect(exec.written).toContainEqual(expect.objectContaining({ type: 'user',
            message: { role: 'user', content: 'first Send now' } })));
        holdOlderReply = false;
        const flushing = client.flushDurableMutationDelivery();
        void flushing.catch(() => undefined);
        await vi.waitFor(() => expect(firstAcceptanceCommitted, 'Home committed the first accepted Pending row').toBe(true));
        const secondInput = await fixture.enqueueOwnerInput('second Send now');
        await fixture.sendOwnerInputNow(secondInput);
        await sendClaimedInput(secondInput);
        expect(exec.written.filter(row => typeof row === 'object' && row !== null && Reflect.get(row, 'type') === 'user'))
            .toMatchObject(['start retained query', 'first Send now', 'second Send now'].map(content => ({ message: { content } })));
        expect(exec.processes).toHaveLength(1);
        releaseFirstAcceptance.resolve();
        await Promise.all([flushing, firstSend]);
        await vi.waitFor(async () => expect((await fixture.readTranscript()).map(row => row.localId)).toEqual([
            olderRows[0]!.localId, firstInput, secondInput,
        ]));
        expect(fixture.packets.filter(({ event }) => event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1
            || event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1).length).toBeGreaterThan(1);
    } finally {
        holdOlderReply = false;
        releaseFirstAcceptance.resolve();
        lifetime.abort();
        unbindOutcome();
        unbindTranscript();
        runtimeMessageDeltaBridge.clear();
        try { await host.resetOrDisposeRuntime('runtime_recovery'); }
        finally { await fixture.close(); }
    }
}, 30_000);
