import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { expect, it } from 'vitest';

import { createActionExecutor, formatQualifiedPluginActionId, type ActionExecutorDeps } from '@happier-dev/protocol';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { StoredApprovalRequestSchema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '@/daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { createBrowserSidecarCdpControlAdapter } from '@/daemon/browser/sidecar/controlAdapter';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createPluginInvocationActionsService } from './actions';
import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';

it.each(['approve', 'reject', 'cancel', 'cancel during consent', 'Session ends during claim', 'foreign requester'] as const)('settles the original signed Browser capture (%s)', async decision => {
    const accountId = 'capture-owner';
    const requesterId = decision === 'foreign requester' ? 'other-person' : accountId;
    const serverId = 'capture-home';
    const sessionId = 'capture-session';
    const machineId = 'capture-machine';
    const pluginId = 'acme.capture';
    const localId = 'capture';
    const view = { browserSessionId: sessionId, viewId: 'preview' };
    const input = { kind: 'openView' as const, ...view, commandId: 'open-preview',
        platform: 'web' as const, focus: false, engineOverride: 'managed' as const, retireOnAbort: true as const,
        target: { kind: 'externalUrl' as const, targetId: 'preview', url: 'https://example.com' } };
    const root = { v: 1 as const, requestId: 'capture-root', target: { kind: 'session' as const, sessionId },
        input: { action: { pluginId, localId }, input: { sessionId } } };
    const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(19));
    // This is the authenticated Home boundary's authorization for the contributed root.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-capture', binding: {
        actionId: 'action.invoke', requestId: root.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(root),
        accountId: requesterId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: serverId, machineId, installationId: 'capture-installation', target: root.target,
        accountEncryptionMode: 'plain',
    } });
    const parent = new AbortController();
    const capture = new AbortController();
    let occurrenceCurrent = true;
    const canceled = Promise.withResolvers<void>();
    const coordinator = createBlockingApprovalCoordinator();
    const waiting = Promise.withResolvers<string>();
    let stored: ApprovalRequest | null = null;
    let notifyHomeChange: (() => void) | undefined;
    const closed = Promise.withResolvers<void>();
    let pageOpens = 0;
    const control = createBrowserSidecarCdpControlAdapter({
        browserSessionId: sessionId, sidecarId: 'capture-sidecar',
        transport: {
            async openPage() {
                const targetId = String(++pageOpens);
                return { targetId, sessionId: targetId };
            },
            async dispatchBrowserCommand({ method }) {
                if (method === 'Target.closeTarget') closed.resolve();
                return { success: true };
            },
            async dispatchPageCommand({ method, params }) {
                if (method === 'Page.getFrameTree') {
                    return { frameTree: { frame: { id: 'main', loaderId: 'capture-loader', url: input.target.url } } };
                }
                if (method === 'Runtime.evaluate' && params?.expression === 'document.readyState') {
                    return { result: { value: 'complete' } };
                }
                return {};
            },
            subscribeCdpEvents: () => () => undefined,
        },
    });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(control);
    const deps: ActionExecutorDeps = {
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(requesterId),
        // The Home Artifact transport and Chromium CDP are the only substituted boundaries.
        approvalsCreate: async ({ request }) => { stored = StoredApprovalRequestSchema.parse(request); return { artifactId: 'capture-review' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => {
            if (request.status === 'approved' && decision === 'cancel during consent') {
                capture.abort();
                await canceled.promise;
            }
            // The Home owns the transition table: a canceled request cannot be approved.
            const transition = stored ? decideApprovalRequestTransition(stored, request) : { ok: true as const };
            if (!transition.ok) return transition;
            stored = StoredApprovalRequestSchema.parse(request);
            if (request.status === 'canceled') canceled.resolve();
            if (request.status === 'executing' && decision === 'Session ends during claim') occurrenceCurrent = false;
            return { ok: true };
        },
        approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
        approvalsWaitForDecision: args => {
            const pending = coordinator.waitForDecision({
                ...args,
                readRequest: async () => stored,
                subscribeChanges: onChange => {
                    notifyHomeChange = onChange;
                    return { dispose() { notifyHomeChange = undefined; } };
                },
            });
            waiting.resolve(args.artifactId);
            return pending;
        },
        runtimeActionExecute: createBrowserDaemonRuntimeActionExecutor({
            control: createBrowserDaemonControlRoutes({ broker }), featureGate: { isEnabled: () => true, refresh: async () => {} },
        }),
    };
    const executor = createActionExecutor(deps);
    const receivedArtifacts: string[] = [];
    const app = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => {
            // Rejection can settle through Home invalidation. An approval needs
            // the authenticated decision delivered directly to the live waiter.
            if (request.status !== 'rejected') throw new Error('Inbox must forward an open approval to the originating daemon');
            stored = StoredApprovalRequestSchema.parse(request);
            notifyHomeChange?.();
            return { ok: true };
        },
        // The separate Inbox executor crosses its normal Home transport to
        // the actual daemon executor and cannot access the daemon's waiter.
        approvalRequestApprovedReplay: async ({ artifactId, decision, request }) => {
            expect(resolveApprovalExecutor(request)).toEqual({ kind: 'live_invocation', daemonMachineId: machineId });
            expect(request.status).toBe('open');
            receivedArtifacts.push(artifactId);
            return executor.execute('approval.request.decide', { artifactId, decision }, {
                surface: 'rpc', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
            });
        },
    });
    const { resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(pluginId, { machineId });
    const service = createPluginInvocationActionsService({
        seed: { plugin: { id: pluginId, version: '1.0.0' }, occurrenceId: 'capture-generation', surface: 'ui', signal: parent.signal,
            sourceCustody: { kind: 'development', registeredRootId: 'capture-plugin-root' },
            isOccurrenceCurrent: () => occurrenceCurrent && !parent.signal.aborted, resolveCurrentPluginMaterializationRef,
            actionRequestAttributionV1: materializeActionRequestAttributionV1({
                requestRef: root.requestId, requester: { serverId, accountId: requesterId },
                persona: { serverId, sessionId }, origin: null,
            }),
            contribution: { id: localId, qualifiedId: formatQualifiedPluginActionId({ pluginId, localId }) },
            session: { id: sessionId }, admittedRequesterAccountId: requesterId,
            approvalContext: { serverId, serverIdentityId: serverId, expectedAccountId: requesterId, runtimeAccountId: accountId,
                defaultSessionId: sessionId, defaultSessionMachineId: machineId, actionRequestId: root.requestId,
                externalActionTarget: root.target, externalActionExecutionAuthorization: authorization,
                signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ actionId: args.actionId, input: args.input,
                    target: args.target, authorizationToken: args.authorization.token, requesterConfirmation: args.requesterConfirmation,
                    privateKey: keyPair.secretKey }) },
        },
        actionExecutor: { execute: executor.execute, bindInvocation: (_signal, hostActionApprovalLifetime) =>
            createActionExecutor({ ...deps, hostActionApprovalLifetime }) },
        invokeContributedAction: async () => { throw new Error('Unexpected additional contributed invocation'); },
    });
    const original = service.execute('browser.view.open', input, { signal: capture.signal }).then(
        result => ({ result }), error => ({ error }),
    );
    try {
        const first = await Promise.race([waiting.promise.then(artifactId => ({ artifactId })), original]);
        if (decision === 'foreign requester') {
            expect(first).toMatchObject({ error: { code: 'approval_requester_unavailable' } });
            expect(stored).toBeNull();
            expect(pageOpens).toBe(0);
            return;
        }
        expect(first).toEqual({ artifactId: 'capture-review' });
        expect(stored).toMatchObject({ status: 'open', approval: { flow: 'blocking' }, executionOriginV1: {
            accountId, serverIdentityId: serverId, sessionId,
        } });
        expect(pageOpens).toBe(0);
        if (decision === 'cancel') capture.abort();
        else {
            const choice = decision === 'reject' ? 'reject' : 'approve';
            const approval = await app.execute('approval.request.decide', { artifactId: 'capture-review', decision: choice }, {
                surface: 'ui', authority: 'present_user', serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
            });
            if (decision === 'cancel during consent') {
                // The Home's transition owner refuses an Approve over the canceled request.
                expect(approval).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
            } else {
                expect(approval.ok, JSON.stringify(approval)).toBe(true);
            }
            if (choice === 'approve') expect(receivedArtifacts).toEqual(['capture-review']);
        }
        const outcome = await original;
        if (decision === 'approve') {
            expect(outcome).toMatchObject({ result: { status: 'dispatched' } });
            expect(pageOpens).toBe(1);
            expect(control.resolvePageHandle(view)).not.toBeNull();
            expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
        } else if (decision === 'Session ends during claim') {
            expect(outcome).toMatchObject({ error: { code: 'plugin_action_generation_retired' } });
            expect(pageOpens).toBe(0);
            expect(stored).toMatchObject({ status: 'failed',
                execution: { effectAttempted: false, errorCode: 'approval_origin_unavailable' } });
        } else {
            expect(outcome).toMatchObject({ error: {
                code: decision === 'reject' ? 'approval_rejected' : 'plugin_action_aborted',
            } });
            expect(pageOpens).toBe(0);
            expect(stored).toMatchObject({ status: decision === 'reject' ? 'rejected' : 'canceled' });
        }
        parent.abort();
        if (decision === 'approve') await closed.promise;
        expect(control.resolvePageHandle(view)).toBeNull();
    } finally {
        capture.abort();
        parent.abort();
        coordinator.dispose();
        control.dispose();
        await original;
    }
});
