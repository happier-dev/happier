import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignInForTests, createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createUiAccountAction } from './accountActionDeps';
import { createAnsweredMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WorkflowInvocationGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';
import { admitPresentUserConfirmationV1 } from '../../../../../../packages/protocol/src/actions/executor/approvalReview';
import { bindPresentUserActionConfirmation } from './presentUserConfirmation';
import { createNotificationConfigurationAction } from './notificationConfigurationAction';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ExternalActionRequesterInvocationV1Schema, projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountActionAdmissionHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { openExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';

installApprovalCommonModuleMocks();

async function captureTransportAccount(signal?: AbortSignal, mode: 'plain' | 'e2ee' = 'plain') {
    const serverId = 'srv_private_transport';
    const serverUrl = 'https://private-transport.example.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    await upsertServerProfile({ serverUrl, name: 'Private transport Home' });
    await setServerProfileIdentityForUrl(serverUrl, serverId);
    const credentials = mode === 'e2ee' ? { token, secret: encodeBase64(new Uint8Array(32).fill(42), 'base64url') } : { token };
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials)).toBe(true);
    const account = await captureLazyActionAccountContext(serverId, signal);
    onTestFinished(() => account.dispose());
    return account;
}

describe('private Account Action origination', () => {
    it.each(['plain', 'e2ee'] as const)('sends the %s prepared Workflow placement to the selected preset controller', async mode => {
        const account = await captureTransportAccount(undefined, mode);
        const homeId = account.serverIdentityId!;
        const actionId = 'workflow.run.start';
        const originalMachine = createPlainMachineRowFixture({ id: '17780aad-01a1-484e-bb7c-9bbf59ff1cc0', accountId: account.accountId });
        const key = installationKeyPairFixture(new Uint8Array(32).fill(22));
        const installationMlDsa65PublicKey = encodeBase64(key.publicKey, 'base64url');
        const controller = { machineId: 'e10ef316-5987-4f22-b0a0-d50cf9d5fe59', installationId: 'preset-installation' };
        const preset = createPlainManagedMachinePresetFixture({ id: 'lima-preset', homeId, revision: 4,
            name: 'Lima preset', owner: { kind: 'account', accountId: account.accountId }, controller,
            launch: { provider: { pluginId: 'test.compute', localId: 'lima' }, schemaVersion: 1, name: 'Lima', choices: {} } });
        const project = { machineId: originalMachine.id, directory: '/project', workspaceRefId: 'source-workspace',
            sessionPlacement: { kind: 'preset' as const, homeId, presetId: preset.id } };
        const input = { runId: '6aa62f83-8691-4487-be86-b4a6426228bf',
            source: { kind: 'saved' as const, definitionId: 'placement-workflow', revision: { headerVersion: 1, bodyVersion: 1 } } };
        const selectedTarget = { kind: 'machine' as const, machineId: controller.machineId,
            project: { machineId: controller.machineId, directory: project.directory, sessionPlacement: project.sessionPlacement } };
        const requestId = 'placement-action-request';
        let admitted: unknown;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(account.credentials));
            }
            if (path === '/v1/auth/ping' || path === '/health') return Response.json({});
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                id => id === originalMachine.id ? { ...originalMachine, installationMlDsa65PublicKey } : null);
            if (path === managedMachineActionEndpointPathV1('machines.managed.get')) {
                expect(JSON.parse(String(init?.body))).toEqual({ homeId, creationRequestId: input.runId });
                return Response.json({ code: 'managed_not_found' }, { status: 404 });
            }
            if (path === machinePresetActionEndpointPathV1('machines.presets.get')) return Response.json({ kind: 'found', preset });
            if (path === MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1) return Response.json({ kind: 'resolved', controller,
                controllerAccess: { installationMlDsa65PublicKey, custodian: { accountId: account.accountId } } });
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (path.endsWith('/execution-authorization')) {
                expect(request.envelope.v).toBe(mode === 'plain' ? 1 : 2);
                expect(request.envelope.target).toEqual(selectedTarget);
                if (request.envelope.v === 1) admitted = request.envelope;
                else {
                    expect(request.envelope).not.toHaveProperty('workflowPreparation');
                    const { encryption } = await account.resolveAccountEncryption();
                    admitted = openExternalActionRequestV2({ envelope: request.envelope,
                        binding: { serverIdentityId: homeId, accountId: account.accountId, authentication: { kind: 'account', tokenEpoch: 1 },
                            actionId, requestId, target: selectedTarget },
                        material: { type: 'dataKey', machineKey: encryption!.getContentPrivateKey() },
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                }
                const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId);
                return Response.json(refusal.payload, { status: refusal.statusCode });
            }
            throw new Error(`Unexpected request ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const outcome = await createUiAccountAction({ account })({ actionId, input, context: { serverId: account.serverId,
            runtimeAccountId: account.accountId, externalActionTarget: { kind: 'machine', machineId: originalMachine.id, project },
            actionRequestId: requestId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
        expect(outcome).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(admitted).toMatchObject({ input,
            workflowPreparation: { project, acquisition: { controller,
                selection: { kind: 'preset', id: preset.id, homeId, revision: preset.revision } } } });
    });

    it.each(['owner', 'unknown', 'other_account', 'other_home'] as const)('preserves only qualified host requester attribution (%s)', async scenario => {
        const account = await captureTransportAccount();
        const cause = { requestRef: 'original-user-input',
            requester: scenario === 'unknown' ? null : { accountId: scenario === 'other_account' ? 'other-person' : account.accountId,
                serverId: scenario === 'other_home' ? 'srv_other_home' : account.serverIdentityId! },
            persona: { serverId: account.serverIdentityId!, sessionId: 'original-session' }, origin: null };
        const projected = projectExternalActionRequesterInvocationV1({ actionId: 'session.message.send', account,
            target: { kind: 'machine', machineId: 'original-machine' },
            context: { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
                runtimeAccountId: account.accountId, serverId: account.serverId, serverIdentityId: account.serverIdentityId!,
                actionRequestAttributionV1: cause } });
        if (scenario === 'other_account' || scenario === 'other_home') expect(projected).toBeNull();
        else expect(projected).toMatchObject({ actionRequestAttributionV1: cause });
    });
    it.each(['installed', 'different'] as const)('replays a signed daemon Artifact with the %s signer through the real relay', async signer => {
        const account = await captureTransportAccount();
        const serverIdentityId = account.serverIdentityId!;
        const actionId = 'notifications.webhooks.test';
        const input = { channelId: 'configured-channel' };
        const requestId = 'signed-notification-request';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(37));
        const signingKey = signer === 'installed' ? installation : installationKeyPairFixture(new Uint8Array(32).fill(38));
        const machine = { ...createPlainMachineRowFixture({ id: 'signed-review-machine', accountId: account.accountId }),
            installationId: 'signed-review-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null };
        const target = { kind: 'machine' as const, machineId: machine.id };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-notification-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
            accountId: account.accountId, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId,
            machineId: machine.id, installationId: machine.installationId, custodianAccountId: account.accountId,
            accountEncryptionMode: 'plain', actionId, requestId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
        } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => account.accountId, encryptionMode: 'plain' });
        const initialState = storage.getState();
        const visible = createAnsweredMachineFixture({ id: machine.id, activeAt: Date.now(), access: machine.access });
        storage.setState({ machines: { [machine.id]: visible }, machineListByServerId: { [account.serverId]: [visible] },
            machineListStatusByServerId: { [account.serverId]: 'idle' } });
        onTestFinished(() => storage.setState(initialState, true));
        let accepted = 0;
        let deferred = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            const artifactResponse = artifacts.handle(path, init);
            if (artifactResponse) return await artifactResponse;
            if (path === '/v1/auth/ping' || path === '/health') return Response.json({});
            const admission = createPlainAccountActionAdmissionHttpResponse(path);
            if (admission) return admission;
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === `/v1/machines/${machine.id}`) return Response.json({ machine: { ...machine, kind: 'persistent' } });
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                id => id === machine.id ? machine : null);
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (request.envelope.v !== 1) throw new Error('Expected plain Account invocation');
            if (path.endsWith('/execution-authorization')) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
                ...authorization, binding: { ...authorization.binding, requestId: request.envelope.requestId,
                    target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
            }));
            expect(path).toBe(`/v1/actions/${actionId}`);
            const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
            if (!opened?.invocation) throw new Error('Expected private invocation');
            expect(opened.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
            const admitted = admitPresentUserConfirmationV1(actionId, request.envelope.input, {
                surface: opened.invocation.surface, authority: opened.invocation.authority, actionCaller: opened.invocation.caller,
                presentUserConfirmation: opened.invocation.presentUserConfirmation,
                serverId: account.serverId, serverIdentityId, runtimeAccountId: account.accountId,
                actionRequestId: request.envelope.requestId, externalActionTarget: request.envelope.target,
                externalActionExecutionAuthorization: request.executionAuthorization,
            });
            if (admitted) accepted++; else deferred++;
            return Response.json({ v: 1, actionId, requestId: request.envelope.requestId, execution: admitted
                ? { ok: true, result: { status: 'delivered' } }
                : { ok: false, errorCode: 'approval_request_conflict', error: 'approval_request_conflict' } });
        });
        onTestFinished(resetRuntimeFetch);
        const artifactId = 'signed-webhook-review';
        const producer = createActionExecutor(createActionExecutorBoundaryFixture({
            actionAutomations: createEmptyActionAutomationPortV1(account.accountId),
            approvalsCreate: async ({ request }) => {
                const response = await artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                    id: artifactId, header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                }) });
                expect(response?.ok).toBe(true);
                return { artifactId };
            },
        }));
        const requested = await producer.execute(actionId, input, { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId: account.serverId, serverIdentityId, runtimeAccountId: account.accountId,
            actionRequestId: requestId, defaultSessionId: null, defaultSessionMachineId: machine.id,
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
                actionId: args.actionId, input: args.input, target: args.target, privateKey: signingKey.secretKey }),
        });
        expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!));
        expect(original.executionOriginV1.externalActionExecutionAuthorization).toEqual(authorization);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' },
            { surface: 'ui', serverId: account.serverId });
        if (signer === 'installed') {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'delivered' } } } });
            expect({ accepted, deferred }).toEqual({ accepted: 1, deferred: 0 });
        } else {
            expect({ accepted, deferred }).toEqual({ accepted: 0, deferred: 0 });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } });
        }
        const retained = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!));
        expect(retained.status, JSON.stringify(retained.execution)).toBe(signer === 'installed' ? 'executed' : 'failed');
        expect(retained.executionOriginV1).toEqual(original.executionOriginV1);
    });
    it.each([
        { placement: 'explicit', review: 'native' }, { placement: 'automatic', review: 'native' },
        { placement: 'explicit', review: 'native-dialog' }, { placement: 'automatic', review: 'native-dialog' },
    ] as const)('carries the admitted $review review through the real relay ($placement placement)', async ({ placement, review }) => {
        const account = await captureTransportAccount();
        const serverIdentityId = account.serverIdentityId!;
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(13));
        const machine = { ...createPlainMachineRowFixture({ id: 'reviewed-machine', accountId: account.accountId }),
            installationId: 'reviewed-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
        const initialState = storage.getState();
        const visible = createAnsweredMachineFixture({ id: machine.id, activeAt: Date.now(), access: machine.access });
        storage.setState({ machines: { [machine.id]: visible }, machineListByServerId: { [account.serverId]: [visible] },
            machineListStatusByServerId: { [account.serverId]: 'idle' } });
        onTestFinished(() => storage.setState(initialState, true));
        const actionId = 'notifications.webhooks.test';
        const input = { channelId: 'configured-channel' };
        let accepted = 0;
        let deferred = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/auth/ping' || path === '/health') return Response.json({});
            const admission = createPlainAccountActionAdmissionHttpResponse(path);
            if (admission) return admission;
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                id => id === machine.id ? machine : null);
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (request.envelope.v !== 1) throw new Error('Expected plain Account invocation');
            if (path.endsWith('/execution-authorization')) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'reviewed-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: { accountId: account.accountId, authentication: { kind: 'account', tokenEpoch: 1 },
                    serverIdentityId, machineId: machine.id, installationId: machine.installationId, custodianAccountId: account.accountId,
                    accountEncryptionMode: 'plain', actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
            }));
            expect(path).toBe(`/v1/actions/${actionId}`);
            // HTTP is the boundary. Decode the real private carrier and exercise
            // the receiving review owner; no internal admission helper is mocked.
            const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
            if (!opened?.invocation) throw new Error('Expected private invocation');
            const admitted = admitPresentUserConfirmationV1(actionId, request.envelope.input, {
                surface: opened.invocation.surface, authority: opened.invocation.authority, actionCaller: opened.invocation.caller,
                presentUserConfirmation: opened.invocation.presentUserConfirmation,
                serverId: account.serverId, serverIdentityId, runtimeAccountId: account.accountId,
                actionRequestId: request.envelope.requestId, externalActionTarget: request.envelope.target,
                externalActionExecutionAuthorization: request.executionAuthorization,
            });
            if (admitted) accepted++; else deferred++;
            return Response.json({ v: 1, actionId, requestId: request.envelope.requestId, execution: { ok: true,
                result: admitted ? { status: 'delivered' } : { kind: 'approval_request_created', artifactId: 'remote-review', actionId } } });
        });
        onTestFinished(resetRuntimeFetch);
        const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
            [actionId]: { approvalRequiredSurfaces: ['ui'] },
        } });
        const presentUserActionConfirmation = vi.fn(async () => true);
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            notificationConfigurationAction: createNotificationConfigurationAction(account),
            readActionsSettings: () => settings,
            // The person's native dialog is the system boundary; policy and relay admission stay real.
            presentUserActionConfirmation,
        }));
        const context = bindPresentUserActionConfirmation(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: account.serverId,
            serverIdentityId, runtimeAccountId: account.accountId, actionRequestId: 'reviewed-diagnostic',
            defaultSessionId: null,
            ...(placement === 'explicit' ? { externalActionTarget: { kind: 'machine' as const, machineId: machine.id } } : {}),
        });
        if (review === 'native') {
            expect(await execute.execute(actionId, input, context)).toEqual({ ok: true, result: { status: 'delivered' } });
        } else {
            expect(await execute.execute(actionId, input, { ...context, presentUserConfirmation: undefined }))
                .toEqual({ ok: true, result: { status: 'delivered' } });
        }
        expect(presentUserActionConfirmation).toHaveBeenCalledTimes(review === 'native-dialog' ? 1 : 0);
        expect({ accepted, deferred }).toEqual({ accepted: 1, deferred: 0 });
        // Automation has no native review: preserve the pending approval rather
        // than claiming a network outage or pretending the test was delivered.
        expect(await createNotificationConfigurationAction(account)({ actionId, input, context: {
            ...context, presentUserConfirmation: undefined, surface: 'agent', authority: 'account_automation',
        } })).toEqual({ kind: 'approval_request_created', artifactId: 'remote-review', actionId });
        expect({ accepted, deferred }).toEqual({ accepted: 1, deferred: 1 });
    });
    it.each([
        { workspaceWrites: 'deny' as const },
        { workspaceWrites: 'deny' as const, agentStartWorkspaceWrites: 'allow' as const },
        { workspaceWrites: 'allow' as const, agentStartWorkspaceWrites: 'deny' as const },
    ])('preserves bounded Account provenance and the stricter workspace policy %#', async workspacePolicy => {
        const { createUiAccountActionTransport } = await import('./accountActionTransport');
        const caller = { kind: 'plugin' as const, pluginId: 'happier.triage', contributionLocalId: 'sessions/run-configured-v1',
            occurrenceId: '["@happier-dev/plugins-triage","happier.triage","0.0.0"]' };
        const mountedCaller = { ...caller, pluginVersion: '0.0.0', contributionQualifiedId: 'happier.triage/sessions/run-configured-v1',
            originSurface: 'ui' as const, initiatingCaller: { kind: 'host' as const } };
        const input = { message: 'Review requested' };
        const account = await captureTransportAccount();
        const execute = createUiAccountActionTransport({ account,
            resolveFallbackMachineId: () => 'machine', transport: async request => {
                expect(request.invocation).toEqual({ caller, surface: 'plugin', authority: 'account_automation',
                    callerPermissionMode: 'read-only', callerInputConstraints: { models: null, permissionModes: ['read-only'] }, workspaceWrites: 'deny' });
                expect(request.payload).toEqual(input);
                return { ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } };
            } });
        expect(await execute({ actionId: 'notifications.notify_me', input, context: { serverId: account.serverId, runtimeAccountId: account.accountId,
            surface: 'plugin', authority: 'account_automation', actionCaller: mountedCaller, callerPermissionMode: 'read-only',
            callerInputConstraints: { models: null, permissionModes: ['read-only'] }, ...workspacePolicy } }))
            .toEqual({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    });
    // GUARDS 16:27: the confirmed requester disclosure goes only on the mint; the strict private invocation keeps
    // the rest of the confirmation, reviewDigest included, for the receiving owner's separate review.
    it('sends a confirmed Workflow start\'s requester disclosure to the mint only, never inside the private invocation', async () => {
        const { createUiAccountActionTransport } = await import('./accountActionTransport');
        const account = await captureTransportAccount();
        const input = { runId: '66666666-6666-4666-8666-666666666666', source: { kind: 'inline', definition: { version: 1, blocks: [] } } };
        const requesterDisclosure = { custodianAccountId: 'alice', effectiveAccessClass: 'full' } as const;
        const reviewDigest = 'r'.repeat(43);
        const target = { kind: 'machine' as const, machineId: 'alice-machine' };
        let sent: Parameters<Parameters<typeof createUiAccountActionTransport>[0]['transport']>[0] | undefined;
        const execute = createUiAccountActionTransport({ account, resolveFallbackMachineId: () => 'alice-machine',
            transport: async request => { sent = request; return { ok: true, result: {} }; } });
        await execute({ actionId: 'workflow.run.start', input, context: { serverId: account.serverId, runtimeAccountId: account.accountId,
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'confirmed-start', externalActionTarget: target,
            presentUserConfirmation: { actionId: 'workflow.run.start', inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', input),
                reviewDigest, requestId: 'confirmed-start', accountId: account.accountId, serverId: account.serverIdentityId!, target,
                requesterDisclosure } } });
        const invocation = ExternalActionRequesterInvocationV1Schema.parse(sent?.invocation);
        expect(invocation.presentUserConfirmation).toMatchObject({ reviewDigest });
        expect(invocation.presentUserConfirmation).not.toHaveProperty('requesterDisclosure');
        expect(sent?.workflowRequesterDisclosure).toEqual(requesterDisclosure);
    });
    it.each(['session.message.send', 'action.spec.get'] as const)('settles a late %s receipt under the real Account policy', async actionId => {
        const { createUiAccountActionTransport } = await import('./accountActionTransport');
        const presentation = new AbortController();
        const account = await captureTransportAccount(presentation.signal);
        const receipt = { acknowledged: true };
        const execute = createUiAccountActionTransport({ account, resolveFallbackMachineId: () => 'machine',
            transport: async () => { presentation.abort(); return receipt; } });
        const result = await execute({ actionId, input: {}, context: { serverId: account.serverId, runtimeAccountId: account.accountId,
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal: presentation.signal } });
        expect(result).toEqual(actionId === 'session.message.send' ? receipt
            : { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' });
    });
    it('preserves the bound Home admission refusal through the real UI Account relay', async () => {
        const account = await captureTransportAccount();
        if (!account.serverIdentityId) throw new Error('Expected captured Home identity');
        const serverIdentityId = account.serverIdentityId;
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(11));
        const machine = { ...createPlainMachineRowFixture({ id: 'e8ba6137-c57d-49cb-a517-91498c91de02', accountId: account.accountId }),
            installationId: 'installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
        const actionId = 'workflow.run.invocations.get';
        const input = { runId: 'f132a063-1031-4a7c-8c92-01d0fa231203', invocationId: '34141d15-4f5e-4315-bf1b-ddfaa6ccd42c' };
        const nativeResult = WorkflowInvocationGetResultV1Schema.parse({ invocation: {
            index: createWorkflowInvocationIndexFixture({ id: input.invocationId, runId: input.runId }),
            progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'step-2', scope: [] },
                blockKind: 'step', attempt: '0', logicalInvocationRecordId: input.invocationId }, parentRevision: 1,
        } });
        const invocation = { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const };
        const http = createWorkflowActionHttpTransport({ accountId: () => account.accountId,
            fixtureResponse: async () => { throw new Error('Unexpected Workflow storage request'); } });
        let responseKind: 'admitted' | 'refused' | 'unauthenticated' | 'misbound' | 'malformed' = 'admitted';
        let actionRequests = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            const admission = createPlainAccountActionAdmissionHttpResponse(path);
            if (admission) return admission;
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                id => id === machine.id ? machine : null);
            if (!path.startsWith('/v1/actions/')) return http.fetch(url, init);
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            expect(request.envelope.v === 1 ? request.envelope.input : null).toEqual(input);
            if (path.endsWith('/execution-authorization')) {
                if (responseKind !== 'admitted') {
                    const refusal = projectExternalActionHttpError(responseKind === 'unauthenticated' ? 'invalid_token' : 'target_unavailable',
                        responseKind === 'misbound' ? 'another-request' : request.envelope.requestId);
                    return Response.json(responseKind === 'malformed' ? { ...refusal.payload, privateDiagnostic: 'not-public' } : refusal.payload,
                        { status: refusal.statusCode });
                }
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                    accountId: account.accountId, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId,
                    machineId: machine.id, installationId: machine.installationId, custodianAccountId: account.accountId,
                    accountEncryptionMode: 'plain', actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                } }));
            }
            expect(path).toBe(`/v1/actions/${actionId}`);
            expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true }))
                .toEqual({ credentials: { token: account.credentials.token }, invocation, provenRequest: expect.any(Object) });
            actionRequests += 1;
            return Response.json({ v: 1, actionId, requestId: request.envelope.requestId, execution: { ok: true, result: nativeResult } });
        });
        onTestFinished(resetRuntimeFetch);
        const execute = createUiAccountAction({ account });
        const call = () => execute({ actionId, input, context: { serverId: account.serverId, runtimeAccountId: account.accountId,
            externalActionTarget: { kind: 'machine', machineId: machine.id }, actionRequestId: 'workflow-read',
            surface: invocation.surface, actionCaller: invocation.caller, authority: invocation.authority } });
        expect(await call()).toEqual(nativeResult);
        responseKind = 'refused';
        expect(await call()).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
            requestId: 'workflow-read', effectAttempted: false });
        for (const kind of ['misbound', 'malformed'] as const) {
            responseKind = kind;
            expect(await call()).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        }
        expect(actionRequests).toBe(1);
        const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
        // The relay returns untyped transport output; admit it through the canonical Workflow result contracts.
        const frontDoor = createFrontDoorActionExecute(undefined, { workflowAction: async args => {
            const relayed = await execute(args);
            const failure = WorkflowActionFailureV1Schema.safeParse(relayed);
            return failure.success ? failure.data : WorkflowInvocationGetResultV1Schema.parse(relayed);
        } });
        const frontDoorCall = () => frontDoor(actionId, input, { surface: 'ui', serverId: account.serverId,
            expectedAccountId: account.accountId, externalActionTarget: { kind: 'machine', machineId: machine.id } });
        responseKind = 'admitted';
        expect(await frontDoorCall()).toEqual({ ok: true, result: nativeResult });
        responseKind = 'misbound';
        expect(await frontDoorCall()).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        // A refused bearer retires the Account's sign-in, so the call says the sign-in ended and sends nothing.
        responseKind = 'unauthenticated';
        await expect(call()).rejects.toMatchObject({ code: 'not_authenticated' });
        expect(actionRequests).toBe(2);
    });

    it.each(['requester', 'foreign-custodian'])('retains bounded Plugin provenance at %s custody', async custodianAccountId => {
        const serverId = `srv_private_${custodianAccountId}`;
        const serverUrl = `https://private-${custodianAccountId}.example.test`;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Private Action Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, { token })).toBe(true);
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const invocation = { caller: { kind: 'plugin' as const, pluginId: 'happier.test', contributionLocalId: 'switch', occurrenceId: 'occurrence' },
            surface: 'plugin' as const, authority: 'account_automation' as const, callerPermissionMode: 'read-only' as const,
            callerInputConstraints: { models: null, permissionModes: ['read-only' as const] }, workspaceWrites: 'deny' as const,
            defaultSessionId: 'invoking-session' };
        const input = { sessionId: 'source', expectedCurrentAgentId: 'claude', selection: { v: 1, agentId: 'codex' },
            input: { localId: 'retained', text: 'Expanded prompt', meta: { displayText: 'Attachment' } } };
        const machine = { ...createPlainMachineRowFixture({ id: 'machine', accountId: custodianAccountId }), active: false, accessClass: 'full' as const,
            installationId: 'installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            access: { custodian: { accountId: custodianAccountId, displayName: custodianAccountId },
                role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } };
        let admitted = false;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            expect(new URL(String(url)).origin).toBe(serverUrl);
            const admission = createPlainAccountActionAdmissionHttpResponse(path);
            if (admission) return admission;
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                id => id === machine.id ? machine : null);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, 'requester');
            if (otherComputerSignIn) return otherComputerSignIn;
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (request.envelope.v !== 1) throw new Error('Expected the keyless Plain Account envelope');
            expect(request.envelope.input).toEqual(input);
            expect(request.envelope.target).toEqual({ kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } });
            if (path.endsWith('/execution-authorization')) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'installation'), binding: { accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
                    serverIdentityId: serverId, machineId: 'machine', installationId: 'installation', custodianAccountId,
                    accountEncryptionMode: 'plain', actionId: 'session.agent.transition', requestId: request.envelope.requestId,
                    target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } }));
            expect(path).toBe('/v1/actions/session.agent.transition');
            expect(JSON.stringify(request)).not.toContain(token);
            expect(JSON.stringify(request)).not.toContain('callerPermissionMode');
            expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation', serverIdentityId: serverId,
                installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })).toEqual({
                // Another person's computer gets the sign-in made for it, never the person's own.
                credentials: { token: custodianAccountId === 'requester' ? token : createOtherComputerSignInTokenForTests('requester', 'machine') },
                invocation, provenRequest: expect.any(Object) });
            admitted = true;
            return Response.json({ v: 1, actionId: 'session.agent.transition', requestId: request.envelope.requestId,
                execution: { ok: true, result: { type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none' } } });
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => account.dispose());
        const result = await createUiAccountAction({ account })({ actionId: 'session.agent.transition', input: { ...input, optional: undefined }, context: {
            serverId, runtimeAccountId: account.accountId, externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } },
            actionRequestId: 'request', actionCaller: invocation.caller, surface: invocation.surface, authority: invocation.authority,
            callerPermissionMode: invocation.callerPermissionMode, callerInputConstraints: invocation.callerInputConstraints,
            workspaceWrites: invocation.workspaceWrites, defaultSessionId: invocation.defaultSessionId,
        } });
        expect(result).toEqual({ type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none' });
        expect(admitted).toBe(true);
    });

    it.each([
        {},
        { surface: 'ui', authority: 'present_user' },
        { surface: 'plugin', authority: 'present_user', actionCaller: { kind: 'plugin', pluginId: 'happier.test', contributionLocalId: 'switch' } },
        { surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, externalActionCredential: {
            accountId: 'requester', principalId: 'api-principal', credentialId: 'api-credential', grant: { v: 1 } } },
    ])('refuses absent or invalid origin before Account transport %#', async origin => {
        let issued = false;
        const { createUiAccountActionTransport } = await import('./accountActionTransport');
        const account = await captureTransportAccount();
        const execute = createUiAccountActionTransport({ account,
            resolveFallbackMachineId: () => 'machine', transport: async () => { issued = true; return { ok: true }; } });
        // Malformed host-private ingress is a boundary fixture, deliberately outside the valid context type.
        const context = { ...origin, serverId: account.serverId, runtimeAccountId: account.accountId } as ActionExecutorContext;
        expect(await execute({ actionId: 'session.agent.transition', input: {}, context }))
            .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(issued).toBe(false);
    });
});
