import { Socket } from 'socket.io-client';
import { SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2 } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1, SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { buildMentionRefForKindV1, ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, MENTION_KIND_V1 } from '@happier-dev/protocol';
import { setActionAudiencePolicy } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { normalizeActionsSettingsV1, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import * as daemonControl from '@/daemon/controlClient';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { gcExecutionRunMarkers, readExecutionRunMarker, reconcileRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { reattestRunningExecutionRunConnectedServices } from '@/daemon/connectedServices/runs/rehydrateExecutionRunTargets';
import { withSessionInputRequestV1, type SessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { runRequesterAttributionCase, withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';
import type { ExecutionRunProviderLaunchServices } from './runtime/providerLaunch';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { resolveExecutionRunInitialInputLocalId } from './initialInput';
import * as sessionRpcTransport from '@/session/transport/rpc/sessionRpc';

async function enqueuePersonMessage(
    fixture: AdmittedSessionRunFixture,
    runId: string,
    localId: string,
    request: SessionInputRequestV1 = { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} },
) {
    const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`, {
        method: 'POST', headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, localId, targetMachineId: fixture.requesterWorkAttributionV1.machineId,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId },
                meta: withSessionInputRequestV1({}, request) } } }),
    });
    expect(response.status, await response.text()).toBe(200);
}

function admittedRunActions(fixture: AdmittedSessionRunFixture, actionsSettings?: ActionsSettingsV1) {
    const bridge = fixture.bridge;
    if (!bridge) throw new Error('Expected the attached Session Run owner');
    const context = {
        cwd: fixture.directory, sessionId: fixture.session.sessionId,
        ...fixture.requesterWorkAttributionV1,
        runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
        readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1,
    };
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, context,
        ...(actionsSettings ? { actionsSettingsProvider: { getActionsSettings: () => actionsSettings } } : {}),
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
    });
    // The Session's action adapter names its own Account on every start.
    const { runtimeAccountId } = context;
    return { actions, bridge, context, runtimeAccountId };
}

it("keeps an unattributed owner Agent's resumed turn separate from the last guest", { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { actions, bridge, context, runtimeAccountId } = admittedRunActions(fixture);
        const { sessionId, serverId } = context;
        const deps = createExecutionRunRpcActionDeps({ manager: bridge,
            context: { ...context, readHomeServerIdentityId: () => serverId }, isExecutionRunsEnabled: () => true,
            policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const guest = { requestRef: 'guest-turn', requester: { serverId, accountId: 'guest' },
            persona: { serverId, sessionId }, origin: null };
        const started = await actions.execute('execution.run.start', {
            sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
            instructions: 'Answer the chat.', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
            modelSelection: null, connectedServices: null,
        }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, defaultSessionId: sessionId,
            actionRequestAttributionV1: guest });
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        const finish = async (turn: number) => {
            await vi.waitFor(() => expect(native.inputs).toHaveLength(turn), { timeout: 30_000 });
            native.complete(JSON.stringify({ summary: 'Done.', deliverables: [] }));
            await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
                status: 'succeeded', lifecycle: { state: 'recoverable_with_input' },
            }), { timeout: 30_000 });
        };
        try {
            await finish(1);
            expect((await readRetainedExecutionRunRecord(runId))?.state.launch?.actionRequestAttributionV1).toEqual(guest);

            // Exercise the Run action with the verified Session Action context from the Home.
            const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: 'follow-wake',
                sourceTurnId: 'woken-turn', callerPermissionMode: 'read-only',
                caller: { kind: 'session', sessionId: 'following-session', starterDepth: 0, turnDepth: 0 },
                causalPermissionAuthority: null, workspaceWrites: 'deny' });
            const caller = buildActionExecutorContextForRpc({ callerAuthority: 'account_automation', sessionActionOrigin,
                rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } });
            const sent = await deps.detachedExecutionRunSend!(sessionId, {
                runId, resume: true, message: '@Release continue after the follow wake.', localInputId: 'follow-wake',
                structuredInput: { v: 1, mentions: [{
                    kind: MENTION_KIND_V1.session, ref: buildMentionRefForKindV1(MENTION_KIND_V1.session, 'release-thread'),
                    token: '@Release', start: 0, end: 8,
                }] },
            }, { authority: 'account_automation', runtimeAccountContext: caller });
            expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
            await finish(2);
            expect(native.inputs.at(-1)?.input.text).toContain('release-thread');
            const attribution = (await readRetainedExecutionRunRecord(runId))?.state.launch?.actionRequestAttributionV1;
            expect(attribution).toMatchObject({ requestRef: 'follow-wake', requester: null });
            expect(attribution?.fromAnotherPerson).toBeUndefined();
        } finally {
            await bridge.stop(runId);
        }
    } });
});

it.each([
    { starter: 'owner', source: 'personal' }, { starter: 'colleague', source: 'personal' },
    { starter: 'owner', source: 'directly shared' }, { starter: 'colleague', source: 'directly shared' },
] as const)('opens a Full access guest Session Run started by the $starter on its inherited $source model', { timeout: 75_000 }, async ({ starter, source }) => {
    const prepareHome = vi.spyOn(daemonControl, 'requestExecutionRunConnectedServicesMaterialization')
        .mockImplementation(async request => ({ ok: true, result: { activationId: 'guest-run-activation', env: {},
            connectedServicesBindings: request.connectedServices } }));
    const releaseHome = vi.spyOn(daemonControl, 'releaseExecutionRunConnectedServices').mockResolvedValue({ ok: true, released: true });
    onTestFinished(() => { releaseHome.mockRestore(); prepareHome.mockRestore(); });
    const modelSelection = { providerConnectionId: 'pc_zai', agentTargetKey: 'agent:test.c42.attribution/agent', modelId: 'glm-4.7' };
    const teamCredentialModel = { kind: 'team_credential_provider_model' as const, resourceId: 'shared-model', teamId: 'team', expectedResourceRevision: 3,
        agentTargetKey: modelSelection.agentTargetKey, modelId: modelSelection.modelId, deliveryMode: 'direct' as const };
    const direct = source === 'directly shared';
    const prepareLaunch = vi.fn<ExecutionRunProviderLaunchServices['prepareLaunch']>(async () => ({ environment: direct ? { SHARED_KEY: 'fixture-lent-key' } : {},
        unsetEnvKeys: [], additionalRedactionValues: direct ? ['fixture-lent-key'] : [],
        sanitizeDiagnosticText: (value: string) => value, revalidateBeforeCommit: async () => ({ ok: true as const }), cleanupOnExit: null }));
    await runRequesterAttributionCase('protected child', false, { directOwner: true, resume: true, computerOwnerAccountId: 'computer-owner',
        ...(starter === 'colleague' ? { parentPermissionMode: 'yolo' as const } : {}),
        parentModel: { modelId: modelSelection.modelId, ...(direct ? { teamCredentialModel } : { modelSelection }) }, providerLaunch: { prepareLaunch }, run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
            const sessionId = fixture.session.sessionId;
            const launchOrigin = { kind: 'session' as const, sessionId, draftCorrelationId: 'guest-draft' };
            const input = {
                sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                ...(starter === 'owner' ? { permissionMode: 'read_only' } : {}), retentionPolicy: 'resumable',
                runClass: 'long_lived', ioMode: 'streaming', launchOrigin,
            };
            const startFor = async (accountId: string) => {
                const actionAutomationPort = createEmptyActionAutomationPort(accountId);
                try {
                    return await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, input, { surface: 'ui', authority: 'account_automation',
                        actionCaller: { kind: 'host' }, admittedSessionRunStarter: { sessionId, accountId }, actionAutomationPort,
                        requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId } });
                } finally {
                    actionAutomationPort.dispose();
                }
            };
            if (starter === 'owner') {
                await expect(startFor('another-account')).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_invalid_action_input' });
            }
            const started = starter === 'owner' ? await startFor(runtimeAccountId) :
                await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, input, buildActionExecutorContextForRpc({
                    actionId: EXECUTION_RUN_START_ACTION_ID_V1, defaultSessionId: sessionId, callerAuthority: 'present_user',
                    localActionContext: { admittedSessionRunStarter: { sessionId, accountId: 'colleague', useSessionSelection: true } },
                }));
            if (!started.ok) throw new Error(JSON.stringify(started));
            const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
            try {
                await vi.waitFor(() => expect(native.opens, JSON.stringify(bridge.getPublic(runId)?.error))
                    .toMatchObject([{ configuration: { model: { value: 'glm-4.7' } } }]), { timeout: 15_000 });
                expect(prepareLaunch.mock.calls[0]?.[0]).toMatchObject(direct ? { teamCredentialModel } : { selection: modelSelection });
                if (direct) {
                    // Nobody reads the key from the Run: not from its record, not from what its page shows.
                    expect(JSON.stringify([bridge.getPublic(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('fixture-lent-key');
                    if (starter === 'colleague') {
                        const another = { teamCredentialModel: { ...teamCredentialModel, modelId: 'another-model' } };
                        await expect(actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, { ...input, ...another }, buildActionExecutorContextForRpc({
                            actionId: EXECUTION_RUN_START_ACTION_ID_V1, defaultSessionId: sessionId, callerAuthority: 'present_user',
                            localActionContext: { admittedSessionRunStarter: { sessionId, accountId: 'colleague', useSessionSelection: true } },
                        }))).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_selection_mismatch' });
                    }
                }
                expect(bridge.get(runId)?.launch?.launchOrigin).toEqual(launchOrigin);
                if (starter === 'colleague') {
                    expect(runtimeAccountId).not.toBe('computer-owner');
                    expect(bridge.get(runId)).toMatchObject({ admittedAccountId: runtimeAccountId,
                        requesterWorkAttributionV1: { accountId: runtimeAccountId } });
                    expect(bridge.getPublic(runId)).toMatchObject({ startedByAccountId: 'colleague' });
                }
            } finally {
                await bridge.stop(runId);
            }
        },
    });
});

it.each(['inherited', 'chosen'] as const)('refuses the next message of an open Run once the sharing of its own %s model is withdrawn', { timeout: 75_000 }, async source => {
    const shared = (resourceId: string) => ({ kind: 'team_credential_provider_model' as const, resourceId, teamId: 'team', expectedResourceRevision: 3,
        agentTargetKey: 'agent:test.c42.attribution/agent', modelId: 'glm-4.7', deliveryMode: 'direct' as const });
    const own = source === 'inherited' ? 'session-model' : 'run-model';
    const withdrawn = new Set<string>();
    const asked: string[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, steer: true, verifiedRunPendingSender: 'authenticatedAccount',
        parentModel: { modelId: 'glm-4.7', teamCredentialModel: shared('session-model') },
        readDirectModelWithdrawal: model => { asked.push(model.resourceId); return withdrawn.has(model.resourceId) ? 'team' : null; },
        run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const { sessionId } = fixture.session;
            const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
            const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, { sessionId, intent: 'delegate',
                backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, permissionMode: 'read_only', instructions: 'first',
                retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
                ...(source === 'chosen' ? { modelId: 'glm-4.7', teamCredentialModel: shared(own), connectedServices: null } : {}),
            }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
            if (!started.ok) throw new Error(JSON.stringify(started));
            const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
            const send = (message: string, delivery?: string) => bridge.send(runId, { message, ...(delivery ? { delivery } : {}) });
            const finish = async () => {
                native.complete('Done.');
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 15_000 });
            };
            const refused = { ok: false, errorCode: 'session_team_credential_binding_rejected', failureCause: { errorCode: 'access_removed', nativeErrorReason: 'team' } };
            try {
                await vi.waitFor(() => expect(native.inputs, JSON.stringify(bridge.getPublic(runId))).toHaveLength(1), { timeout: 30_000 });
                await finish();
                asked.length = 0;
                // Another sharing isn't this Run's, also when it is the one the Session runs on.
                withdrawn.add(source === 'inherited' ? 'run-model' : 'session-model');
                await fixture.restartDaemon();
                expect(await send('still shared')).toMatchObject({ ok: true });
                await vi.waitFor(() => expect(native.inputs).toHaveLength(2));

                // The turn that runs goes on and takes what joins it; the next message is refused.
                withdrawn.add(own);
                expect(await send('joins the running turn', 'steer_if_supported')).toMatchObject({ ok: true });
                expect(native.inputs).toHaveLength(3);
                await finish();
                expect(await send('next')).toMatchObject(refused);
                await enqueuePersonMessage(fixture, runId, 'waiting');
                await vi.waitFor(async () => expect(await fixture.session.listExecutionRunPendingDeliveryStatuses(runId)).toMatchObject([{ localId: 'waiting',
                    deliveryStatus: { status: 'blocked', reason: 'team_access_removed' } }]), { timeout: 15_000 });
                expect(native.inputs).toHaveLength(3);
                expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false });

                withdrawn.clear();
                expect(await send('shared again')).toMatchObject({ ok: true });
                await vi.waitFor(() => expect(native.inputs).toHaveLength(4));
                // A refused "Stop and send" leaves the running turn alone.
                withdrawn.add(own);
                expect(await send('stop and send', 'interrupt')).toMatchObject(refused);
                expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: true });
                await finish();
                // Once for each message with its own turn, and never for the one that joined.
                expect(asked).toEqual([own, own, own, own, own]);
            } finally {
                await bridge.stop(runId);
            }
        } });
});

it('records the owner who starts the Session Run in the CLI', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
        fixture.nativeOpen.mockImplementation(createNativeSessionBoundary().open);
        const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
        const { sessionId } = fixture.session;
        const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
            sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
            instructions: 'Inspect the Session changes.', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
            modelSelection: null, connectedServices: null,
        }, buildActionExecutorContextForRpc({
            actionId: EXECUTION_RUN_START_ACTION_ID_V1, defaultSessionId: sessionId, callerAuthority: 'present_user',
            rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
        }));
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        try {
            expect(bridge.get(runId)?.personStarterAccountId).toBe(runtimeAccountId);
            expect(bridge.getPublic(runId)).toMatchObject({ startedByAccountId: runtimeAccountId });
        } finally {
            await bridge.stop(runId);
        }
    } });
});

it('keeps the Session sign-in and the colleague starter when an attached Run reopens', { timeout: 75_000 }, async () => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const bindings = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
        [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId },
    } });
    const signIns: string[] = [];
    const sessionOptions = { directOwner: true, resume: true, agentNativeHome: true,
        parentPermissionMode: 'default',
        parentModel: { modelId: 'session-model', reasoningEffort: { optionId: 'reasoning_effort', value: 'high' } },
        parentConnectedServices: bindings('owner-session-sign-in'),
        connectedAccounts(request) {
            const profile = request.connectedServices?.bindingsByServiceId[serviceId];
            if (profile?.source !== 'connected' || profile.selection !== 'profile') throw new Error('Expected the Session sign-in');
            signIns.push(profile.profileId);
            return { ACME_ACCOUNT: profile.profileId };
        }, run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            let hosted = admittedRunActions(fixture);
            const { sessionId } = fixture.session;
            const shared = { surface: 'rpc' as const, authority: 'present_user' as const,
                admittedSessionRunStarter: { sessionId, accountId: 'colleague', useSessionSelection: true as const } };
            const input = {
                sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                launchOrigin: { kind: 'session', sessionId, draftCorrelationId: 'colleague-start' },
                retentionPolicy: 'resumable', runClass: 'long_lived',
                ioMode: 'streaming', permissionMode: 'workspace_write',
            };
            for (const change of [{ connectedServices: bindings('owner-other-sign-in') },
                { connectedServices: bindings('colleague-sign-in') },
                { modelSelection: { providerConnectionId: 'other-provider', modelId: 'other-model',
                    agentTargetKey: 'agent:test.c42.attribution/agent' } }, { permissionMode: 'yolo' }]) {
                await expect(hosted.actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, { ...input, ...change }, shared))
                    .resolves.toMatchObject({ ok: false, errorCode: 'execution_run_selection_mismatch' });
            }
            expect(signIns).toEqual([]);
            const started = await hosted.actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, input, shared);
            if (!started.ok) throw new Error(JSON.stringify(started));
            const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
            const starter = { requester: { accountId: 'colleague' }, persona: { sessionId } };
            const control = { surface: 'rpc' as const, authority: 'present_user' as const,
                rpcSessionAuthorization: { kind: 'session.write' as const, sessionId } };
            try {
                await vi.waitFor(() => {
                    const state = hosted.bridge.get(runId);
                    expect(state, JSON.stringify(state?.error))
                        .toMatchObject({ status: 'running', resumeHandle: { kind: 'provider_session.v1' } });
                }, { timeout: 30_000 });
                expect(signIns).toEqual(['owner-session-sign-in']);
                expect.soft(hosted.bridge.getPublic(runId)?.requestedConfiguration?.reasoningEffort).toBe('high');
                expect.soft(hosted.bridge.get(runId)?.launch?.actionRequestAttributionV1).toMatchObject(starter);
                expect.soft(hosted.bridge.getPublic(runId)).toMatchObject({ startedByAccountId: 'colleague' });
                await expect(hosted.actions.execute('execution.run.stop', { sessionId, runId }, {
                    ...control, rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
                })).resolves.toMatchObject({ ok: true });
                await hosted.bridge.waitForTerminal(runId);
                // The Session has switched to the owner's other sign-in. This retained Run must keep its own.
                sessionOptions.parentConnectedServices = bindings('owner-other-sign-in');
                const reopened = await fixture.restartRunHost();
                hosted = admittedRunActions({ ...fixture, bridge: reopened });
                expect(await reopened.getForRequest(runId, sessionId, fixture.requesterWorkAttributionV1, { scopedWorkProof: undefined })).toMatchObject({
                    admittedAccountId: fixture.requesterWorkAttributionV1.accountId,
                    launch: { actionRequestAttributionV1: starter, connectedServicesSelection: bindings('owner-session-sign-in') },
                });
                await expect(reopened.ensure(runId, { resume: true })).resolves.toEqual({ ok: true });
                await vi.waitFor(() => expect(signIns).toEqual(['owner-session-sign-in', 'owner-session-sign-in']));
                expect(reopened.getPublic(runId)).toMatchObject({ startedByAccountId: 'colleague', requestedConfiguration: { reasoningEffort: 'high' } });
                expect(reopened.get(runId)?.admittedAccountId).toBe(fixture.requesterWorkAttributionV1.accountId);
                expect(reopened.get(runId)?.requesterWorkAttributionV1?.accountId).not.toBe('colleague');
                await expect(hosted.actions.execute('execution.run.stop', { sessionId, runId }, { ...control, runtimeAccountId: 'colleague' }))
                    .resolves.toMatchObject({ ok: true });
            } finally {
                await hosted.bridge.stop(runId);
            }
        } } satisfies Parameters<typeof withAdmittedSessionRun>[0];
    await withAdmittedSessionRun(sessionOptions);
});

it.each([
    { sessionPermissionMode: 'yolo' as const, sentPermissionMode: 'workspace_write' as const, expectedPermissionMode: 'workspace_write' as const },
    { sessionPermissionMode: 'yolo' as const, sentPermissionMode: 'read_only' as const, expectedPermissionMode: 'read_only' as const },
    { sessionPermissionMode: 'read-only' as const, sentPermissionMode: 'workspace_write' as const, expectedPermissionMode: 'read_only' as const },
    { sessionPermissionMode: 'default' as const, sentPermissionMode: 'workspace_write' as const, expectedPermissionMode: 'default' as const },
    { sessionPermissionMode: 'safe-yolo' as const, sentPermissionMode: 'yolo' as const, expectedPermissionMode: null },
] as const)('uses the narrower Session permission for a shared delegate start (%s)', { timeout: 75_000 }, async ({ sessionPermissionMode, sentPermissionMode, expectedPermissionMode }) => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, parentPermissionMode: sessionPermissionMode,
        parentModel: { modelId: 'session-model' }, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { actions, bridge } = admittedRunActions(fixture);
        const { sessionId } = fixture.session;
        const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
            sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
            instructions: 'Use the Session permission.', permissionMode: sentPermissionMode,
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        }, { surface: 'rpc', authority: 'present_user', admittedSessionRunStarter: {
            sessionId, accountId: 'colleague', useSessionSelection: true,
        } });
        if (expectedPermissionMode === null) {
            expect(started).toMatchObject({ ok: false, errorCode: 'execution_run_selection_mismatch' });
            return;
        }
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        try {
            expect(bridge.getPublic(runId)).toMatchObject({ permissionMode: expectedPermissionMode });
        } finally {
            await bridge.stop(runId);
        }
    } });
});

it('keeps the colleague’s caller authority and enforces the token grant on the inherited Run selection', { timeout: 75_000 }, async () => {
    const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
    const actionsSettingsV1 = setActionAudiencePolicy(normalizeActionsSettingsV1({ v: 1 }), actionId, 'agent', 'ask_first');
    await withAdmittedSessionRun({ directOwner: true, resume: true,
        parentPermissionMode: 'default', parentModel: { modelId: 'session-model' }, run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const { actions, bridge } = admittedRunActions(fixture, actionsSettingsV1);
            const { sessionId } = fixture.session;
            const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: 'colleague-draft' };
            const input = {
                sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                instructions: 'Inspect the Session changes.', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', launchOrigin,
            };
            const localActionContext = {
                admittedSessionRunStarter: { sessionId, accountId: 'colleague', useSessionSelection: true as const },
            };
            const sessionActionOrigin = { v: 1 as const,
                caller: { kind: 'session' as const, sessionId: 'colleague-source-session', starterDepth: 0, turnDepth: 1 },
                sourceTurnId: 'colleague-turn', requestId: 'colleague-action', callerPermissionMode: 'read_only' as const,
            };
            const runIds: string[] = [];
            const recordStart = (result: Awaited<ReturnType<typeof actions.execute>>) => {
                if (!result.ok) return undefined;
                const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
                runIds.push(runId);
                return runId;
            };
            try {
                const press = await actions.execute(actionId, input, buildActionExecutorContextForRpc({
                    actionId, defaultSessionId: sessionId, callerAuthority: 'present_user', localActionContext,
                }));
                const pressedRunId = recordStart(press);
                expect.soft(press).toMatchObject({ ok: true });
                if (pressedRunId) {
                    expect.soft(bridge.get(pressedRunId)?.launch?.launchOrigin).toEqual(launchOrigin);
                    await bridge.stop(pressedRunId);
                }

                const ownerAgent = await actions.execute(actionId, { ...input, launchOrigin: undefined, permissionMode: 'read_only' },
                    buildActionExecutorContextForRpc({ actionId, defaultSessionId: sessionId, sessionActionOrigin: {
                        ...sessionActionOrigin, caller: { ...sessionActionOrigin.caller, sessionId },
                    } }));
                recordStart(ownerAgent);
                expect.soft(ownerAgent, JSON.stringify(ownerAgent)).toMatchObject({ ok: false });
                const colleagueAgent = await actions.execute(actionId, input, buildActionExecutorContextForRpc({
                    actionId, defaultSessionId: sessionId, sessionActionOrigin, localActionContext,
                }));
                recordStart(colleagueAgent);
                expect.soft(colleagueAgent).toMatchObject(ownerAgent.ok ? { ok: false } : { ok: false, errorCode: ownerAgent.errorCode });

                const tokenStart = (modelId: string, permissionModes: ('default' | 'read-only')[]) =>
                    actions.execute(actionId, input, buildActionExecutorContextForRpc({
                        actionId, defaultSessionId: sessionId, callerAuthority: 'account_automation', localActionContext,
                        callerInputConstraints: { models: [{ agentTargetKey: 'agent:test.c42.attribution/agent',
                            providerConnectionId: null, modelId }], permissionModes },
                    }));
                await expect.soft(tokenStart('other-model', ['default'])).resolves.toMatchObject({ ok: false, errorCode: 'model_not_granted' });
                await expect.soft(tokenStart('session-model', ['read-only'])).resolves.toMatchObject({ ok: false, errorCode: 'permission_mode_not_granted' });
                const token = await tokenStart('session-model', ['default']);
                const tokenRunId = recordStart(token);
                expect.soft(token).toMatchObject({ ok: true });
                if (tokenRunId) expect.soft(bridge.get(tokenRunId)?.launch?.launchOrigin).not.toEqual(launchOrigin);
            } finally {
                for (const runId of runIds) await bridge.stop(runId);
            }
        },
    });
});

describe('present-user attached Run admission', () => {
    it.each([false, true])('retains the authenticated caller with narrowed permissions %s', async narrowed => {
        await withAdmittedSessionRun({ parentRuntime: true, run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const raw = await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
                sessionId: fixture.session.sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                instructions: 'Inspect the captured changes.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null,
            }, { verifiedPeerAuthority: 'present_user', localActionContext: {
                surface: 'rpc', authority: 'present_user',
                ...(narrowed ? { callerPermissionMode: 'read_only', agentStartWorkspaceWrites: 'deny' } as const : {}),
            } });
            expect(raw, JSON.stringify(raw)).toMatchObject({ runId: expect.any(String) });
            const started = ExecutionRunStartResponseSchema.parse(raw);
            try {
                await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
                expect(native.opens).toMatchObject([{ sessionId: fixture.session.sessionId,
                    configuration: { permissionIntent: { value: 'read-only' } } }]);
                native.complete();
                await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: started.runId },
                    { verifiedPeerAuthority: 'present_user' });
                const result = ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: started.runId }, { verifiedPeerAuthority: 'present_user' }));
                expect(result.run).toMatchObject({ status: 'succeeded', permissionMode: 'read_only' });
                // Its report wakes the Session in the Session's own mode for the owner, and within any limit the caller had.
                expect((await readRetainedExecutionRunRecord(started.runId))?.state.launch?.workPermissionAuthority)
                    .toEqual({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: narrowed ? 'read-only' : 'yolo' });
            } finally {
                await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: started.runId },
                    { verifiedPeerAuthority: 'present_user' });
            }
        } });
    });
});

it.each(['authenticatedAccount', 'authenticatedMachine'] as const)(
    'settles a starter’s first and later %s Pending messages with the kept Run permission', { timeout: 75_000 }, async issuer => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true,
        verifiedRunPendingSender: issuer, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const sessionId = fixture.session.sessionId;
        const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
        const launchOrigin = { kind: 'session' as const, sessionId, draftCorrelationId: 'owner-draft' };
        const rawStart = await actions.execute('execution.run.start', {
            sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
            permissionMode: 'workspace_write', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
            launchOrigin,
            modelSelection: null, connectedServices: null,
        }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, executionRunLaunchOrigin: launchOrigin,
            rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
        if (!rawStart.ok) throw new Error(JSON.stringify(rawStart));
        const started = ExecutionRunStartResponseSchema.parse(rawStart.result);
        try {
            for (const localId of ['first', 'later']) {
                await enqueuePersonMessage(fixture, started.runId, localId);
                await vi.waitFor(() => expect(native.inputs.at(-1)).toMatchObject({ inputIds: [localId],
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' } }));
                await vi.waitFor(async () => {
                    const status = await fixture.session.readDurableProviderInputAcceptanceV1(localId, started.runId);
                    expect(status, `Durable provider acceptance for ${localId}`).toBe('accepted');
                });
                native.complete(`Completed ${localId}`);
                await vi.waitFor(() => expect(bridge.getPublic(started.runId))
                    .toMatchObject({ status: 'running', turnInFlight: false }));
            }
            expect(native.inputs).toHaveLength(2);
        } finally {
            await bridge.stop(started.runId);
        }
    } });
});

it.each([
    { sender: 'unverified owner', modes: ['read-only'], models: null, refused: 'permission_mode_not_granted' },
    { sender: 'unverified owner', modes: null, models: [{ agentTargetKey: 'agent:other:agent', providerConnectionId: null, modelId: 'other-model' }], refused: 'model_not_granted' },
    { sender: 'unverified owner', modes: ['read-only', 'safe-yolo'], models: null, refused: null },
    // Sharing never limits models, so a collaborator's receipt names a token's; its modes may be what sharing allows.
    { sender: 'shared editor', modes: ['read-only'], models: [{ agentTargetKey: 'agent:test.c42.attribution/agent', providerConnectionId: null, modelId: 'other-model' }], refused: 'model_not_granted' },
    { sender: 'shared editor', modes: ['read-only'], models: null, refused: null },
    { sender: 'shared editor', modes: ['read-only'], models: [{ agentTargetKey: 'agent:test.c42.attribution/agent', providerConnectionId: null, modelId: 'granted-model' }], refused: null },
    { sender: 'shared editor', modes: NON_BYPASSING_SESSION_PERMISSION_MODES, models: null, refused: null },
] as const)('takes a message with limits (%j) only within them, and keeps the Run open', { timeout: 75_000 }, async limits => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, runPendingSender: limits.sender,
        runPendingLimits: { models: limits.models && [...limits.models], permissionModes: limits.modes && [...limits.modes] },
        run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
            const sessionId = fixture.session.sessionId;
            const launchOrigin = { kind: 'session' as const, sessionId, draftCorrelationId: 'owner-draft' };
            const modelId = limits.sender === 'shared editor' && limits.models ? 'granted-model' : undefined;
            const result = await actions.execute('execution.run.start', {
                sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                permissionMode: 'workspace_write', retentionPolicy: 'resumable', runClass: 'long_lived',
                ioMode: 'streaming', launchOrigin, modelSelection: null, connectedServices: null,
                ...(modelId ? { modelId } : {}),
            }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, executionRunLaunchOrigin: launchOrigin,
                rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
            if (!result.ok) throw new Error(JSON.stringify(result));
            const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
            // A wait for a message ends when the message is refused, whether it began before or after that.
            const waitForInput = async () => await actions.execute('execution.run.get', { sessionId, runId, waitForInputId: 'limited-input' }, {
                surface: 'rpc', authority: 'present_user', runtimeAccountId, rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
            const waiting = limits.refused ? waitForInput() : null;
            try {
                if (modelId) expect(bridge.getPublic(runId)?.requestedConfiguration).toMatchObject({ modelId });
                await enqueuePersonMessage(fixture, runId, 'limited-input');
                if (limits.refused) {
                    const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${sessionId}/execution-runs/${runId}/pending`;
                    await vi.waitFor(async () => expect(await (await fetch(pendingUrl, {
                        headers: { authorization: `Bearer ${fixture.credentials.token}` } })).json()).toMatchObject({ pending: [
                        { localId: 'limited-input', deliveryStatus: { status: 'blocked', runtimeIssueV1: { code: limits.refused } } }] }), { timeout: 30_000 });
                    expect(native.inputs).toEqual([]);
                    for (const wait of [waiting, waitForInput()]) {
                        const ended = await Promise.race([wait, new Promise(resolve => setTimeout(() => resolve('still waiting'), 5_000))]);
                        expect(ended, JSON.stringify(ended)).toMatchObject({ ok: false, errorCode: limits.refused });
                    }
                } else {
                    await vi.waitFor(() => expect(native.inputs).toMatchObject([{ inputIds: ['limited-input'] }]), { timeout: 30_000 });
                    native.complete('Done');
                }
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
                // What the Run reports back works in the Session, whose own mode is Full access, within these limits.
                if (!limits.refused) await vi.waitFor(async () => expect(limits.modes)
                    .toContain((await readRetainedExecutionRunRecord(runId))?.state.launch?.workPermissionAuthority?.admittedPermissionCeiling));
            } finally {
                await bridge.stop(runId);
            }
        } });
});

it.each(['shared editor', 'unverified owner', 'plugin caller'] as const)(
    'settles a non-starter (%s) at the current Session ceiling on a person-started Run',
    { timeout: 75_000 },
    async sender => {
        await withAdmittedSessionRun({
            parentRuntime: true, directOwner: true, resume: true, runPendingSender: sender,
            parentMetadata: { permissionMode: 'plan', permissionModeUpdatedAt: 1 },
            run: async fixture => {
                const native = createNativeSessionBoundary();
                fixture.nativeOpen.mockImplementation(native.open);
                const sessionId = fixture.session.sessionId;
                const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
                const launchOrigin = { kind: 'session' as const, sessionId, draftCorrelationId: 'owner-draft' };
                const result = await actions.execute('execution.run.start', {
                    sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                    permissionMode: 'workspace_write', retentionPolicy: 'resumable', runClass: 'long_lived',
                    ioMode: 'streaming', launchOrigin, modelSelection: null, connectedServices: null,
                }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, executionRunLaunchOrigin: launchOrigin,
                    rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
                if (!result.ok) throw new Error(JSON.stringify(result));
                const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
                try {
                    const localId = 'non-starter-input';
                    expect(bridge.getPublic(runId)).toMatchObject({ permissionMode: 'workspace_write' });
                    await enqueuePersonMessage(fixture, runId, localId, sender === 'plugin caller'
                        ? { v: 1, producer: 'pluginSession', caller: { kind: 'plugin',
                            pluginId: fixture.agentIdentity.pluginId, contributionLocalId: fixture.agentIdentity.localId }, permission: {} }
                        : undefined);
                    await vi.waitFor(() => expect(native.inputs).toEqual([
                        expect.objectContaining({ inputIds: [localId],
                            causalPermissionAuthority: expect.objectContaining({
                                kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'plan',
                            }) }),
                    ]), { timeout: 30_000 });
                    await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(localId, runId))
                        .toBe('accepted'));
                    native.complete('Completed the non-starter’s input');
                    await vi.waitFor(() => expect(bridge.getPublic(runId))
                        .toMatchObject({ status: 'running', turnInFlight: false }));
                } finally {
                    await bridge.stop(runId);
                }
            },
        });
    },
);

it('keeps the outside source for a Run’s own instructions and drops it for a collaborator’s message', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, runPendingSender: 'shared editor', run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { actions, bridge, context, runtimeAccountId } = admittedRunActions(fixture);
        const sessionId = fixture.session.sessionId;
        const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
        const admitted = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } as const;
        const outside = { ...admitted, sourceAuthority: { kind: 'mediatedExternal', mediatorPluginId: fixture.agentIdentity.pluginId,
            sourceRef: 'conversation-1', sourceRevisionOrEpoch: '1', admittedPermissionCeiling: 'read-only', remoteApprovalMaxScope: 'request' } } as const;
        const started = await actions.execute('execution.run.start', {
            sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Answer the chat.',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
            modelSelection: null, connectedServices: null,
        }, { surface: 'agent', authority: 'account_automation', runtimeAccountId, actionCaller: caller, callerPermissionMode: 'read-only',
            defaultSessionId: sessionId, defaultSessionMachineId: context.machineId, causalPermissionAuthority: outside,
            agentStartContext: { caller, baseline: { machineId: context.machineId, directory: context.cwd },
                ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' } });
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        const turn = async (localId: string, authority: typeof admitted | typeof outside) => {
            await vi.waitFor(() => expect(native.inputs.at(-1)).toMatchObject({ inputIds: [localId] }), { timeout: 30_000 });
            expect(native.inputs.at(-1)?.causalPermissionAuthority).toEqual(authority);
            await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(localId, runId)).toBe('accepted'));
            native.complete(`Completed ${localId}`);
            await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
            await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.launch?.workPermissionAuthority).toEqual(authority));
        };
        try {
            await turn(resolveExecutionRunInitialInputLocalId(runId), outside);
            // An API message names the same producer as the host's own input.
            await enqueuePersonMessage(fixture, runId, 'collaborator',
                { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: { requestedPermissionCeiling: 'read-only' } });
            await turn('collaborator', admitted);
        } finally {
            await bridge.stop(runId);
        }
    } });
});

it('keeps the Session ceiling for a person’s Pending input to an agent-started Run', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        parentMetadata: { permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1 },
        run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const sessionId = fixture.session.sessionId;
            const { actions, bridge, context, runtimeAccountId } = admittedRunActions(fixture);
            const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
            const rawStart = await actions.execute('execution.run.start', {
                sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                instructions: 'Agent launch', permissionMode: 'workspace_write', retentionPolicy: 'resumable',
                runClass: 'long_lived', ioMode: 'streaming', modelSelection: null, connectedServices: null,
            }, { surface: 'agent', authority: 'account_automation', runtimeAccountId, actionCaller: caller,
                callerPermissionMode: 'safe-yolo', defaultSessionId: sessionId,
                defaultSessionMachineId: context.machineId,
                agentStartContext: { caller, baseline: { machineId: context.machineId, directory: context.cwd },
                    ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' } });
            if (!rawStart.ok) throw new Error(JSON.stringify(rawStart));
            const { runId } = ExecutionRunStartResponseSchema.parse(rawStart.result);
            try {
                const initialId = resolveExecutionRunInitialInputLocalId(runId);
                await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
                expect(native.inputs[0]).toMatchObject({ inputIds: [initialId],
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' } });
                await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(initialId, runId))
                    .toBe('accepted'));
                native.complete('Completed the agent’s initial input');
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
                    status: 'running', turnInFlight: false, permissionMode: 'workspace_write',
                }));
                await fixture.session.updateMetadata(metadata => ({ ...metadata, permissionMode: 'default', permissionModeUpdatedAt: Date.now() }));
                await enqueuePersonMessage(fixture, runId, 'person-follow-up');
                await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
                expect(native.inputs[1]).toMatchObject({ inputIds: ['person-follow-up'],
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
                await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1('person-follow-up', runId))
                    .toBe('accepted'));
                expect(native.inputs).toHaveLength(2);
                native.complete('Completed the person’s follow-up');
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
            } finally {
                await bridge.stop(runId);
            }
        },
    });
});

it('starts a kept Run at once while Home does not answer reads of it', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { actions, bridge, runtimeAccountId } = admittedRunActions(fixture);
        const unanswered: string[] = [];
        const home = vi.spyOn(sessionRpcTransport, 'callSessionRpc').mockImplementation(async request => {
            unanswered.push(request.method);
            return await new Promise(() => {});
        });
        const started = await actions.execute('execution.run.start', {
            sessionId: fixture.session.sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
            instructions: 'Begin.', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'streaming', modelSelection: null, connectedServices: null,
        }, { surface: 'rpc', authority: 'present_user', runtimeAccountId, defaultSessionId: fixture.session.sessionId });
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        try {
            await vi.waitFor(() => expect({ messages: native.inputs.length, unanswered }).toEqual({ messages: 1, unanswered: [] }), { timeout: 15_000 });
        } finally {
            home.mockRestore();
            await bridge.stop(runId);
        }
    } });
});

it.each([
    { end: 'Stop', turn: 'working' }, { end: 'Stop', turn: 'finished' },
    { end: 'daemon end', turn: 'working' }, { end: 'daemon end', turn: 'finished' },
] as const)('ends a kept Run while Home has not confirmed its message ($end, turn $turn)', { timeout: 75_000 }, async ({ end, turn }) => {
    const transcript: unknown[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true,
        verifiedRunPendingSender: 'authenticatedAccount', observeLiveTranscript: () => {},
        observeTranscriptObservation: row => transcript.push(row), run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
        await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(
            resolveExecutionRunInitialInputLocalId(runId), runId)).toBe('accepted'));
        native.complete('Answer Home has confirmed.');
        await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));

        // Home takes the next message but never says whether it stored the Agent's acceptance.
        vi.spyOn(fixture.session, 'readDurableProviderInputAcceptanceV1').mockResolvedValue('unknown');
        await enqueuePersonMessage(fixture, runId, 'unconfirmed');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
        if (turn === 'finished') native.complete('Answer behind the unconfirmed message.');
        else native.emit({ kind: 'message-delta', text: 'Answer behind the unconfirmed message.' });

        const ended = end === 'Stop' ? bridge.stop(runId) : bridge.dispose();
        const outcome = await Promise.race([ended.then(() => 'ended'),
            new Promise(resolve => { setTimeout(resolve, 10_000, 'still waiting for Home'); })]);
        expect(outcome).toBe('ended');
        if (end === 'daemon end') {
            expect(bridge.getPublic(runId)).toMatchObject({
                status: 'failed', error: { code: 'execution_run_host_lost' },
            });
        } else {
            expect(bridge.getPublic(runId)).toMatchObject({ status: 'cancelled' });
        }
        expect(JSON.stringify(transcript)).toContain('Answer Home has confirmed.');
        expect(JSON.stringify(transcript)).not.toContain('Answer behind the unconfirmed message.');
    } });
});

it.each(['request_response', 'streaming'] as const)(
    'writes each answer of a kept Run into its conversation once (%s)', { timeout: 75_000 }, async ioMode => {
    const transcript: unknown[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        observeLiveTranscript: () => {}, observeTranscriptObservation: row => transcript.push(row), run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const { runId, sidechainId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode });
        const rowsWith = (text: string) => new Set(transcript.map(row => row as { localId?: string; sidechainId?: string })
            .filter(row => row.sidechainId === sidechainId && JSON.stringify(row).includes(text)).map(row => row.localId)).size;
        const written = () => [rowsWith('The first answer.'), rowsWith('The second answer.')];

        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
        native.complete('The first answer.');
        await vi.waitFor(() => expect(written()).toEqual([1, 0]));
        await enqueuePersonMessage(fixture, runId, 'second-question');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
        native.complete('The second answer.');
        await vi.waitFor(() => expect(written()).toEqual([1, 1]));

        await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
        expect(written()).toEqual([1, 1]);
    } });
});

it('stops a kept Run when Home confirms its first message only after Stop was pressed', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const homeAnswers = Promise.withResolvers<void>();
        const read = fixture.session.readDurableProviderInputAcceptanceV1.bind(fixture.session);
        vi.spyOn(fixture.session, 'readDurableProviderInputAcceptanceV1').mockImplementation(async (...args) => {
            await homeAnswers.promise;
            return await read(...args);
        });
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
        const stopping = bridge.stop(runId);
        homeAnswers.resolve();
        await expect(stopping).resolves.toMatchObject({ ok: true, status: 'cancelled' });
    } });
});

it('stops a one-shot Run while Home has not confirmed a message added to it', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, verifiedRunPendingSender: 'authenticatedAccount', run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
        vi.spyOn(fixture.session, 'readDurableProviderInputAcceptanceV1').mockResolvedValue('unknown');
        await enqueuePersonMessage(fixture, runId, 'unconfirmed');
        native.complete(JSON.stringify({ summary: 'First draft.', deliverables: [] }));
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
        const outcome = await Promise.race([bridge.stop(runId),
            new Promise(resolve => { setTimeout(resolve, 10_000, 'still waiting for Home'); })]);
        expect(outcome).toMatchObject({ ok: true, status: 'cancelled' });
    } });
});

it('keeps what the Agent wrote for a confirmed message when the person stops the Run', { timeout: 75_000 }, async () => {
    const transcript: unknown[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, observeLiveTranscript: () => {},
        observeTranscriptObservation: row => transcript.push(row), run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
        await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(
            resolveExecutionRunInitialInputLocalId(runId), runId)).toBe('accepted'));
        native.emit({ kind: 'message-delta', text: 'Half of the answer.' });
        await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
        await vi.waitFor(() => expect(JSON.stringify(transcript)).toContain('Half of the answer.'));
    } });
});

it.each([
    { end: 'Stop', run: 'kept' }, { end: 'daemon end', run: 'kept' }, { end: 'Stop', run: 'one-shot' },
] as const)('ends a $run Run once its finished answer is stored here, and Home still gets it once ($end)', { timeout: 75_000 }, async ({ end, run }) => {
    const transcript: unknown[] = [];
    const homeAnswers = Promise.withResolvers<void>();
    let homeIsSilent = false;
    const answer = run === 'kept' ? 'Answer Home has not acknowledged.'
        : JSON.stringify({ summary: 'Answer Home has not acknowledged.', deliverables: [] });
    const answerRows = () => transcript.filter(row => JSON.stringify(row).includes('Answer Home has not acknowledged.')
        && !JSON.stringify(row).includes('tool-result'));
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, observeLiveTranscript: () => {},
        beforeTranscriptAck: async () => { if (homeIsSilent) await homeAnswers.promise; },
        observeTranscriptObservation: row => transcript.push(row), run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const { bridge } = admittedRunActions(fixture);
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            ioMode: 'streaming', ...(run === 'kept' ? { retentionPolicy: 'resumable', runClass: 'long_lived' }
                : { retentionPolicy: 'ephemeral', runClass: 'bounded' }) });
        try {
            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
            if (run === 'kept') await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(
                resolveExecutionRunInitialInputLocalId(runId), runId)).toBe('accepted'));
            homeIsSilent = true;
            native.complete(answer);
            await vi.waitFor(() => expect(answerRows()).not.toEqual([]), { timeout: 15_000 });

            const ended = end === 'Stop' ? bridge.stop(runId) : bridge.dispose();
            const outcome = await Promise.race([ended.then(() => 'ended'),
                new Promise(resolve => { setTimeout(resolve, 10_000, 'still waiting for Home'); })]);
            expect(outcome).toBe('ended');
            // A daemon that ends normally leaves an answered Run available for the next one.
            if (end === 'daemon end') expect(bridge.getPublic(runId)?.status).toBe('running');
            else expect(bridge.getPublic(runId)?.status).not.toBe('running');
            expect(bridge.getPublic(runId)?.error).toBeUndefined();

            homeAnswers.resolve();
            if (run === 'kept') {
                // The end of the turn is stored behind the answer. It tells a waiting sender that the reply is not linked.
                await vi.waitFor(() => expect(transcript).toContainEqual(expect.objectContaining({
                    localId: expect.stringMatching(/:task_complete$/) })), { timeout: 15_000 });
                expect(JSON.stringify(transcript.find(row => /:task_complete"/.test(JSON.stringify(row)))))
                    .toContain('happierExecutionRunReplyRefusalsV1');
            }
            expect(new Set(answerRows().map(row => (row as { localId?: string }).localId)).size).toBe(1);
        } finally { homeAnswers.resolve(); }
    } });
});

it.each([
    { end: 'Stop', turn: 'working', silent: SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1 },
    { end: 'Stop', turn: 'working', silent: SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1 },
    { end: 'Stop', turn: 'finished', silent: SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1 },
    { end: 'daemon end', turn: 'finished', silent: SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1 },
] as const)('ends a kept Run while Home does not answer $silent ($end, turn $turn)', { timeout: 75_000 }, async ({ end, turn, silent }) => {
    const transcript: unknown[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true, observeLiveTranscript: () => {},
        observeTranscriptObservation: row => transcript.push(row),
        registerHomeRoutes: home => {
            home.get('/v2/sessions/:id/messages/reply-capability', async () => ({ v: 1, protocolVersions: [1] }));
        }, run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const homeAnswers = Promise.withResolvers<void>();
        let asked = 0;
        // Home keeps the connection and answers everything else.
        const send = Socket.prototype.emitWithAck;
        const wire = vi.spyOn(Socket.prototype, 'emitWithAck').mockImplementation(async function (this: Socket, event, ...args) {
            if (event === silent) { asked += 1; await homeAnswers.promise; }
            return await send.call(this, event, ...args);
        });
        const { bridge } = admittedRunActions(fixture);
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
        try {
            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
            await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(
                resolveExecutionRunInitialInputLocalId(runId), runId)).toBe('accepted'));
            if (turn === 'finished') {
                native.complete('Finished answer.');
                await vi.waitFor(() => expect(asked).toBe(1), { timeout: 15_000 });
            } else native.emit({ kind: 'message-delta', text: 'Half of the answer.' });

            const ended = end === 'Stop' ? bridge.stop(runId) : bridge.dispose();
            const outcome = await Promise.race([ended.then(() => 'ended'),
                new Promise(resolve => { setTimeout(resolve, 10_000, 'still waiting for Home'); })]);
            expect(outcome).toBe('ended');
            if (end === 'daemon end') expect(bridge.getPublic(runId)?.status).toBe('running');
            else expect(bridge.getPublic(runId)?.status).not.toBe('running');
            // Home was asked, also when the Run no longer waits for its answer.
            await vi.waitFor(() => expect(asked).toBe(1));
            if (turn === 'finished') {
                const terminalRows = () => transcript.filter(row => String(Reflect.get(row as object, 'localId')).endsWith(':task_complete'));
                await vi.waitFor(() => expect(terminalRows()).toHaveLength(1), { timeout: 15_000 });
                expect(JSON.stringify(terminalRows())).toContain('"error":"unavailable"');
                // Home finishes the call after the Run ended: the sender was told once, and stays told once.
                homeAnswers.resolve();
                await Promise.all(wire.mock.results.map(call => call.value));
                await new Promise(resolve => { setTimeout(resolve, 500); });
                expect(terminalRows()).toHaveLength(1);
            }
        } finally { homeAnswers.resolve(); wire.mockRestore(); }
    } });
});

it.each(['daemon end', 'Stop', 'Stop after an answered message', 'Stop during the next answer'] as const)('keeps the answer of a one-task Run when Home went silent just before it ($0)', { timeout: 75_000 }, async end => {
    const transcript: unknown[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, observeLiveTranscript: () => {},
        verifiedRunPendingSender: 'authenticatedAccount',
        observeTranscriptObservation: row => transcript.push(row), run: async fixture => {
        const native = createNativeSessionBoundary();
        const { bridge } = admittedRunActions(fixture);
        fixture.nativeOpen.mockImplementation(native.open);
        const homeAnswers = Promise.withResolvers<void>();
        let homeIsSilent = false;
        let holdFollowUpAcceptance = false;
        const unanswered: string[] = [];
        // The connection stays open and nothing is refused; Home only stops answering.
        const send = Socket.prototype.emitWithAck;
        const wire = vi.spyOn(Socket.prototype, 'emitWithAck').mockImplementation(async function (this: Socket, event, ...args) {
            if (homeIsSilent || (holdFollowUpAcceptance && event === SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2)) {
                unanswered.push(event);
                await homeAnswers.promise;
            }
            return await send.call(this, event, ...args);
        });
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming' });
        try {
            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
            const incomplete = end === 'Stop during the next answer';
            if (end === 'Stop after an answered message' || incomplete) {
                // Keep Home's acknowledgement pending after the Agent takes the follow-up.
                holdFollowUpAcceptance = true;
                await enqueuePersonMessage(fixture, runId, 'one more thing');
                native.complete(JSON.stringify({ summary: 'First answer.', deliverables: [] }));
                await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
                await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.current?.state).toBe('active'));
                await vi.waitFor(() => expect(unanswered).toContain(SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2));
            }
            homeIsSilent = true;
            const answer = incomplete ? 'Half of the next answer.' : 'Finished while Home was silent.';
            if (incomplete) native.emit({ kind: 'message-delta', text: answer });
            else native.complete(JSON.stringify({ summary: answer, deliverables: [] }));
            if (holdFollowUpAcceptance && !incomplete) {
                await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last?.state).toBe('completed'));
            } else if (!incomplete) {
                await vi.waitFor(() => expect(unanswered).not.toEqual([]), { timeout: 15_000 });
            }
            expect(bridge.getPublic(runId)?.status).toBe('running');

            const ended = end === 'daemon end' ? bridge.dispose() : bridge.stop(runId);
            const outcome = await Promise.race([ended.then(() => 'ended'),
                new Promise(resolve => { setTimeout(resolve, 10_000, 'still waiting for Home'); })]);
            expect({ outcome, unanswered }).toMatchObject({ outcome: 'ended' });
            const status = incomplete ? 'cancelled' : 'succeeded';
            expect(bridge.getPublic(runId)?.status).toBe(status);
            expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
                status, summary: incomplete ? 'Cancelled' : answer,
                ...(incomplete ? { inputTurns: { last: { state: 'cancelled', result: { kind: 'text', value: answer } } } } : {}),
            });

            homeIsSilent = false;
            holdFollowUpAcceptance = false;
            homeAnswers.resolve();
            await vi.waitFor(() => expect(transcript.filter(row => JSON.stringify(row).includes('tool-result'))).toHaveLength(1), { timeout: 15_000 });
            if (!incomplete) {
                await vi.waitFor(() => expect(JSON.stringify(transcript)).toContain(answer), { timeout: 15_000 });
                expect(JSON.stringify(transcript)).not.toContain('Cancelled');
            }
        } finally { homeIsSilent = false; holdFollowUpAcceptance = false; homeAnswers.resolve(); wire.mockRestore(); }
    } });
});

it.each(['nothing waits', 'a message waits'] as const)('ends a one-task Run by its finished answer when its host was killed while Home was silent ($0)', { timeout: 75_000 }, async waiting => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, verifiedRunPendingSender: 'authenticatedAccount', run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const homeAnswers = Promise.withResolvers<void>();
        let homeIsSilent = false;
        const send = Socket.prototype.emitWithAck;
        const wire = vi.spyOn(Socket.prototype, 'emitWithAck').mockImplementation(async function (this: Socket, event, ...args) {
            if (homeIsSilent) await homeAnswers.promise;
            return await send.call(this, event, ...args);
        });
        const { bridge } = admittedRunActions(fixture);
        // The process is this test's own; only its supervision is told that the host is gone.
        const findAfterHostWasKilled = () => reconcileRetainedExecutionRunRecord(runId, { nowMs: Date.now(), isPidAlive: () => false });
        const { runId } = await fixture.start({ instructions: 'Begin.', intent: 'delegate', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming' });
        try {
            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
            homeIsSilent = true;
            if (waiting === 'a message waits') await enqueuePersonMessage(fixture, runId, 'one more thing');
            native.complete(JSON.stringify({ summary: 'Finished while Home was silent.', deliverables: [] }));
            await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
                status: 'running', finishedAtMs: expect.any(Number) }), { timeout: 15_000 });
            if (waiting === 'nothing waits') {
                const found = await findAfterHostWasKilled();
                expect(found).toMatchObject({ state: { status: 'succeeded', summary: 'Finished while Home was silent.',
                    latestToolResult: { status: 'succeeded', summary: 'Finished while Home was silent.' } } });
                expect((found as { state: object }).state).not.toHaveProperty('error');
                return;
            }
            // The Run itself still runs, for its marker and for everybody who looks at it.
            expect((await readExecutionRunMarker(runId))?.status).toBe('running');
            expect(await readExecutionRunMarker(runId)).not.toHaveProperty('finishedAtMs');
            expect(bridge.getPublic(runId)?.status).toBe('running');
            expect(bridge.getPublic(runId)).not.toHaveProperty('finishedAtMs');
            homeIsSilent = false;
            homeAnswers.resolve();
            // The message is still taken, and from then on the first answer is no longer what the Run ends with.
            await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 30_000 });
            await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.finishedAtMs).toBeUndefined());
            // A restarted daemon sweeps the markers and then gives the Run its accounts back.
            expect(await gcExecutionRunMarkers({ nowMs: Date.now() + 365 * 24 * 60 * 60 * 1_000, terminalTtlMs: 0,
                isPidAlive: () => true, isPidSafeHappyProcess: async () => true })).toEqual({ removedRunIds: [] });
            const registration = { v: 1 as const, runKey: runId, agentId: 'codex', materializationKey: runId,
                activationId: '11111111-1111-4111-8111-111111111111',
                connectedServicesBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex':
                    { source: 'connected' as const, selection: 'profile' as const, profileId: 'team' } } },
                connectedServiceSelectionsEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([
                    { kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'team' }]) },
                sessionDirectory: '/workspace', materializedRoot: `/managed/materialized/${runId}/codex` };
            const marker = (await readExecutionRunMarker(runId))!;
            const adopt = vi.fn(async () => true);
            await expect(reattestRunningExecutionRunConnectedServices({ runId, runnerPid: process.pid, registration, adopt,
                proveRunnerLive: () => true, markers: [{ ...marker, executionRunConnectedServicesCleanupReceiptV1: {
                    v: 1, activationId: registration.activationId, runKey: runId, agentId: registration.agentId } }],
            })).resolves.toBe(true);
            expect(adopt).toHaveBeenCalledOnce();
            expect(await findAfterHostWasKilled()).toMatchObject({ state: { status: 'failed', error: { code: 'execution_run_host_lost' } } });
        } finally { homeIsSilent = false; homeAnswers.resolve(); wire.mockRestore(); }
    } });
});
