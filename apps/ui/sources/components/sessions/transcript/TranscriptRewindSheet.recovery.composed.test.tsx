import 'fake-indexeddb/auto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectAgentSessionRollbackReceipt } from '@happier-dev/plugin-sdk/agents/runtime';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { isMessageRolledBack, readSessionRollbackRangesV1 } from '@/sync/domains/sessionRollback/rollbackUiSupport';

import { createProviderEnforcedPermissionHandler } from '../../../../../cli/src/agent/permissions/providerEnforced/createHandler';
import {
    createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort, createSessionHostServiceOwners,
    type NativeAgentRuntimeSessionFixtureParams,
} from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { registerSessionRollbackRpcHandler, resolveSessionRollbackRuntimeFacet } from '../../../../../cli/src/agent/runtime/session/loop/sessionRollbackRpc';
import { buildPluginSessionBindingInput } from '../../../../../cli/src/plugins/runtime/runtimeCore/plugin/sessionLaunch';

const homes = createHomeGovernanceHarness();
installDisconnectedServerSocketBoundary();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
const { ModalProvider } = await import('@/modal/ModalProvider');
const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { executeTranscriptRollbackAction } = await import('./transcriptRollbackActionRunner');

it('keeps both partial rewind outcomes in the sheet and recovers only the missing range on reopen', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rewind-recovery-'));
    const editedPath = join(directory, 'reported.txt');
    const independentPath = join(directory, 'independent.txt');
    const sessionId = 'rewind-recovery-session';
    const accountId = 'rewind-owner';
    const machineId = 'rewind-computer';
    const agentId = 'acme-rewind-agent';
    const nativeSessionId = 'native-conversation';
    const prompts = [
        { id: 'keep', text: 'Keep the earlier decision', start: 5, end: 6 },
        { id: 'rewind', text: 'Take the discarded direction', start: 7, end: 8 },
    ];
    const nativeHistory = [...prompts];
    const nextContexts: string[][] = [];
    const rollbackModes = ['conversation_only', 'conversation_and_workspace'] as const;
    let rewindCount = 0;
    let fileAttempts = 0;
    let writeAttempts = 0;
    let failRangeWrite = true;
    let persisted = SessionTurnsProjectionV1Schema.parse({
        v: 1, sessionId, updatedAt: 2,
        turns: prompts.map(prompt => ({
            turnId: prompt.id, status: 'completed', startedAt: 1, updatedAt: 2,
            transcriptAnchors: { startUserMessageSeq: prompt.start, endSeqInclusive: prompt.end },
            rollback: { state: 'eligible', providerCheckpoint: prompt.id, updatedAt: 2 },
        })),
    });
    const metadata = createNativeSessionClientTestPort(sessionId);
    const hostSession = createNativeSessionClientTestPort(sessionId, {
        getMetadataSnapshot: metadata.getMetadataSnapshot,
        updateMetadataAsCurrentPublisher: metadata.updateMetadataAsCurrentPublisher,
        readSessionTurnsProjection: async () => persisted,
        getLastObservedMessageSeq: () => 8,
        updateMetadata: (updater: Parameters<typeof metadata.updateMetadata>[0]) =>
            metadata.updateMetadata(current => {
                const next = updater(current);
                if (next.sessionRollbackRangesV1 !== current.sessionRollbackRangesV1) {
                    writeAttempts++;
                    if (failRangeWrite) throw new Error('Range metadata transport unavailable');
                }
                return next;
            }),
        enqueueSessionTurnMutation: (mutation: SessionTurnMutationV1) => {
            if (mutation.action !== 'mark_rolled_back') return;
            persisted = SessionTurnsProjectionV1Schema.parse({
                ...persisted,
                turns: persisted.turns.map(turn => turn.turnId === mutation.turnId
                    ? { ...turn, rollback: { ...turn.rollback, state: 'rolled_back', updatedAt: mutation.observedAt } }
                    : turn),
            });
        },
    });
    const contributions = createExternalContributionFixtures(agentId);
    const definition = contributions.agent.richDefinition.definition;
    const open = async () => {
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            runtime: { sessions: { async open(request): Promise<AgentSessionRuntime> {
                if (request.kind !== 'resume' || request.providerSessionId !== nativeSessionId) {
                    throw new Error('Expected the persisted native conversation');
                }
                return {
                    conversationRollback: {
                        supportedModes: rollbackModes,
                        async rollback(request) {
                            rewindCount++;
                            const index = nativeHistory.findIndex(turn => turn.id === request.affectedTurns[0].providerCheckpoint);
                            if (index < 0 || request.mode !== 'conversation_and_workspace') throw new Error('Unexpected native rewind');
                            nativeHistory.splice(index);
                            fileAttempts++;
                            try {
                                await copyFile(join(directory, 'missing-snapshot'), editedPath);
                                return projectAgentSessionRollbackReceipt(request.mode, true);
                            } catch (error) {
                                if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
                                return projectAgentSessionRollbackReceipt(request.mode, {
                                    code: 'provider_workspace_restore_failed', severity: 'error',
                                });
                            }
                        },
                        async reconcile() { throw new Error('The vendor already confirmed the rewind'); },
                    },
                    async send({ input }) {
                        nextContexts.push([...nativeHistory.map(turn => turn.text), input.text]);
                        return { status: 'admitted' };
                    },
                    watch(handler) {
                        handler({ kind: 'provider-session-id', providerSessionId: nativeSessionId,
                            sessionId, sequence: 1, emittedAtMs: 1 });
                        return { dispose() {} };
                    },
                    dispose() {},
                };
            } } },
            lease: createLease(agentId), backend: contributions.backend,
            agent: { ...contributions.agent, richDefinition: { ...contributions.agent.richDefinition, definition: {
                ...definition, capabilities: { sessions: { ...definition.capabilities.sessions, conversationRollback: true } },
            } } },
            sessionInput: buildPluginSessionBindingInput({
                credentials: { token: 'test-token', encryption: null }, directory,
                backendTarget: { kind: 'backend', backendId: agentId }, resume: nativeSessionId,
            }),
            createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        });
        // The Home Session client is replaced at the persistence and RPC boundary.
        const session = hostSession as unknown as NativeAgentRuntimeSessionFixtureParams['session'];
        const created = await plan.config.createSessionRuntime({
            directory, metadata: { path: directory, host: 'rewind-fixture' }, machineId,
            agentTargetKey: agentId, session, transcriptSession: {}, messageBuffer: {}, mcpServers: {},
            permissionHandler: createProviderEnforcedPermissionHandler({ session, logPrefix: 'rewind-fixture' }),
            getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
            runnerProcessIdentity: null, startupModelSelection: null,
        } as NativeAgentRuntimeSessionFixtureParams);
        created.operations.subscribeRuntimeEvents(() => {});
        return created;
    };

    let created: Awaited<ReturnType<typeof open>> | undefined;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await Promise.all([writeFile(editedPath, 'Agent edit'), writeFile(independentPath, 'Person edit')]);
        created = await open();
        registerSessionRollbackRpcHandler(hostSession.rpcHandlerManager, () => resolveSessionRollbackRuntimeFacet(created?.nativeRuntime));
        const serverId = await homes.addHome({ name: 'Rewind Home', serverUrl: 'https://rewind.test',
            serverIdentityId: 'srv_rewind-recovery', accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const features = createRootLayoutFeaturesResponse({ features: { sharing: { session: { enabled: true } } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const sessionResponse = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: sessionId, active: true, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
            metadata: { machineId, path: directory, host: 'rewind-fixture' },
        }));
        homes.answer(serverId, `GET /v2/sessions/${sessionId}?accessProjectionVersion=1`, { body: sessionResponse });
        const replies: unknown[] = [];
        const actionId = 'session.rollback';
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, sessionId, machineId, tokenEpoch: 0, requesterInvocation: 'required',
            async execute(input, context) {
                const admission = getActionSpec(actionId).inputSchema.parse(input);
                expect(context.authorization.binding).toMatchObject({ accountId, machineId, target: { kind: 'session', sessionId } });
                expect(context.invocation).toMatchObject({ authority: 'present_user' });
                const reply = await hostSession.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_ROLLBACK,
                    { v: 1, target: admission.target, mode: admission.mode }, { verifiedPeerAuthority: 'present_user' });
                replies.push(reply);
                return reply;
            },
        });
        await prepareSessionDraftPersistenceStorage();
        const bound = await resolveServerCredentialAccountScope(serverId);
        expect(bound).toMatchObject({ kind: 'bound', scope: { accountId } });
        if (bound.kind !== 'bound') throw new Error('Expected the signed-in Rewind Home');
        const draft = createExistingSessionComposerDocumentOwner({
            scope: bound.scope, ref: { kind: 'session', sessionId },
        });
        draft.replaceDocument({ text: 'My unsent draft', structuredInputMentions: [], composerAttachments: [] });
        const view = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        screen = view;
        let finished: Promise<void> | undefined;
        await act(async () => {
            finished = executeTranscriptRollbackAction({
                sessionId, serverId, rollbackModes, executor: createDefaultActionExecutor(),
                target: { type: 'before_user_message', userMessageSeq: 7 }, restoredDraftText: prompts[1]!.text,
            });
        });
        await view.pressByTestIdAsync('rewind-scope-choice:conversation_and_workspace');
        await act(async () => {
            await view.pressByTestIdAsync('rewind-scope-confirm');
            await vi.waitFor(() => {
                expect(replies, view.getTextContent()).toEqual([expect.objectContaining({
                    ok: true, effects: { restoredScopes: ['conversation'], failedScopes: [
                        { scope: 'workspace', code: 'provider_workspace_restore_failed' },
                    ] }, rangePublicationFailure: { code: 'session_rollback_range_not_recorded' },
                })]);
                expect(draft.read().document.text).toBe('Take the discarded direction\n\nMy unsent draft');
            });
        });
        expect(view.findByTestId('rewind-scope-outcome')).not.toBeNull();
        expect(view.findByTestId('rewind-scope-range-outcome')).not.toBeNull();
        expect(readSessionRollbackRangesV1(metadata.getMetadataSnapshot())).toEqual([]);
        expect(writeAttempts).toBe(1);
        await view.pressByTestIdAsync('rewind-scope-confirm');
        await finished;

        failRangeWrite = false;
        await created.operations.resetOrDisposeRuntime();
        created = await open();
        const rollbackRanges = readSessionRollbackRangesV1(metadata.getMetadataSnapshot());
        expect(rollbackRanges).toEqual([expect.objectContaining({ startSeqInclusive: 7, endSeqInclusive: 8 })]);
        await created.operations.sendTurnPrompt('Continue after rewind', { localId: 'next', turnId: 'next', userMessageSeq: 9 });
        expect(nextContexts).toEqual([['Keep the earlier decision', 'Continue after rewind']]);
        const transcript = [...prompts, { id: 'next', text: 'Continue after rewind', start: 9, end: 9 }];
        const visible = transcript.filter(prompt => !isMessageRolledBack({ rollbackRanges, message: {
            id: prompt.id, kind: 'user-text', text: prompt.text, seq: prompt.start, createdAt: 1, localId: null,
        } }));
        expect(visible.map(prompt => prompt.id)).toEqual(['keep', 'next']);
        expect(await readFile(editedPath, 'utf8')).toBe('Agent edit');
        expect(await readFile(independentPath, 'utf8')).toBe('Person edit');
        expect(draft.read().document.text).toBe('Take the discarded direction\n\nMy unsent draft');
        expect({ rewindCount, fileAttempts, writeAttempts }).toEqual({ rewindCount: 1, fileAttempts: 1, writeAttempts: 2 });
    } finally {
        await screen?.unmount();
        await created?.operations.resetOrDisposeRuntime();
        await homes.reset();
        await rm(directory, { recursive: true, force: true });
    }
});
