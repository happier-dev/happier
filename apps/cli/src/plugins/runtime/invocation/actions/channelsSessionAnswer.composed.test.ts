import { expect, it, vi } from 'vitest';
import { createActionExecutor, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { CHANNELS_PLUGIN_ID, SEND_CHANNEL_ANSWER_ACTION_ID, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createPluginInvocationActionsService } from '../services/actions';
import { createPluginActionCallerMaterializationFixture } from '../services/actionCaller.testkit';
import { prepareSessionAnswerForInvocation } from '../../../../../../../packages/plugins/channels/src/sessionAnswer';
import { createCurrentConversationConnectionFixture } from '../../../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { MemoryCollection } from '../../../../../../../packages/plugins/channels/src/testkit/memoryCollection';

it('omits the optional question without creating a transcript approval during answer preparation', async () => {
    const sessionId = 'c1234567890123456789012345';
    const signal = new AbortController().signal;
    const plugin = { id: CHANNELS_PLUGIN_ID, version: '1.0.0' };
    const contribution = { id: SEND_CHANNEL_ANSWER_ACTION_ID, qualifiedId: SEND_CHANNEL_ANSWER_ACTION_REF };
    const providerPluginId = 'example.channel.provider';
    const endpoint = { kind: 'direct', audience: 'direct', id: 'chat-1' };
    const state = new MemoryCollection<Record<string, JsonValue>>();
    await state.put(createCurrentConversationConnectionFixture({
        connectionId: 'connection-1',
        authority: {
            providerPluginId, providerContributionSelection: { contributionId: 'provider' },
            providerSetupInput: {}, credentialRef: null,
            transportOrigin: { serverIdentityId: 'srv_account_one', materializationRef: {
                pluginId: providerPluginId, machineId: 'machine-1', materializationId: 'provider-1',
            } },
            providerConnectionKey: 'provider-connection-1', providerConfig: {},
            routingIdentityKey: 'a'.repeat(43), integrationPrincipal: { id: 'provider:owner' }, authorityEpoch: 1,
        },
    }), { expectedRevision: 'absent' });
    await state.put({
        id: 'binding-1', 'record-kind': 'binding', v: 1, 'connection-id': 'connection-1', 'binding-id': 'binding-1',
        'session-id': sessionId, 'created-at': 1, 'updated-at': 1,
        payload: {
            authorityEpoch: 1, enabled: true, deletionState: 'none', endpoint,
            target: { kind: 'session', sessionId, policy: { deliveryMode: 'mirrorSession', permissionCeiling: 'read-only',
                approvals: { kind: 'off' }, newSession: { kind: 'off' }, replyMode: 'ask_first' } },
            allowedPrincipalIds: ['sender'], allowBotSenders: false, inputMode: 'allAllowedMessages',
            inboundDebounceMs: 0, linkPreviewPolicy: 'suppress', senderFeedback: 'off',
        },
    }, { expectedRevision: 'absent' });
    // The compacted inbox retains the reply relation while the question body lives in the Session.
    await state.put({
        id: 'ingress-1', 'record-kind': 'ingress-obligation', v: 1,
        'connection-id': 'connection-1', 'binding-id': 'binding-1', 'session-id': sessionId,
        'created-at': 1, 'updated-at': 1, terminal: true, attention: false,
        payload: {
            occurrenceIds: ['poll:1'], normalizedIngress: null,
            observationShell: {
                v: 1, occurrenceId: 'poll:1', occurredAt: 1, transport: { kind: 'poll' }, endpoint,
                actor: { principalId: 'sender', kind: 'human', isIntegrationSelf: false },
                message: { id: 'message-1', addressingEvidence: 'none', contentProvenance: 'original', providerTimestamp: 1 },
            },
            target: null, sourceAuthority: { connectionAuthorityEpoch: 1, bindingAuthorityEpoch: 1 },
            lifecycle: { phase: 'terminal', attemptCount: 1, dueAt: null },
            disposition: 'admitted', nonAdmission: null,
            sessionInput: { sessionId, localId: 'input-1', projectedReplySeq: null },
        },
    }, { expectedRevision: 'absent' });

    const approvalProfileId = 'ask-transcript';
    let ask = true;
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'transcript-approval' }));
    const sessionTranscriptAction = vi.fn(async () => ({
        ok: true as const,
        result: {
            ok: true, projection: 'externalShareableV1', sessionId, scannedThroughSeq: 1, nextCursor: '1', hasMore: false,
            items: [{ kind: 'userText', sessionId, seq: 1, itemId: 'user-1', localId: 'input-1', text: 'When is it ready?',
                origin: { v: 1, producer: 'pluginSession', actor: 'collaborator',
                    sourceAuthority: { mediatorPluginId: CHANNELS_PLUGIN_ID, sourceRef: 'channels:binding:binding-1',
                        sourceRevisionOrEpoch: '1:1' } } }],
        },
    }));
    const actions = createPluginInvocationActionsService({
        seed: {
            plugin, contribution, signal, session: { id: sessionId }, surface: 'agent', occurrenceId: 'answer-occurrence',
            sourceCustody: { kind: 'development', registeredRootId: 'channels' },
            isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture(CHANNELS_PLUGIN_ID).resolveCurrentPluginMaterializationRef,
            approvalContext: { serverId: 'home', runtimeAccountId: 'alice', approvalProfileId },
        },
        actionExecutor: createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
            readApprovalProfile: () => ({
                profile: { id: approvalProfileId, name: 'Ask before reading', actions: ask
                    ? { [SESSION_TRANSCRIPT_GET_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent', 'plugin'] } } : {} },
                resolution: { status: 'available', requestedId: approvalProfileId },
            }),
            approvalsCreate,
            sessionTranscriptAction,
        }),
        invokeContributedAction: async () => { throw new Error('Unexpected contributed Action'); },
    });
    const context: PluginInvocationContext = {
        plugin, contribution, signal, invokedAtMs: 1, surface: 'agent', agentCaller: true,
        session: { id: sessionId }, requesterSessionId: sessionId, requesterAccount: { accountId: 'alice' },
        services: { storage: { account: { collection: () => state } }, actions } as unknown as PluginInvocationContext['services'],
    };
    const draft = { bindingId: 'binding-1', replyToLocalId: 'input-1', text: 'Tomorrow.' };

    // The same profile still creates a waiting approval for an intentional transcript read.
    await expect(actions.execute(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, {
        sessionId, projection: 'externalShareableV1', cursor: 'tail', limit: 1,
    })).resolves.toMatchObject({ kind: 'approval_request_created', artifactId: 'transcript-approval' });
    expect(approvalsCreate).toHaveBeenCalledTimes(1);
    approvalsCreate.mockClear();

    await expect(prepareSessionAnswerForInvocation(draft, context)).resolves.toMatchObject({ preview: { question: null } });
    expect(approvalsCreate).toHaveBeenCalledTimes(0);
    expect(sessionTranscriptAction).toHaveBeenCalledTimes(0);

    ask = false;
    await expect(prepareSessionAnswerForInvocation(draft, context)).resolves.toMatchObject({ preview: { question: 'When is it ready?' } });
    expect(approvalsCreate).toHaveBeenCalledTimes(0);
    expect(sessionTranscriptAction).toHaveBeenCalledTimes(1);
});
