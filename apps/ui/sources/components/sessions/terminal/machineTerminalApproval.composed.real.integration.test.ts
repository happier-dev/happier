import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';
import { type ApprovalRequest,
    ApprovalRequestSchema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { DaemonTerminalEnsureResponseSchema, DaemonTerminalListResponseV1Schema, DaemonTerminalCloseResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isApprovalExecutionOriginCurrentForAccountContext } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { inspectMachineTerminalMemberApproval } from './machineTerminalApproval';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { resolveSessionTerminalIdentity } from './sessionTerminalMode';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../../server/sources/storage/db';
import { inTx } from '../../../../../server/sources/storage/inTx';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { setEligibleMachineAccessGrantInTx } from '../../../../../server/sources/testkit/machineAccessGrant.testkit';
import { removeMachineAccessGrantInTx } from '../../../../../server/sources/app/machines/machineAccess';
import { registerMachineSessionRpcHandlers } from '../../../../../cli/src/api/machine/rpcHandlers.sessions';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { createCliActionDeps } from '../../../../../cli/src/session/actions/createCliActionDeps';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { createEphemeralRunnerRestrictedRpcAdmission } from '../../../../../cli/src/ephemeralRunner/restrictedTransportAdmission';
import { createForegroundPurposeOwnerFixture } from '../../../../../cli/src/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createActionPurposeBindingAdmission } from '../../../../../cli/src/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission';
import { materializeSessionConnectedAccountProcessEnvironment } from '../../../../../cli/src/daemon/connectedServices/materialize/processConnectedAccountEnvironment';
import { registerMachineTerminalRpcHandlers } from '../../../../../cli/src/api/machine/rpcHandlers.terminal';
import { createTerminalPtySessionManager } from '../../../../../cli/src/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '../../../../../cli/src/terminal/pty/config';
import type { PtyExitEvent, PtyProcess, PtyProvider } from '../../../../../cli/src/terminal/pty/provider';
import * as ptyOsBoundary from '../../../../../cli/src/terminal/pty/provider';
import * as processTreeOsBoundary from '../../../../../cli/src/processes/terminate/terminateProcessTree';
import * as processGroupOsBoundary from '@happier-dev/cli-common/process';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { Fastify as AppFastify } from '../../../../../server/sources/app/api/types';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { signMachineInstallationXWingKeyV1 } from '@happier-dev/protocol/machines/identity/installationXWingKeySignatureV1';
import { readOrCreateInstallationXWingSeed } from '../../../../../cli/src/daemon/identity/store';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ApiClient } from '../../../../../cli/src/api/api';
import { recordInstalledMachineKey } from '../../../../../cli/src/api/machine/installedMachineKey';
import { configuration } from '../../../../../cli/src/configuration';
import { writeStoredCredentialsForServerId, readStoredCredentialsForServerId } from '../../../../../cli/src/persistence';
import { createMachineContentCodec } from '../../../../../cli/src/api/machine/machineStoredContent';
import { createCliActionExecutorFromCredentials } from '../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { addServerProfile, refreshServerProfileHomeConnectionDescriptor } from '../../../../../cli/src/server/serverProfiles';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1,
    sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { getStorage } from '@/sync/domains/state/storage';
import { buildProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { buildProjectTerminalKey } from '@/components/projects/detail/projectTerminalScope';
import { EMPTY_TERMINAL_WORKSPACE } from './sessionTerminalWorkspace';
import { dispatchSessionTerminalWorkspaceCommand } from './sessionTerminalWorkspaceRuntime';
import type { VerifiedEphemeralSessionRunnerPrincipal } from '@happier-dev/protocol/ephemeralRunner/principal';
import type { ApiMachineClient, ApiMachineClientLifecycleDependencies } from '../../../../../cli/src/api/apiMachine';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createRequesterSessionControlRuntimeFixture } from '../../../../../cli/src/daemon/testkit/requesterSessionControlRuntimeFixture';
import { createCurrentMachineExecutionOriginContextResolver } from '../../../../../cli/src/api/machine/resolveCurrentMachineExecutionOriginContext';
import { ConnectedServiceRuntimeRegistry } from '../../../../../cli/src/daemon/connectedServices/runtimeRegistry/registry';
import { enableSchemaValidation } from '../../../../../server/sources/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '../../../../../server/sources/app/api/utils/enableErrorHandlers';
import { enableAuthentication } from '../../../../../server/sources/app/api/utils/enableAuthentication';
import { enableMonitoring } from '../../../../../server/sources/app/api/utils/enableMonitoring';
import { enableOptionalStatics } from '../../../../../server/sources/app/api/utils/enableOptionalStatics';
import { registerAutomationActionIndexRoutes } from '../../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerAuthPingRoute } from '../../../../../server/sources/app/api/routes/auth/registerAuthPingRoute';
import { registerAccountApiTokenManagementRoutes } from '../../../../../server/sources/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { initializeServerIdentityCache } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { registerAccountSignInRoutes } from '../../../../../server/sources/app/api/routes/auth/registerAccountSignInRoutes';
import { registerRefreshCredentialRoute } from '../../../../../server/sources/app/api/routes/auth/registerRefreshCredentialRoute';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { kvRoutes } from '../../../../../server/sources/app/api/routes/kv/kvRoutes';
import { registerPluginAvailabilityRoutes } from '../../../../../server/sources/app/plugins/availability/routes';
import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { createFileHomeConnectionDescriptorContinuityStore } from '../../../../../server/sources/app/features/homeConnectionDescriptorContinuity';
import { registerExternalActionRoutes } from '../../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { startSocket } from '../../../../../server/sources/app/api/socket';
import { removeServerProfile } from '@/sync/domains/server/serverProfiles';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { Modal } from '@/modal';
import * as React from 'react';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { initializeSessionTerminalWorkspaceForScope } from './sessionTerminalWorkspaceRuntime';
import { readSessionTerminalWorkspace } from './sessionTerminalWorkspace';
import { useMachineTerminalActionAdmission } from '@/hooks/machine/useMachineTerminalActionAdmission';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import nacl from 'tweetnacl';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../../server/sources/testkit/accountEncryption';
import { readSessionTerminalWorkspaceForScope } from './sessionTerminalWorkspaceRuntime';
import { createProjectNativeIo } from '../../../../../cli/src/workspaces/projectSetup/projectNativeIo';
import { createProjectWorkerAdmission } from '../../../../../cli/src/workspaces/execution/projectWorkerAdmission';
import { createDaemonAdmissionDrain } from '../../../../../cli/src/daemon/lifecycle/admissionDrain';
import { machineTerminalList } from '@/sync/ops/machineTerminal';
import { ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { buildMachineTerminalSessionRequest } from '@/hooks/machine/machineTerminalSessionRequest';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { dispatchOriginalAccountAction } from '../../../../../cli/src/api/externalActionExecutionAuthorization';
import { router as expoRouter } from 'expo-router';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { createMachineRpcTerminalStreamCarrier } from '@/sync/domains/terminal/stream/carrier';
import { parseWorkspaceLayout, serializeWorkspaceLayout, workspaceLayoutScopeKey } from '@/components/appShell/workspace/workspacePersistence';
import { useRegisterSessionPaneDriver } from '@/components/sessions/panes/useRegisterSessionPaneDriver';
import { useSessionEmbeddedTerminalPaneModel } from './useSessionEmbeddedTerminalPaneModel';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { MetadataSchema } from '@happier-dev/session-core/state';

const navigationBoundary = vi.hoisted(() => ({ pathname: '/', params: {} as Record<string, string> }));
// Expo/native URL transport is the external boundary; pane ownership,
// persistence, destination routing and terminal admission remain real.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const navigate = (href: unknown) => {
        const url = new URL(String(href), 'http://r56-navigation.test');
        navigationBoundary.pathname = url.pathname;
        navigationBoundary.params = Object.fromEntries(url.searchParams);
    };
    return createExpoRouterMock({ pathname: () => navigationBoundary.pathname,
        params: () => navigationBoundary.params, router: { push: navigate, replace: navigate } }).module;
});

// Only the OS PTY process is replaced. The installed local RPC manager,
// registered terminal handlers, PTY manager, Action family and Artifact receipt stay real.

describe('Machine terminal approval receipt across Home aliases (real SQLite)', () => {
    let database: LightSqliteHarness;
    beforeAll(async () => {
        database = await createLightSqliteHarness({ tempDirPrefix: 'happier-r35-terminal-approval-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { if (database) await database.close(); });

    it.each(['browser-profile', 'portable-home', 'foreign-home', 'foreign-target'] as const)(
        'continues %s only for the original member and verified Home', async targetKind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = crypto.randomUUID();
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        await app.ready();
        const portableHome = `srv_r35_terminal_${owner.id}`;
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: `https://${owner.id}.r35-terminal-approval.test`, accountId: owner.id,
            currentAccount: true }],
            route: async request => {
                const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
                    headers: { 'x-test-user-id': request.accountId ?? '', 'x-happier-account-stored-content-protocol': '4' },
                    ...(request.body === undefined ? {} : { payload: request.body }) });
                return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            } });
        const home = homes.homes.home!;
        await setServerProfileIdentityForUrl(home.serverUrl, portableHome);
        const account = await captureLazyActionAccountContext(home.id);
        const creatorProfile = 'daemon-local-terminal-profile';
        const actionId = 'machines.terminal.open' as const;
        const member = { id: 'embedded', target: { kind: 'workspace_shell' as const } };
        const identity = resolveSessionTerminalIdentity({ sessionId: 'own-session',
            scopeId: createSessionPaneScopeId('own-session', home.id, 'original-pane'), terminal: member });
        const request = { terminalKey: identity.terminalKey, cwd: database.baseDir, sessionId: 'own-session' };
        const input = getActionSpec(actionId).inputSchema.parse({ ...request, machineId,
            serverId: targetKind === 'foreign-target' ? 'srv_foreign_terminal_home' : creatorProfile });
        // No reusable OS PTY fixture exists in the CLI testkit. Both the PTY
        // and process-tree adapters below are OS boundaries; no real PID is signaled.
        const processes = new Map<number, PtyProcess>();
        const spawn = vi.fn<PtyProvider['spawn']>(() => {
            const outputListeners = new Set<(data: Buffer | string) => void>();
            const exitListeners = new Set<(event: PtyExitEvent) => void>();
            const pid = 4321 + processes.size;
            const process = {
                pid, ownedProcessGroupId: pid,
                write: data => { for (const listener of outputListeners) listener(Buffer.from(data)); },
                resize: () => {},
                kill: () => { for (const listener of exitListeners) listener({ exitCode: 0 }); },
                onData: () => ({ dispose: () => {} }),
                onDataBytes: listener => {
                    outputListeners.add(listener);
                    return { dispose: () => { outputListeners.delete(listener); } };
                },
                onExit: listener => {
                    exitListeners.add(listener);
                    return { dispose: () => { exitListeners.delete(listener); } };
                },
            } satisfies PtyProcess;
            processes.set(pid, process);
            return process;
        });
        const env = { NODE_ENV: 'test' as const, HAPPIER_DAEMON_TERMINAL_ENABLED: '1', SHELL: '/bin/sh' };
        const terminals = createTerminalPtySessionManager({ ptyProvider: { spawn }, env, platform: 'linux',
            config: readDaemonTerminalPtyConfig(env).sessionManager,
            probeProcessGroup: () => 'absent',
            stopProcessTree: async root => {
                const process = processes.get(root.pid);
                if (!process) throw new Error('Unexpected OS process-tree target');
                process.kill();
            },
        });
        const installationId = 'installation';
        // The restricted Session receiver admits only calls the Home signed for this one Session.
        const admission = createEphemeralRunnerRestrictedRpcAdmission({ principal: { machineId, sessionId: 'own-session',
            activationId: 'activation', installationId, accountId: owner.id } as VerifiedEphemeralSessionRunnerPrincipal });
        const sessionAuthorization = { kind: 'session.write' as const, sessionId: 'own-session' };
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain',
            authorizeRequest: admission.authorizeRpc });
        const rpcContext = { callerAuthority: 'present_user' as const, machineAdmission: { actorAccountId: owner.id,
            custodianAccountId: owner.id, machineId, installationId, role: 'manage' as const, encryptionMode: 'plain' as const },
            verifyMachineAdmissionCurrent: async () => true };
        const invokeRunner = async (method: string, payload: unknown, options?: Parameters<RpcHandlerManager['invokeLocal']>[2]) => {
            const admitted = await admission.authorizeRpc({ method: `${machineId}:${method}`, params: payload, authorization: sessionAuthorization });
            if (!admitted.ok) return admitted;
            return await rpc.invokeLocal(method, payload, { ...options, rpcContext,
                admissionResult: { ...admitted, localSessionAuthorization: sessionAuthorization } });
        };
        // This focused producer contract uses the incumbent restricted Session
        // receiver; original shared-Account socket admission is a separate composed gate.
        const registration = registerMachineTerminalRpcHandlers({ rpcHandlerManager: rpc, deps: {
            serverId: creatorProfile, resolveHostHomeServerIdentityId: async () => portableHome, env, platform: 'linux', workingDirectory: database.baseDir,
            requiredSessionId: 'own-session', sessionManager: terminals,
        } });
        const cliDeps = createCliActionDeps({ token: account.credentials.token, sessionId: 'own-session', serverId: creatorProfile,
            // The running Session knows its own computer and folder; its approval settings are read through them.
            getCurrentSessionMetadata: () => ({ machineId, path: database.baseDir }),
            mode: 'plain', ctx: null, machineActionDirectTargetTransport: {
                machineId, invoke: invokeRunner,
            } });
        const policy = ActionsSettingsV1Schema.parse({ v: 1 });
        const producer = createActionExecutor({
            ...cliDeps,
            readActionsSettings: () => policy,
            approvalsCreate: async ({ request: approval }) => ({ artifactId: await account.createArtifact(
                buildApprovalRequestArtifactHeaderV1(approval), JSON.stringify(ApprovalRequestSchema.parse(approval))) }),
            approvalsGet: async ({ artifactId }) => {
                const artifact = await account.fetchArtifact(artifactId);
                return typeof artifact?.body === 'string' ? ApprovalRequestSchema.parse(JSON.parse(artifact.body)) : null;
            },
            approvalsUpdate: async ({ artifactId, request: approval }) => {
                await account.updateArtifact(artifactId, buildApprovalRequestArtifactHeaderV1(approval), JSON.stringify(approval));
                return { ok: true };
            },
            isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => {
                account.assertCurrent();
                return isApprovalExecutionOriginCurrentForAccountContext({ origin, accountServerId: account.serverId, accountId: account.accountId, reportStale });
            },
        });
        try {
            const proposed = await producer.execute(actionId, input, { surface: 'cli', authority: 'account_automation',
                serverId: creatorProfile, serverIdentityId: targetKind === 'foreign-home' ? 'srv_foreign_terminal_home' : portableHome,
                runtimeAccountId: owner.id, defaultSessionMachineId: machineId,
                actionRequestId: 'terminal-original-request', actionCaller: { kind: 'host' } });
            expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            if (!proposed.ok || !proposed.result || typeof proposed.result !== 'object' || !('artifactId' in proposed.result)
                || typeof proposed.result.artifactId !== 'string') throw new Error('Approval was not created');
            const pending = { artifactId: proposed.result.artifactId, actionId, scope: {
                serverId: targetKind === 'portable-home' ? portableHome : home.id, accountId: owner.id } };
            const original = await account.fetchArtifact(pending.artifactId);
            if (!original) throw new Error('Missing original Artifact');
            const inspected = inspectMachineTerminalMemberApproval({ artifact: original, pending, machineId, request });
            if (targetKind === 'foreign-home' || targetKind === 'foreign-target') {
                expect(inspected).toBeNull();
                const refused = await producer.execute('approval.request.decide',
                    { artifactId: pending.artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', serverId: creatorProfile });
                // Another Home's approval is refused before it is claimed, so the approval stays with its own Home.
                expect(refused, JSON.stringify(refused)).toMatchObject(targetKind === 'foreign-home'
                    ? { ok: false, errorCode: 'approval_stale', effectAttempted: false, details: { reason: 'home_changed' } }
                    : { ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'server_target_mismatch' } } });
                const kept = await account.fetchArtifact(pending.artifactId);
                if (typeof kept?.body !== 'string') throw new Error('Refused Artifact missing');
                expect(ApprovalRequestSchema.parse(JSON.parse(kept.body)).status).toBe(targetKind === 'foreign-home' ? 'approved' : 'failed');
                expect(spawn).not.toHaveBeenCalled();
                return;
            }
            expect(inspected, 'The original terminal member must admit its daemon-produced same-Home receipt').not.toBeNull();
            if (!inspected) throw new Error('Original terminal binding was refused');
            const settled: unknown[] = [];
            const continuation = createActionApprovalContinuation({ artifactId: pending.artifactId, actionId, scope: pending.scope,
                expectedInput: inspected.actionArgs, expectedRequestId: inspected.executionOriginV1.requestId,
                expectedExecutionOrigin: inspected.executionOriginV1, onSucceeded: value => { settled.push(value); },
                onFailed: code => { throw new Error(code); } });
            const decided = await producer.execute('approval.request.decide',
                { artifactId: pending.artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', serverId: creatorProfile });
            expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            const executed = await account.fetchArtifact(pending.artifactId);
            if (!executed || typeof executed.body !== 'string') throw new Error('Missing executed Artifact');
            const stored: ApprovalRequest = ApprovalRequestSchema.parse(JSON.parse(executed.body));
            // The finished receipt drops the input; the pane still has to recognise its terminal.
            expect(stored).toMatchObject({ actionArgs: null, executionOriginV1: { serverId: creatorProfile } });
            expect(inspectMachineTerminalMemberApproval({ artifact: executed, pending, machineId, request })).not.toBeNull();
            expect(await continuation.onExecuted(executed)).toBe('consumed');
            const receipt = DaemonTerminalEnsureResponseSchema.parse(stored.execution?.result);
            expect(receipt).toMatchObject({ ok: true, terminalId: expect.any(String), reused: false });
            const outputSchema = getActionSpec(actionId).outputSchema;
            if (!outputSchema) throw new Error('Terminal Action output schema missing');
            expect(outputSchema.parse(receipt)).toEqual(receipt);
            expect(settled).toEqual([receipt]);
            if (!receipt.ok) throw new Error('Expected a physical terminal receipt');
            expect(terminals.list()).toMatchObject([{ terminalId: receipt.terminalId,
                terminalKey: request.terminalKey, cwd: request.cwd, sessionId: request.sessionId }]);
            // A new mounted consumer retains the same settled Artifact. It does
            // not replay its approved effect merely to recover the process id.
            const returning: unknown[] = [];
            const returningContinuation = createActionApprovalContinuation({ artifactId: pending.artifactId,
                actionId, scope: pending.scope, expectedInput: inspected.actionArgs,
                expectedRequestId: inspected.executionOriginV1.requestId, expectedExecutionOrigin: inspected.executionOriginV1,
                onSucceeded: value => { returning.push(value); }, onFailed: code => { throw new Error(code); } });
            expect(await returningContinuation.onExecuted(executed)).toBe('consumed');
            expect(returning).toEqual([receipt]);
            expect(await invokeRunner(RPC_METHODS.DAEMON_TERMINAL_ENSURE, request))
                .toEqual({ ok: true, terminalId: receipt.terminalId, reused: true });
            expect(spawn).toHaveBeenCalledTimes(1);
            expect(await db.artifact.count({ where: { accountId: owner.id } })).toBe(1);
            expect(inspectMachineTerminalMemberApproval({ artifact: executed, pending, machineId,
                request: { ...request, terminalKey: `${request.terminalKey}:another-member` } })).toBeNull();
            expect(await invokeRunner(RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId: receipt.terminalId })).toEqual({ ok: true });
            expect(terminals.list()).toEqual([]);
        } finally { registration.dispose(); account.dispose(); await homes.dispose(); await app.close(); }
    });

    it.each([
        ['plain', 'restart', 'plain'], ['plain', 'own-restart', 'plain'],
        ['e2ee', 'restart', 'plain'], ['e2ee', 'own-restart', 'e2ee'],
        ['plain', 'session', 'plain'], ['e2ee', 'session', 'plain'], ['plain', 'project', 'plain'], ['e2ee', 'project', 'plain'],
        ['e2ee', 'project', 'e2ee'], ['e2ee', 'own-session', 'e2ee'],
        ['e2ee', 'paired-terminal', 'plain'],
    ] as const)('retains one strict Shell receipt for %s %s on %s custody through original Account approval and the installed Machine ingress', async (requesterMode, targetKind, ownerMode) => {
        const context = { onTestFinished };
        const ownerSecret = nacl.randomBytes(32);
        const ownerKeys = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(ownerSecret));
        const owner = await db.account.create({ data: { encryptionMode: ownerMode,
            ...(ownerMode === 'e2ee' ? createSignedAccountContentBinding(ownerKeys.publicKey, nacl.sign.keyPair.fromSeed(ownerSecret)) : {}) } });
        const requesterSecret = nacl.randomBytes(32);
        const requesterKeys = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(requesterSecret));
        const requester = targetKind === 'own-session' || targetKind === 'own-restart' ? owner : await db.account.create({ data: { encryptionMode: requesterMode,
            ...(requesterMode === 'e2ee' ? createSignedAccountContentBinding(requesterKeys.publicKey, nacl.sign.keyPair.fromSeed(requesterSecret)) : {}) } });
        const ownerToken = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const requesterToken = await auth.createToken(requester.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const requesterCredentials = { token: requesterToken,
            ...(requesterMode === 'e2ee' ? { secret: encodeBase64(requester.id === owner.id ? ownerSecret : requesterSecret, 'base64') } : {}) };
        const ownerCredentials = { token: ownerToken, encryption: ownerMode === 'e2ee'
            ? { type: 'legacy' as const, secret: ownerSecret } : null };
        const homeId = await initializeServerIdentityCache();
        if (!homeId) throw new Error('Home startup identity missing');
        if (ownerMode === 'e2ee') await enrollE2eeFixtureAccount(owner.id, ownerSecret);
        if (requesterMode === 'e2ee' && requester.id !== owner.id) await enrollE2eeFixtureAccount(requester.id, requesterSecret);
        const machineKey = new Uint8Array(32).fill(44);
        const ownerEnvelope = ownerMode === 'e2ee' ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
            recipientPublicKey: ownerKeys.publicKey, randomBytes: nacl.randomBytes }) : null;
        const codec = createMachineContentCodec(ownerMode === 'e2ee'
            ? { encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant: 'dataKey' } : { encryptionMode: 'plain' });
        const machineMetadata = { host: 'r35-terminal', platform: 'linux', happyCliVersion: '0.3',
            homeDir: database.baseDir, happyHomeDir: database.baseDir };
        // The Home admits a computer's connection only through the sign-in that computer belongs to.
        const ownerSignInId = (await auth.verifyToken(ownerToken))?.signIn?.id;
        if (!ownerSignInId) throw new Error('Owner sign-in missing');
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, signInId: ownerSignInId,
            installationId: crypto.randomUUID(), active: true,
            metadata: codec.encodeStored(machineMetadata),
            dataEncryptionKey: ownerEnvelope ?? new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        if (requester.id !== owner.id) await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { machineId: machine.id, actorAccountId: owner.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
        if (ownerEnvelope && requester.id !== owner.id) await db.machineKeyEnvelope.create({ data: { machineId: machine.id,
            recipientAccountId: requester.id, encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
                recipientPublicKey: requesterKeys.publicKey, randomBytes: nacl.randomBytes }),
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(requesterKeys.publicKey) } });
        const sessionMetadata = { machineId: machine.id, path: database.baseDir };
        const ownerMetadata = createSessionOwnerMetadataV1({ metadata: sessionMetadata });
        if (!ownerMetadata.ok) throw new Error('Session owner metadata producer refused the fixture');
        const encryptedOwnerSession = targetKind === 'own-session';
        const sessionCodec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: ownerSecret, encryptionVariant: 'legacy' });
        const session = await db.session.create({ data: { accountId: requester.id, tag: crypto.randomUUID(),
            ...(encryptedOwnerSession ? { encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                metadata: sessionCodec.encodeStored(projectSessionSharedMetadataV1({ metadata: sessionMetadata })),
                ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret: ownerSecret },
                    ownerMetadata: ownerMetadata.ownerMetadata, randomBytes: nacl.randomBytes })) }
                : { encryptionMode: 'plain', metadata: JSON.stringify(sessionMetadata) }) } });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        context.onTestFinished(async () => { await app.close(); });
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        enableMonitoring(app);
        enableOptionalStatics(app);
        registerAuthPingRoute(app);
        registerAccountApiTokenManagementRoutes(app);
        accountRoutes(app);
        registerAccountSignInRoutes(app);
        registerRefreshCredentialRoute(app);
        changesRoutes(app);
        kvRoutes(app);
        registerPluginAvailabilityRoutes(app);
        featuresRoutes(app, { homeConnectionDescriptorContinuityStore:
            createFileHomeConnectionDescriptorContinuityStore(join(database.baseDir, 'home-descriptor.json')) });
        artifactsRoutes(app);
        sessionRoutes(app);
        machinesRoutes(app);
        startSocket(app);
        registerExternalActionRoutes(app);
        // An Agent's call on another person's computer asks the Home which checks its person set up for it.
        registerAutomationActionIndexRoutes(app);
        const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
        // The Home also tells the Account about a new sign-in; that notice isn't a request.
        const countRequesterApprovals = async () => {
            const listed = await app.inject({ method: 'GET', url: '/v1/artifacts', headers: { authorization: `Bearer ${requesterToken}` } });
            expect(listed.statusCode).toBe(200);
            return listed.json<Array<{ kindHint: string | null }>>().filter(row => row.kindHint !== 'account_notice.v1').length;
        };
        // This disposable Home has an explicit loopback ingress, just like Stack.
        // Its production descriptor publisher, rather than a copied wire fixture,
        // supplies the daemon's authenticated profile identity.
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', endpoint);
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', endpoint);
        context.onTestFinished(() => { vi.unstubAllEnvs(); });
        let apiMachine: ApiMachineClient | null = null;
        const daemonProfileId = 'r47-stack';
        const daemonHomeDir = join(database.baseDir, 'signed-terminal-daemon', machine.id);
        const daemon = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: daemonHomeDir,
            activeServerDir: join(daemonHomeDir, 'servers', daemonProfileId), serverId: daemonProfileId, serverHttpBaseUrl: endpoint,
            machineId: machine.id, custodianAccountId: owner.id, credentials: ownerCredentials,
            connectedServicesMaterializationBaseDir: join(daemonHomeDir, 'connected-services'),
            registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: new Map(), getRequester: () => null,
            resolveQualifiedConnectedAccountV4Support: () => 'advertised', getApiMachineForSessions: () => apiMachine,
            beforeStartup: async () => {
                const profile = await addServerProfile({ name: daemonProfileId, serverUrl: endpoint, webappUrl: endpoint });
                expect(profile.id).toBe(daemonProfileId);
                expect(await refreshServerProfileHomeConnectionDescriptor({ profileId: profile.id, serverUrl: endpoint, token: ownerToken }))
                    .toBe('updated');
                // Production starts from the credential reader, including its
                // non-persisted login provenance. Both startup and CLI use it.
                await writeStoredCredentialsForServerId(daemonProfileId, ownerCredentials);
                const stored = await readStoredCredentialsForServerId(daemonProfileId);
                if (!stored) throw new Error('Stored daemon credential producer missing');
                Object.assign(ownerCredentials, stored);
            },
            startup: { resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
                serverUrl: endpoint, resolveCurrentMachineId: () => machine.id,
            }) },
        });
        context.onTestFinished(daemon.dispose);
        // Real installed currentness reads the daemon's retained Account
        // credentials; supplying a constructor token alone is not that custody.
        await writeStoredCredentialsForServerId(daemonProfileId, ownerCredentials);
        const cliCredentials = await readStoredCredentialsForServerId(daemonProfileId);
        if (!cliCredentials) throw new Error('Stored CLI credential producer missing');
        const runtime = daemon.runtime;
        if (!daemon.installation || !runtime?.externalActionIngressOwner) throw new Error('Installed Action owner missing');
        const installation = daemon.installation;
        let publishedMetadata: Record<string, unknown> = { ...machineMetadata, installationPublicKey: installation.publicKey };
        if (ownerMode === 'e2ee' && requester.id !== owner.id) {
            // An encrypted computer asks its owner's own signed record who it is shared with, not only the Home.
            expect(await updateMachineOwnerShareStatementV1({
                port: { read: async () => ({ status: 'ready', metadata: publishedMetadata, metadataVersion: 0 }),
                    compareAndSwap: async ({ metadata }) => { publishedMetadata = metadata; return { status: 'applied', metadata, metadataVersion: 0 }; } },
                identity: { homeId, accountId: owner.id, machineId: machine.id, installationId: installation.installationId },
                contentRoot: deriveAccountContentRootV2(ownerSecret), randomBytes: nacl.randomBytes,
                change: { principal: { kind: 'account', accountId: requester.id }, role: 'use' } })).toBe('applied');
        }
        const installationPublicKey = decodeBase64(installation.publicKey, 'base64url');
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(
            await readOrCreateInstallationXWingSeed(installation, configuration.installationIdentityFile));
        const installationXWingKeySignature = signMachineInstallationXWingKeyV1({
            installationId: installation.installationId,
            installationXWingPublicKey: encodeBase64(installationXWingPublicKey, 'base64url'),
        }, decodeBase64(installation.privateKey, 'base64url'));
        // The owner's computer registers its key confirmed by its Account's own keys, and only then receives their sign-in.
        const installationKeySelfBindingV1 = ownerMode === 'e2ee' ? new Uint8Array(decodeBase64(sealMachineInstallationKeySelfBindingV1({
            contentRoot: deriveAccountContentRootV2(ownerSecret), randomBytes: nacl.randomBytes,
            target: { homeId, accountId: owner.id, machineId: machine.id, installationId: installation.installationId,
                installationPublicKey, installationXWingPublicKey } }))) : null;
        await db.machine.update({ where: { id: machine.id }, data: { installationId: installation.installationId,
            // The computer also names its key in its own content, which an encrypted Account checks the Home's answer against.
            metadata: codec.encodeStored(publishedMetadata),
            installationPublicKey: new Uint8Array(installationPublicKey),
            installationXWingPublicKey: new Uint8Array(installationXWingPublicKey),
            installationXWingKeySignature: Uint8Array.from(decodeBase64(installationXWingKeySignature, 'base64url')),
            installationKeySelfBindingV1 } });
        // Virtual positive process/group identities belong only to this OS
        // fixture. Unexpected process-tree targets fail without signaling a host.
        const processes = new Map<number, PtyProcess>();
        const spawn = vi.fn<PtyProvider['spawn']>(() => {
            const byteListeners = new Set<(data: Buffer | string) => void>();
            const exitListeners = new Set<(event: PtyExitEvent) => void>();
            const pid = 54321 + processes.size;
            const process = { pid, ownedProcessGroupId: pid, write: data => { for (const listener of byteListeners) listener(Buffer.from(data)); },
                resize: () => {}, kill: () => { for (const listener of exitListeners) listener({ exitCode: 0 }); },
                onData: () => ({ dispose: () => {} }),
                onDataBytes: listener => { byteListeners.add(listener); return { dispose: () => { byteListeners.delete(listener); } }; },
                onExit: listener => { exitListeners.add(listener); return { dispose: () => { exitListeners.delete(listener); } }; },
            } satisfies PtyProcess;
            processes.set(pid, process);
            return process;
        });
        const ptyProvider = vi.spyOn(ptyOsBoundary, 'createNodePtyProvider').mockReturnValue({ spawn });
        context.onTestFinished(() => { ptyProvider.mockRestore(); });
        const stopProcessTree = vi.spyOn(processTreeOsBoundary, 'terminateProcessTree').mockImplementation(async root => {
            if (typeof root.pid !== 'number') throw new Error('Unexpected OS process-tree identity');
            const process = processes.get(root.pid);
            if (!process) throw new Error('Unexpected OS process-tree target');
            process.kill();
        });
        context.onTestFinished(() => { stopProcessTree.mockRestore(); });
        const probeProcessGroup = vi.spyOn(processGroupOsBoundary, 'probeProcessGroupLiveness').mockImplementation(pid => {
            if (!processes.has(pid)) throw new Error('Unexpected OS process-group probe');
            return 'absent';
        });
        context.onTestFinished(() => { probeProcessGroup.mockRestore(); });
        // This computer made the Machine's key, so its own record knows it.
        if (ownerMode === 'e2ee') await recordInstalledMachineKey({ activeServerDir: configuration.activeServerDir,
            accountId: owner.id, machineId: machine.id, key: machineKey });
        const ownerApi = await runWithServerHttpBaseUrl(endpoint, () => ApiClient.create(ownerCredentials));
        const homeFeatures = await runWithServerHttpBaseUrl(endpoint, () => ownerApi.getServerFeaturesSnapshot({ refresh: true }));
        const published = await runWithServerHttpBaseUrl(endpoint, () => ownerApi.getMachine(machine.id));
        if (!published) throw new Error('Installed Machine read missing');
        apiMachine = await runWithServerHttpBaseUrl(endpoint, () => ownerApi.machineSyncClient(published, undefined, {
            resolveCurrentServerIdentityId: () => homeId, resolveServerFeaturesSnapshot: async () => homeFeatures }));
        const installed = apiMachine;
        context.onTestFinished(async () => { await installed.shutdown(); });
        // These Sessions chose no connected account for their tools; startDaemon attaches the same port after start.
        const nativeTools = createForegroundPurposeOwnerFixture({ consumer: { pluginId: 'example.terminal', localId: 'tool' },
            service: { pluginId: 'example.terminal', localId: 'account' },
            materializeAccount: async () => { throw new Error('No connected account belongs to this Shell'); } });
        installed.registerConnectedAccountPurposeBindingRuntime({ ...nativeTools.owner, owner: nativeTools.owner,
            admitActionPurposeBindings: createActionPurposeBindingAdmission({ activatePurposeBindings: nativeTools.owner.activatePurposeBindings }),
            listActionFormConnectedAccountOptions: async () => { throw new Error('No connected account is selected here'); },
            materializeSessionProcessEnvironment: input => materializeSessionConnectedAccountProcessEnvironment({ ...input,
                runtime: { ...nativeTools.owner, owner: nativeTools.owner }, declarations: [] }) });
        context.onTestFinished(installed.onConnectedServicesProjection(() => {}));
        const projectIo = createProjectNativeIo();
        const workerAdmission = createProjectWorkerAdmission({ machineId: machine.id, admissionDrain: createDaemonAdmissionDrain(),
            // This fixture has no setup or command declaration. A worker launch
            // would be a distinct effect, not permission to simulate its policy.
            readPolicy: async () => { throw new Error('Unexpected finite Project command'); } });
        const createProjectFiniteRuntime: NonNullable<ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime']> = async (ports, ingress) => {
            const account = await installed.resolveOwnSessionRuntime(ingress);
            if (!account) return null;
            return { ...ports, ...account, workerAdmission, nativeIo: projectIo.commandIo,
                environmentIo: projectIo.environmentIo, resolveWorkspaceExecutionConfig: async () => null };
        };
        const lifecycle = await runWithServerHttpBaseUrl(endpoint, () => installed.setRPCHandlers({
            spawnSession: runtime.spawnSession, sessionSpawnV1OutcomeRequired: true, stopSession: runtime.stopSession,
            isSessionActive: runtime.isSessionAlreadyRunning,
            requestShutdown: () => { throw new Error('Unexpected OS daemon shutdown request'); },
        }, { currentMachineId: machine.id, currentServerId: daemonProfileId, workingDirectory: database.baseDir,
            externalActionIngressOwner: runtime.externalActionIngressOwner,
            ...(targetKind === 'project' ? { createProjectFiniteRuntime } : {}) }));
        registerMachineSessionRpcHandlers({ rpcHandlerManager: installed.getMachineRoleRpcHandlerManager(), ...lifecycle.sessionsRoleFamily });
        // The real Machine transport creates its signed installed Socket and
        // owns registration, generation checks and RpcHandlerManager dispatch.
        await runWithServerHttpBaseUrl(endpoint, () => new Promise<void>(resolve => {
            installed.connect({ onConnect: resolve });
        }));
        await vi.waitFor(async () => {
            const ready = await runWithServerHttpBaseUrl(endpoint, () => ownerApi.getMachine(machine.id));
            expect(ready?.daemonState?.status).toBe('running');
        }, { timeout: 180_000 });
        const actionHttp: Array<Readonly<{ path: string; status: number }>> = [];
        // The App learns its Home's identity before it signs in; the live connection keeps both.
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: endpoint, serverIdentityId: homeId,
            accountId: requester.id, currentAccount: true, accountMode: requesterMode, credentials: requesterCredentials }],
            route: async request => {
                const method = request.method;
                if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'PATCH'
                    && method !== 'DELETE' && method !== 'OPTIONS' && method !== 'HEAD') {
                    throw new Error('Unexpected Home HTTP method');
                }
                // The network harness exposes strings; validate the HTTP boundary before Fastify injection.
                const response = await app.inject({ method, url: request.url.pathname + request.url.search,
                    headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }) });
                if (request.url.pathname.startsWith('/v1/actions/')) {
                    actionHttp.push({ path: request.url.pathname, status: response.statusCode });
                }
                return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            } });
        context.onTestFinished(homes.dispose);
        // From here the App talks to the running Home itself, which also makes the sign-in for the owner's computer.
        setRuntimeFetch(async (input, init) => {
            const response = await fetch(input, init);
            const { pathname } = new URL(input instanceof Request ? input.url : String(input));
            if (pathname.startsWith('/v1/actions/')) actionHttp.push({ path: pathname, status: response.status });
            return response;
        });
        const learned = { id: homes.homes.home!.profileId };
        const browserProfileId = learned.id;
        context.onTestFinished(async () => { await removeServerProfile(learned.id); });
        /** A tab's package script: the Project operation runs it under its own key, the tab finds it under the tab's. */
        const startScript = async (tabKey: string, custody: TerminalPtyCustody) => {
            const manager = lifecycle.getFiniteTerminalSessions();
            const script = await manager.ensure({ terminalKey: `operation-${tabKey}`, cwd: database.baseDir, holdUntilExit: true, custody,
                launchProcess: { file: '/bin/sh', args: [] } });
            if (!script.ok) throw new Error(`Script missing: ${JSON.stringify(script)}`);
            manager.claimForTab({ terminalId: script.terminalId, tabKey });
            return { terminalId: script.terminalId, ended: () => manager.get(script.terminalId)?.ended };
        };
        if (targetKind === 'restart' || targetKind === 'own-restart') {
            const executor = createDefaultActionExecutor();
            // Replace only the native dialog boundary for this restart journey.
            const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
            const dialog = createModalModuleMock({ confirmResult: true });
            const confirm = dialog.spies.confirm;
            const nativeConfirm = vi.spyOn(Modal, 'confirm').mockImplementation(confirm);
            const show = vi.spyOn(Modal, 'show').mockImplementation(dialog.spies.show);
            const hide = vi.spyOn(Modal, 'hide').mockImplementation(dialog.spies.hide);
            context.onTestFinished(() => { nativeConfirm.mockRestore(); show.mockRestore(); hide.mockRestore(); });
            // Session custody provides the member's admitted folder without replacing native identity policy.
            // The owner control uses the Machine Shell; both reach the browser's public terminal Action relay.
            const input = { serverId: learned.id, machineId: machine.id, terminalKey: 'restart-after-exit', cwd: database.baseDir,
                ...(targetKind === 'restart' ? { sessionId: session.id } : {}) };
            const click = { surface: 'ui' as const, authority: 'present_user' as const, serverId: learned.id,
                expectedAccountId: requester.id };
            const opened = await executor.execute('machines.terminal.open', input, click);
            expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { ok: true } });
            if (!opened.ok) throw new Error('Initial Shell failed');
            const first = DaemonTerminalEnsureResponseSchema.parse(opened.result);
            if (!first.ok) throw new Error('Initial PTY absent');
            const exit = lifecycle.getFiniteTerminalSessions().waitForExit({ terminalId: first.terminalId });
            spawn.mock.results[0]!.value.kill();
            expect(await exit).toMatchObject({ kind: 'exited', exit: { exitCode: 0 } });
            confirm.mockResolvedValue(false);
            expect(await executor.execute('machines.terminal.restart', input, click))
                .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(spawn).toHaveBeenCalledTimes(1);
            confirm.mockClear().mockResolvedValue(true);
            const restarted = await executor.execute('machines.terminal.restart', input, click);
            expect(restarted, JSON.stringify(restarted)).toMatchObject({ ok: true, result: { ok: true, reused: false } });
            if (!restarted.ok) throw new Error('Approved restart failed');
            const second = DaemonTerminalEnsureResponseSchema.parse(restarted.result);
            if (!second.ok) throw new Error('Restart PTY absent');
            expect(second.terminalId).not.toBe(first.terminalId);
            expect(spawn).toHaveBeenCalledTimes(2);
            expect(confirm).toHaveBeenCalledTimes(1);
            // A Session's tab closes over the App's own connection.
            const paneScope = createSessionPaneScopeId(session.id, homeId, 'script-pane');
            const member = { id: crypto.randomUUID(), target: { kind: 'machine_shell' as const, machineId: machine.id, cwd: database.baseDir,
                launch: { kind: 'package_script' as const, runTargetId: 'dev' } } };
            const wrapper: React.ComponentType<React.PropsWithChildren> = ({ children }) => React.createElement(AppPaneProvider, null, children);
            const paneHost = await renderHook(() => null, { wrapper });
            context.onTestFinished(paneHost.unmount);
            await act(async () => {
                expect(initializeSessionTerminalWorkspaceForScope(paneScope, EMPTY_TERMINAL_WORKSPACE)).toBe(true);
                expect(dispatchSessionTerminalWorkspaceCommand(paneScope, { type: 'open', terminal: member })).toBe(true);
            });
            const inSession = await startScript(resolveSessionTerminalIdentity({ sessionId: session.id, scopeId: paneScope, terminal: member }).terminalKey,
                { serverId: daemonProfileId, homeServerIdentityId: homeId, requesterAccountId: requester.id, machineId: machine.id,
                    installationId: installation.installationId, rootPath: database.baseDir, workspaceRefId: 'project', projectKey: 'project' });
            const closedTab = await executor.execute('session.terminals.close', { scopeId: paneScope, terminalId: member.id },
                { ...click, presentUserConfirmation: { actionId: 'session.terminals.close' } });
            expect(closedTab, JSON.stringify(closedTab)).toMatchObject({ ok: true, result: { ok: true } });
            expect(inSession.ended()).toBe(true);
            return;
        }
        // A person's own press is answered in its dialog; an agent asking for a terminal leaves
        // the stored approval this journey follows. The real settings writer seals E2EE content.
        const saveTerminalPolicy = async (open: 'ask' | 'off', close: 'ask' | 'off' = 'ask') => {
            const policyAccount = await captureLazyActionAccountContext(learned.id);
            try {
                await policyAccount.mutateRawSettings(raw => ({ ...raw, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { 'machines.terminal.open': { approvalRequiredSurfaces: ['agent', 'cli'],
                        ...(open === 'off' ? { disabledSurfaces: ['agent'] } : {}) },
                        'machines.terminal.close': { approvalRequiredSurfaces: ['agent', 'cli'],
                            ...(close === 'off' ? { disabledSurfaces: ['agent'] } : {}) } } }) }));
            } finally { policyAccount.dispose(); }
        };
        await saveTerminalPolicy('ask');
        const agentContext = { surface: 'agent' as const, authority: 'account_automation' as const,
            actionCaller: { kind: 'host' as const }, serverId: learned.id };
        if (targetKind === 'project') {
            const executor = createDefaultActionExecutor();
            const uiContext = { surface: 'ui' as const, authority: 'present_user' as const,
                actionCaller: { kind: 'host' as const }, serverId: learned.id, actionRequestId: crypto.randomUUID() };
            const openedResult = await executor.execute('projects.open', { serverId: homeId, machineId: machine.id,
                source: { kind: 'folder', path: database.baseDir }, materialization: { kind: 'attach' } }, {
                ...uiContext,
                // This harness has no modal renderer: record the user's Project
                // confirmation at that UI boundary, as the close journey does.
                // The separate Machine terminal open remains under real Ask.
                presentUserConfirmation: { actionId: 'projects.open' },
            });
            let openedValue: unknown = openedResult.ok ? openedResult.result : null;
            const projectApproval = ActionApprovalRequestCreatedResultSchema.safeParse(openedValue);
            if (projectApproval.success) {
                // Project preparation now has its own native Ask. Consume its
                // real approved receipt before exercising the separate Shell.
                const decision = await executor.execute('approval.request.decide', {
                    artifactId: projectApproval.data.artifactId, decision: 'approve',
                }, { ...uiContext, actionRequestId: crypto.randomUUID(),
                    presentUserConfirmation: { actionId: 'approval.request.decide' } });
                expect(decision).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                const projectAccount = await captureLazyActionAccountContext(learned.id);
                try {
                    const artifact = await projectAccount.fetchArtifact(projectApproval.data.artifactId);
                    if (typeof artifact?.body !== 'string') throw new Error('Approved Project preparation receipt missing');
                    openedValue = ApprovalRequestSchema.parse(JSON.parse(artifact.body)).execution?.result;
                } finally { projectAccount.dispose(); }
            }
            expect(openedResult, JSON.stringify({ ok: openedResult.ok,
                errorCode: openedResult.ok ? null : openedResult.errorCode, actionHttp }))
                .toMatchObject({ ok: true });
            if (!openedResult.ok) throw new Error('Requester Project Open refused');
            const opened = OpenProjectResultV1Schema.parse(openedValue);
            if (opened.kind !== 'opened') throw new Error(`Requester Project missing: ${JSON.stringify(opened)}`);
            const workspace = opened.workspace;
            const preparationArtifactCount = await countRequesterApprovals();
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            getStorage().getState().activateProfileScope({ serverId: homeId, accountId: requester.id });
            await getStorage().getState().activateSettingsScope({ serverId: homeId, accountId: requester.id });
            const account = await captureLazyActionAccountContext(learned.id);
            context.onTestFinished(account.dispose);
            const scope = account.accountLifetime.scope;
            // Learning a Home identity precedes the production Sync scope activation.
            // The HTTP harness starts with the local profile, so publish that same activation here.
            getStorage().getState().activateProjectAccountRowsScope(scope);
            const rows = await createUiProjectAccountRowsClient(account).read();
            expect(rows.status).toBe('ready');
            const projectScopeId = buildProjectPaneScopeId(workspace.workspaceId, learned.id, 'guest-project-pane');
            const projectMemberId = crypto.randomUUID();
            const wrapper: React.ComponentType<React.PropsWithChildren> = ({ children }) => React.createElement(AppPaneProvider, null, children);
            const paneHost = await renderHook(() => null, { wrapper });
            context.onTestFinished(paneHost.unmount);
            await act(async () => {
                expect(initializeSessionTerminalWorkspaceForScope(projectScopeId, EMPTY_TERMINAL_WORKSPACE)).toBe(true);
                expect(dispatchSessionTerminalWorkspaceCommand(projectScopeId, { type: 'open', terminal: {
                    id: projectMemberId, target: { kind: 'workspace_shell', workspace } } })).toBe(true);
            });
            const listInput = { serverId: learned.id, machineId: machine.id, workspace };
            const census = await executor.execute('machines.terminal.list', listInput, uiContext);
            expect(census, JSON.stringify({ ok: census.ok, errorCode: census.ok ? null : census.errorCode,
                error: census.ok ? null : census.error, actionHttp })).toMatchObject({ ok: true, result: { ok: true, terminals: [] } });
            if (!census.ok) throw new Error('Requester census refused');
            DaemonTerminalListResponseV1Schema.parse(getActionSpec('machines.terminal.list').outputSchema!.parse(census.result));
            // Machine Use alone remains insufficient for a private Project read.
            expect(await machineTerminalList(machine.id, { serverId: learned.id, accountId: requester.id, workspace }))
                .toMatchObject({ ok: false, errorCode: 'terminal_unavailable' });
            const wrongWorkspace = await executor.execute('machines.terminal.list', { ...listInput,
                workspace: { ...workspace, workspaceId: crypto.randomUUID() } }, { ...uiContext, actionRequestId: crypto.randomUUID() });
            expect(wrongWorkspace).toMatchObject({ ok: false, errorCode: 'terminal_cwd_denied' });
            const ownerRowsResponse = await app.inject({ method: 'POST', url: '/v1/account/project-rows/list',
                headers: { authorization: `Bearer ${ownerToken}` }, payload: {} });
            expect(ownerRowsResponse.statusCode).toBe(200);
            expect(ProjectAccountRowListResponseV1Schema.parse(ownerRowsResponse.json())).toMatchObject({ status: 'listed', rows: [] });
            expect(spawn).not.toHaveBeenCalled();
            const input = { ...listInput, terminalKey: buildProjectTerminalKey(scope, workspace, projectMemberId),
                cwd: database.baseDir };
            const hook = await renderHook(() => useMachineTerminalActionAdmission({ terminalKey: input.terminalKey,
                workspace, scopeId: projectScopeId, memberId: projectMemberId }));
            const interest = new AbortController();
            let result: Awaited<ReturnType<ReturnType<typeof useMachineTerminalActionAdmission>['admit']>> | undefined;
            // Use the actual renderer's request producer, including absent optional fields.
            const rendererRequest = buildMachineTerminalSessionRequest({ terminalKey: input.terminalKey,
                cwd: input.cwd, workspace, cols: 80, rows: 24 });
            // C12's immediate transport consumes this object BEFORE encoding.
            // Deferred Artifact JSON would hide the same producer defect.
            expect(() => ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, input: rendererRequest })).not.toThrow();
            const admission = hook.getCurrent().admit(rendererRequest, false, interest.signal, agentContext)
                .then(value => { result = value; return value; });
            context.onTestFinished(async () => { interest.abort(); await admission; await hook.unmount(); });
            await vi.waitFor(() => expect(Boolean(readSessionTerminalWorkspaceForScope(projectScopeId)?.tabs.flatMap(tab => tab.terminals)
                .find(member => member.id === projectMemberId)?.pendingActionApproval) || result !== undefined).toBe(true), { timeout: 30_000 });
            expect(result, 'New guest Project member must reach approval through real census/admission').toBeUndefined();
            const artifactId = readSessionTerminalWorkspaceForScope(projectScopeId)?.tabs.flatMap(tab => tab.terminals)
                .find(member => member.id === projectMemberId)?.pendingActionApproval?.artifactId;
            if (!artifactId) throw new Error('Requester approval missing');
            // The in-process fixture mounts the admission owner, not the full
            // app's Account-change subscriber. Return through the real retained
            // Artifact/census path after Inbox, as the Session case does below.
            interest.abort();
            await admission;
            await hook.unmount();
            const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                { ...uiContext, actionRequestId: crypto.randomUUID(), presentUserConfirmation: { actionId: 'approval.request.decide' } });
            expect(decision).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            const artifact = await account.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Executed Project approval missing');
            const approval = ApprovalRequestSchema.parse(JSON.parse(artifact.body));
            const receipt = DaemonTerminalEnsureResponseSchema.parse(getActionSpec('machines.terminal.open').outputSchema!.parse(approval.execution?.result));
            expect(receipt).toMatchObject({ ok: true, reused: false });
            if (!receipt.ok) throw new Error('Project PTY missing');
            const returning = await renderHook(() => useMachineTerminalActionAdmission({ terminalKey: input.terminalKey,
                workspace, scopeId: projectScopeId, memberId: projectMemberId }));
            const returningInterest = new AbortController();
            try {
                expect(await returning.getCurrent().admit({ terminalKey: input.terminalKey, cwd: input.cwd, workspace }, false,
                    returningInterest.signal)).toEqual({ ok: true, terminalId: receipt.terminalId, reused: true });
            } finally { returningInterest.abort(); await returning.unmount(); }
            expect(lifecycle.getFiniteTerminalSessions().getCustody(receipt.terminalId)).toMatchObject({
                requesterAccountId: requester.id, machineId: machine.id, installationId: installation.installationId,
                workspaceRefId: workspace.workspaceId, rootPath: database.baseDir });
            const listed = await executor.execute('machines.terminal.list', listInput, { ...uiContext, actionRequestId: crypto.randomUUID() });
            expect(listed).toMatchObject({ ok: true, result: { ok: true, terminals: [{ terminalId: receipt.terminalId, terminalKey: input.terminalKey }] } });
            if (!listed.ok) throw new Error('Retained Project census refused');
            DaemonTerminalListResponseV1Schema.parse(getActionSpec('machines.terminal.list').outputSchema!.parse(listed.result));
            // C14: approved reuse/census succeeds, then the mounted stream's
            // read/input must retain the SAME requester through the real ingress.
            const carrier = createMachineRpcTerminalStreamCarrier({ machineId: machine.id,
                serverId: learned.id, accountId: requester.id });
            // The computer holds a read until the terminal has something to show.
            const firstRead = carrier.read({ terminalId: receipt.terminalId,
                cursor: { mode: 'byte-offset', value: 0 }, rendererId: 'r56-renderer', surfaceEpoch: 1,
                ackedByteOffset: 0, creditBytes: 1024 });
            await carrier.sendInput(receipt.terminalId, { t: 'text', text: 'r56 guest output\n' });
            expect(await firstRead).toMatchObject({ ok: true });
            const output = await carrier.read({ terminalId: receipt.terminalId,
                cursor: { mode: 'byte-offset', value: 0 }, rendererId: 'r56-renderer', surfaceEpoch: 1,
                ackedByteOffset: 0, creditBytes: 1024 });
            expect(output).toMatchObject({ ok: true, frames: [expect.objectContaining({ t: 'bytes' })] });
            if (!output.ok) throw new Error('Guest stream refused');
            expect(Buffer.concat(output.frames.flatMap(frame => frame.t === 'bytes' ? [Buffer.from(frame.bytes)] : []))
                .toString()).toBe('r56 guest output\n');
            await carrier.acknowledge({ terminalId: receipt.terminalId, rendererId: 'r56-renderer', surfaceEpoch: 1,
                ackedByteOffset: output.nextCursor, creditBytes: 1024 });
            await carrier.sendInput(receipt.terminalId, { t: 'resize', cols: 100, rows: 30 });
            await carrier.sendInput(receipt.terminalId, { t: 'text', text: 'after acknowledgement\n' });
            const nextOutput = await carrier.read({ terminalId: receipt.terminalId,
                cursor: { mode: 'byte-offset', value: output.nextCursor } });
            expect(nextOutput).toMatchObject({ ok: true });
            if (!nextOutput.ok) throw new Error('Guest stream continuation refused');
            expect(Buffer.concat(nextOutput.frames.flatMap(frame => frame.t === 'bytes' ? [Buffer.from(frame.bytes)] : []))
                .toString()).toBe('after acknowledgement\n');
            // A direct Machine call reaches only the guest's own terminal, never the owner's or another guest's.
            const manager = lifecycle.getFiniteTerminalSessions();
            const directCarrier = createMachineRpcTerminalStreamCarrier({ machineId: machine.id, serverId: learned.id });
            expect(await directCarrier.read({ terminalId: receipt.terminalId, cursor: { mode: 'byte-offset', value: output.nextCursor } }))
                .toMatchObject({ ok: true, frames: [expect.objectContaining({ t: 'bytes' })] });
            const ownCustody = manager.getCustody(receipt.terminalId);
            if (!ownCustody) throw new Error('Guest Project custody missing');
            const otherGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
            for (const requesterAccountId of [owner.id, otherGuest.id]) {
                const theirs = await manager.ensure({ terminalKey: `terminal-of-${requesterAccountId}`, cwd: input.cwd,
                    custody: { ...ownCustody, requesterAccountId } });
                if (!theirs.ok) throw new Error(`Other person's terminal missing: ${JSON.stringify(theirs)}`);
                await manager.inputEvent({ terminalId: theirs.terminalId, event: { t: 'text', text: 'not for the guest\n' } });
                expect(await directCarrier.read({ terminalId: theirs.terminalId, cursor: { mode: 'byte-offset', value: 0 } }))
                    .toMatchObject({ ok: false, code: 'terminal_forbidden' });
                await manager.requestStop({ terminalId: theirs.terminalId });
                await manager.waitForExit({ terminalId: theirs.terminalId });
                manager.close({ terminalId: theirs.terminalId });
            }
            const wrongAccountCarrier = createMachineRpcTerminalStreamCarrier({ machineId: machine.id,
                serverId: learned.id, accountId: owner.id });
            await expect(wrongAccountCarrier.read({ terminalId: receipt.terminalId,
                cursor: { mode: 'byte-offset', value: 0 } })).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            // A previously admitted stream must recheck current Machine Use; losing it is no retryable failure.
            await inTx(tx => removeMachineAccessGrantInTx(tx, { machineId: machine.id, actorAccountId: owner.id,
                principal: { kind: 'account', accountId: requester.id } }));
            await expect(carrier.read({ terminalId: receipt.terminalId,
                cursor: { mode: 'byte-offset', value: 0 } })).rejects.toMatchObject({ code: 'access_denied' });
            await expect(carrier.sendInput(receipt.terminalId, { t: 'text', text: 'forbidden input' }))
                .rejects.toMatchObject({ code: 'access_denied' });
            await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { machineId: machine.id, actorAccountId: owner.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
            const exit = lifecycle.getFiniteTerminalSessions().waitForExit({ terminalId: receipt.terminalId });
            const closed = await executor.execute('machines.terminal.close', { serverId: learned.id, machineId: machine.id,
                terminalId: receipt.terminalId }, { ...agentContext, actionRequestId: crypto.randomUUID() });
            expect(closed, JSON.stringify(closed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
            if (!closed.ok) throw new Error('Guest Project close refused');
            const closeApproval = ActionApprovalRequestCreatedResultSchema.parse(closed.result);
            const pendingClose = await account.fetchArtifact(closeApproval.artifactId);
            if (!pendingClose || typeof pendingClose.body !== 'string') throw new Error('Pending close approval missing');
            const closeOrigin = ApprovalRequestSchema.parse(JSON.parse(pendingClose.body));
            expect(resolveApprovalExecutor(closeOrigin)).toMatchObject({ kind: 'daemon', machineId: machine.id });
            if (closeOrigin.v !== 2) throw new Error('Exact close origin missing');
            expect(closeOrigin.executionOriginV1.externalActionExecutionAuthorization?.requesterAccountContext).toBeUndefined();
            const closeDecision = await executor.execute('approval.request.decide', { artifactId: closeApproval.artifactId, decision: 'approve' },
                { ...uiContext, actionRequestId: crypto.randomUUID(), presentUserConfirmation: { actionId: 'approval.request.decide' } });
            const closeResult = closeDecision.ok && closeDecision.result && typeof closeDecision.result === 'object' ? closeDecision.result : null;
            const closeExecution = closeResult ? Reflect.get(closeResult, 'execution') : null;
            const closeSummary = { ok: closeDecision.ok, status: closeResult ? Reflect.get(closeResult, 'status') : null,
                executionOk: closeExecution && typeof closeExecution === 'object' ? Reflect.get(closeExecution, 'ok') : null,
                errorCode: closeExecution && typeof closeExecution === 'object' ? Reflect.get(closeExecution, 'errorCode') : null };
            expect(closeSummary, JSON.stringify(closeSummary)).toMatchObject({ ok: true, status: 'executed', executionOk: true });
            const closeArtifact = await account.fetchArtifact(closeApproval.artifactId);
            if (!closeArtifact || typeof closeArtifact.body !== 'string') throw new Error('Executed Project close approval missing');
            const closeRequest = ApprovalRequestSchema.parse(JSON.parse(closeArtifact.body));
            expect(DaemonTerminalCloseResponseSchema.parse(getActionSpec('machines.terminal.close').outputSchema!.parse(closeRequest.execution?.result)))
                .toMatchObject({ ok: true });
            expect(await exit).toMatchObject({ kind: 'exited' });
            expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(0);
            // The guest's one terminal and the two other people's above.
            expect(spawn).toHaveBeenCalledTimes(3);
            expect(await countRequesterApprovals()).toBe(preparationArtifactCount + 2);
            // A failed pre-dispatch member has no PTY or approval receipt. Its
            // product Close-tab must census through the same signed requester owner.
            const failedMemberId = crypto.randomUUID();
            await act(async () => {
                expect(dispatchSessionTerminalWorkspaceCommand(projectScopeId, { type: 'open', terminal: {
                    id: failedMemberId, target: { kind: 'workspace_shell', workspace } } })).toBe(true);
            });
            const failedTab = readSessionTerminalWorkspaceForScope(projectScopeId)?.tabs
                .find(tab => tab.terminals.some(member => member.id === failedMemberId));
            if (!failedTab) throw new Error('Failed Project member missing');
            expect(await executor.execute('session.terminals.close_tab',
                { scopeId: projectScopeId, tabId: failedTab.id }, { ...uiContext, actionRequestId: crypto.randomUUID(),
                    presentUserConfirmation: { actionId: 'session.terminals.close_tab' } }))
                .toMatchObject({ ok: true, result: { ok: true } });
            expect(readSessionTerminalWorkspaceForScope(projectScopeId)?.tabs.flatMap(tab => tab.terminals)
                .some(member => member.id === failedMemberId)).toBe(false);
            // A Project tab's script: a program holding the person's sign-in may not stop it, the person's one yes may.
            const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
            const question = createModalModuleMock({ confirmResult: true }).spies.confirm;
            const nativeConfirm = vi.spyOn(Modal, 'confirm').mockImplementation(question);
            context.onTestFinished(() => { nativeConfirm.mockRestore(); });
            const scriptMember = { id: crypto.randomUUID(), target: { kind: 'workspace_shell' as const, workspace,
                launch: { kind: 'package_script' as const, runTargetId: 'dev' } } };
            await act(async () => {
                expect(dispatchSessionTerminalWorkspaceCommand(projectScopeId, { type: 'open', terminal: scriptMember })).toBe(true);
            });
            const script = await startScript(buildProjectTerminalKey(scope, workspace, scriptMember.id), ownCustody);
            const byProgram = await executor.execute('machines.terminal.close', { serverId: learned.id, machineId: machine.id,
                terminalId: script.terminalId }, { ...uiContext, authority: 'account_automation', actionRequestId: crypto.randomUUID() });
            expect(byProgram, JSON.stringify(byProgram)).not.toMatchObject({ ok: true, result: { ok: true } });
            expect(script.ended()).toBe(false);
            const byPerson = await executor.execute('session.terminals.close', { scopeId: projectScopeId, terminalId: scriptMember.id },
                { ...uiContext, actionRequestId: crypto.randomUUID() });
            expect(byPerson, JSON.stringify(byPerson)).toMatchObject({ ok: true, result: { ok: true } });
            expect(question).toHaveBeenCalledTimes(1);
            expect(script.ended()).toBe(true);
            return;
        }
        const member = { id: 'embedded', target: { kind: 'workspace_shell' as const } };
        const originalState = createWorkspaceState({ id: 'original-pane', target: { kind: 'session',
            params: { id: session.id, serverId: homeId, bottom: 'terminal' } }, pinned: false, preview: true });
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: true, workflows: true, friends: false }, pages: [] });
        navigationBoundary.pathname = `/session/${session.id}`;
        navigationBoundary.params = { serverId: homeId, bottom: 'terminal' };
        const layoutKey = workspaceLayoutScopeKey({ serverId: homeId,
            accountId: requester.id, windowId: 'main' });
        const store = getStorage();
        if (targetKind === 'own-session') {
            // This journey begins at an already-readable Session. Seed the real
            // store through its fixture/producer, using the DB setup's metadata;
            // Session-route hydration is a separate owner from PTY reattachment.
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            store.getState().activateProfileScope({ serverId: homeId, accountId: requester.id });
            store.getState().applyMachines([createMachineFixture({ id: machine.id, active: true, activeAt: Date.now() })]);
            const metadata = MetadataSchema.parse(sessionMetadata);
            store.getState().applySessions([createSessionFixture({ id: session.id, serverId: homeId,
                encryptionMode: requesterMode, metadataLayoutVersion: 1,
                metadata: projectSessionSharedMetadataV1({ metadata }), ownerMetadataView: metadata })]);
        }
        const previousReadiness = store.getState().isDataReady;
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const previousLayout = workspaceLayoutsState.read(layoutKey);
        workspaceLayoutsState.set(layoutKey, serializeWorkspaceLayout(originalState));
        store.setState({ isDataReady: true });
        context.onTestFinished(() => {
            if (previousLayout === undefined) workspaceLayoutsState.remove(layoutKey);
            else workspaceLayoutsState.set(layoutKey, previousLayout);
            store.setState({ isDataReady: previousReadiness });
        });
        let navigation!: WorkspaceNavigationContextValue;
        const scopeId = createSessionPaneScopeId(session.id, homeId, 'original-pane');
        const request = { terminalKey: resolveSessionTerminalIdentity({ sessionId: session.id, scopeId, terminal: member }).terminalKey,
            cwd: database.baseDir, sessionId: session.id };
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const wrapper: React.ComponentType<React.PropsWithChildren> = ({ children }) => React.createElement(InjectedAuthProvider,
            { credentials: requesterCredentials }, React.createElement(WorkspaceProvider,
            { enabled: true, catalog, children: current => {
                navigation = current;
                return React.createElement(AppPaneProvider, null, React.createElement(DestinationInstanceHost,
                    { tabId: 'original-pane', ref: originalState.tabs['original-pane'].target,
                        pathname: navigationBoundary.pathname, focused: true, visible: true,
                        navigation: current.navigationForTab('original-pane') }, children));
            } }));
        const paneHost = await renderHook(() => useMachineTerminalActionAdmission({ terminalKey: request.terminalKey,
            machineId: machine.id, serverId: learned.id, scopeId, memberId: member.id }), { wrapper });
        context.onTestFinished(paneHost.unmount);
        expect(navigation.state.tabs['original-pane'], 'Saved layout must match the admitted Account scope before process creation').toBeDefined();
        await act(async () => {
            expect(initializeSessionTerminalWorkspaceForScope(scopeId, readSessionTerminalWorkspace(undefined))).toBe(true);
        });
        const actionId = 'machines.terminal.open' as const;
        const executor = createDefaultActionExecutor();
        const uiContext = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            serverId: learned.id, actionRequestId: crypto.randomUUID() };
        // A paired terminal has its own authentic automation credential; the app
        // deciding its retained approval still uses the requester's Account login.
        const pairedCredentials = targetKind === 'paired-terminal' ? {
            token: await auth.createToken(requester.id, { session: 'r55-paired-terminal' },
                { kind: 'terminal', authority: 'account_automation', signIn: 'new' }),
            encryption: { type: 'legacy' as const, secret: requesterSecret },
        } : null;
        if (pairedCredentials) {
            // A paired terminal works from a computer of its person's own; without one the Home cannot tell what may drive this Machine.
            const pairedSignInId = (await auth.verifyToken(pairedCredentials.token))?.signIn?.id;
            if (!pairedSignInId) throw new Error('Paired terminal sign-in missing');
            await db.machine.create({ data: { id: crypto.randomUUID(), accountId: requester.id, signInId: pairedSignInId,
                installationId: crypto.randomUUID(), active: true, metadata: codec.encodeStored(machineMetadata),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        }
        const dispatchPairedClose = async (input: unknown) => {
            if (!pairedCredentials) throw new Error('Paired terminal credentials missing');
            return await dispatchOriginalAccountAction({ actionId: 'machines.terminal.close', input, requestId: crypto.randomUUID(),
                target: { kind: 'machine', machineId: machine.id }, credentials: pairedCredentials,
                serverHttpBaseUrl: endpoint, serverIdentityId: homeId, authority: 'account_automation',
                });
        };
        const source = paneHost;
        const sourceInterest = new AbortController();
        let admissionResult: Awaited<ReturnType<ReturnType<typeof useMachineTerminalActionAdmission>['admit']>> | undefined;
        const sourceAdmission = source.getCurrent().admit(request, false, sourceInterest.signal, agentContext).then(result => {
            admissionResult = result;
            return result;
        });
        context.onTestFinished(async () => { sourceInterest.abort(); await sourceAdmission; await source.unmount(); });
        await vi.waitFor(() => expect(Boolean(readSessionTerminalWorkspaceForScope(scopeId)?.tabs.flatMap(tab => tab.terminals)
            .find(row => row.id === member.id)?.pendingActionApproval) || admissionResult !== undefined).toBe(true), { timeout: 30_000 });
        expect(admissionResult, JSON.stringify(admissionResult)).toBeUndefined();
        const artifactId = readSessionTerminalWorkspaceForScope(scopeId)!.tabs.flatMap(tab => tab.terminals)
            .find(row => row.id === member.id)!.pendingActionApproval!.artifactId;
        // Inbox navigation retires the view's receipt interest, not its retained
        // member or the original signed execution authority.
        sourceInterest.abort();
        await sourceAdmission;
        // Observe with the current Account context after real front-door
        // admission, not an earlier setup-only scope lease.
        const account = await captureLazyActionAccountContext(learned.id);
        context.onTestFinished(account.dispose);
        const pendingArtifact = await account.fetchArtifact(artifactId);
        if (!pendingArtifact || typeof pendingArtifact.body !== 'string') throw new Error('Original pending Artifact missing');
        const pendingApproval = ApprovalRequestSchema.parse(JSON.parse(pendingArtifact.body));
        expect(pendingApproval.actionArgs).toEqual({ ...request, machineId: machine.id, serverId: homeId });
        // Only the person's own App can read an encrypted guest's settings, so it brings their decision with the approval.
        if (requesterMode === 'e2ee' && requester.id !== owner.id) {
            const byAgent = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                { ...agentContext, actionRequestId: crypto.randomUUID() });
            expect(byAgent, JSON.stringify(byAgent)).toMatchObject({ ok: false });
            await saveTerminalPolicy('off');
            const switchedOff = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                { ...uiContext, actionRequestId: crypto.randomUUID() });
            expect(switchedOff, JSON.stringify(switchedOff)).toMatchObject({ ok: false, errorCode: 'action_disabled',
                details: { reason: 'disabled_by_settings' } });
            const waiting = await account.fetchArtifact(artifactId);
            expect(typeof waiting?.body === 'string' && ApprovalRequestSchema.parse(JSON.parse(waiting.body)).status).toBe('open');
            expect(spawn).not.toHaveBeenCalled();
            await saveTerminalPolicy('ask');
        }
        const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
            { ...uiContext, actionRequestId: crypto.randomUUID() });
        const decisionResult = decided.ok && decided.result && typeof decided.result === 'object' ? decided.result : null;
        const execution = decisionResult ? Reflect.get(decisionResult, 'execution') : null;
        // An approval may carry signed custody. Failure diagnostics project
        // only statuses/codes, never the retained authorization or bearer.
        const decisionSummary = { ok: decided.ok, status: decisionResult ? Reflect.get(decisionResult, 'status') : null,
            executionOk: execution && typeof execution === 'object' ? Reflect.get(execution, 'ok') : null,
            errorCode: decided.ok ? execution && typeof execution === 'object' ? Reflect.get(execution, 'errorCode') : null : decided.errorCode,
            physicalBirths: spawn.mock.calls.length,
        };
        expect(decisionSummary, JSON.stringify([decisionSummary, decided.ok ? null : decided, actionHttp]).slice(0, 3000)).toMatchObject({ ok: true, status: 'executed', executionOk: true });
        if (requester.id !== owner.id) expect(actionHttp).toContainEqual({ path: '/v1/actions/approval.request.decide/execution-authorization', status: 200 });
        expect(actionHttp).toContainEqual({ path: '/v1/actions/approval.request.decide', status: 200 });
        const artifact = await account.fetchArtifact(artifactId);
        if (!artifact || typeof artifact.body !== 'string') throw new Error('Executed original Artifact missing');
        const approval = ApprovalRequestSchema.parse(JSON.parse(artifact.body));
        expect(approval.actionArgs).toBeNull();
        expect(approval.v === 2 && approval.executionOriginV1).toEqual(pendingApproval.v === 2 && pendingApproval.executionOriginV1);
        const outputSchema = getActionSpec(actionId).outputSchema;
        if (!outputSchema) throw new Error('Terminal Action output schema missing');
        const receipt = DaemonTerminalEnsureResponseSchema.parse(outputSchema.parse(approval.execution?.result));
        expect(receipt).toMatchObject({ ok: true, terminalId: expect.any(String), reused: false });
        if (!receipt.ok) throw new Error('Expected a physical terminal receipt');
        const settled: unknown[] = [];
        if (approval.v !== 2) throw new Error('Original execution origin missing');
        const nativeGuard = createCliActionDeps({ token: requesterToken, credentials: { token: requesterToken, encryption: null },
            sessionId: session.id, serverId: homeId, serverHttpBaseUrl: endpoint, mode: 'plain', ctx: null,
            machineActionDirectTargetTransport: { machineId: machine.id,
                invoke: (method: string, payload: unknown, options?: Parameters<RpcHandlerManager['invokeLocal']>[2]) => installed.getPeerMediationMachineRpcHandlerManager().invokeLocal(method, payload, options) } });
        // Refute a broad alias bypass at the native owner. These are restrictive
        // mutations of the actual verified replay origin, never public UI scope.
        const retainedContext = { surface: approval.executionOriginV1.surface, authority: approval.executionOriginV1.authority,
            serverId: approval.executionOriginV1.serverId, serverIdentityId: approval.executionOriginV1.serverIdentityId,
            executionRunTargetMachineId: approval.executionOriginV1.machineId, bypassApprovals: true };
        for (const refused of [
            { input: { machineId: machine.id, serverId: 'unrelated-creator-profile' }, context: retainedContext },
            { input: { machineId: machine.id, serverId: learned.id }, context: { ...retainedContext, serverIdentityId: 'srv_foreign_home' } },
            { input: { machineId: 'foreign-machine', serverId: learned.id }, context: retainedContext },
        ]) {
            await expect(nativeGuard.machineTerminalAction!({ actionId: 'machines.terminal.list', ...refused }))
                .rejects.toMatchObject({ rpcErrorCode: 'server_scope_mismatch' });
        }
        const continuation = createActionApprovalContinuation({ artifactId, actionId, scope: account.accountLifetime.scope,
            expectedRequestId: approval.executionOriginV1.requestId,
            expectedExecutionOrigin: approval.executionOriginV1,
            onSucceeded: value => { settled.push(value); }, onFailed: code => { throw new Error(code); } });
        expect(await continuation.onExecuted(artifact)).toBe('consumed');
        expect(settled).toEqual([receipt]);
        const custody = lifecycle.getFiniteTerminalSessions().getCustody(receipt.terminalId);
        const custodySummary = { physicalBirths: spawn.mock.calls.length,
            retainedTerminals: lifecycle.getFiniteTerminalSessions().list().length,
            kind: custody?.kind ?? 'unqualified',
            originalRequester: custody?.requesterAccountId === requester.id };
        expect(custodySummary, JSON.stringify(custodySummary)).toMatchObject({ physicalBirths: 1,
            retainedTerminals: 1, kind: 'session', originalRequester: true });
        const census = await executor.execute('machines.terminal.list', { machineId: machine.id, serverId: learned.id }, uiContext);
        expect(census).toMatchObject({ ok: true, result: { ok: true, terminals: [{ terminalId: receipt.terminalId,
            terminalKey: request.terminalKey, cwd: request.cwd, sessionId: request.sessionId }] } });
        // The pane/member outlives its view. Both the returning view and its
        // remount recover actual requester custody through the real census;
        // neither carries a cached process id nor asks to approve another open.
        for (const mount of targetKind === 'paired-terminal' ? [] : ['selected-recipient', 'selected-return', 'returning', 'reopened', 'phone-pane-params', 'cold-alias', 'phone-terminal', 'wide-terminal', 'wide-chat', 'phone-remount'] as const) {
            const href = buildScopedSessionRouteHref({ sessionId: session.id,
                serverId: mount === 'reopened' ? homeId : browserProfileId });
            let coldHost: typeof paneHost | undefined;
            if (mount.startsWith('selected-')) {
                // A pane recipient owns a different destination window instance,
                // while its selected slot retains the source's exact scope/member.
            } else if (mount === 'returning') {
                // ApprovalSessionContextCard uses the Expo URL ingress. Its
                // return omits the original pane's bottom=terminal presentation.
                await act(async () => { expect(navigation.openHref(`/inbox?item=${encodeURIComponent(`approval:${learned.id}:${artifactId}`)}`)).toBe(true); });
                // Browser reload/restore uses the actual local layout producer.
                const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
                expect(parseWorkspaceLayout(workspaceLayoutsState.read(layoutKey))?.tabs['original-pane']).toBeDefined();
                expect(navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId].target.kind).toBe('inbox');
                // ApprovalSessionContextCard imports Expo's router directly.
                // Deliver its produced bare URL through real provider adoption.
                expoRouter.push(href);
                await paneHost.rerender();
            } else if (mount === 'reopened') {
                // Session-list rows live in the app rail, alongside an ordinary destination pane.
                await act(async () => { expect(navigation.openHref('/projects')).toBe(true); });
                await act(async () => { expect(navigation.openHref(href)).toBe(true); });
            } else if (mount === 'phone-pane-params') {
                // R66 remains on /session/<id>: the cockpit adds its Terminal
                // selection to the retained desktop bottom-pane parameters.
                expoRouter.push(`${href}&bottom=terminal&right=terminal`);
                await paneHost.rerender();
            } else if (mount === 'cold-alias') {
                // Full reload: retire the provider, round-trip its actual saved
                // layout and mount from the alias URL with terminal presentation.
                await paneHost.unmount();
                const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
                workspaceLayoutsState.set(layoutKey, JSON.parse(JSON.stringify(workspaceLayoutsState.read(layoutKey))));
                expect(parseWorkspaceLayout(workspaceLayoutsState.read(layoutKey))?.tabs['original-pane'])
                    .toMatchObject({ preview: false, target: { params: { serverId: homeId, bottom: 'terminal' } } });
                expoRouter.push(`${href}&bottom=terminal`);
                coldHost = await renderHook(() => useMachineTerminalActionAdmission({ terminalKey: request.terminalKey,
                    machineId: machine.id, serverId: learned.id, scopeId, memberId: member.id }), { wrapper });
                context.onTestFinished(coldHost.unmount);
            } else {
                // Width/route remounts re-admit the phone Terminal child URL,
                // then the desktop Session URL, through the real provider.
                const terminalHref = mount === 'wide-chat'
                    ? `${href}&mobileSurface=chat`
                    : mount === 'wide-terminal'
                    ? `${href}&bottom=terminal&right=terminal`
                    : `/session/${session.id}/terminal?serverId=${browserProfileId}&bottom=terminal&right=terminal`;
                expoRouter.push(terminalHref);
                coldHost = await renderHook(() => null, { wrapper });
                context.onTestFinished(coldHost.unmount);
            }
            const pane = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            expect.soft(pane.id, 'Route remount must retain the original pane before return adoption').toBe('original-pane');
            const returningScope = createSessionPaneScopeId(session.id, pane.target.params.serverId, pane.id);
            expect.soft(returningScope, 'The retained pane must keep its terminal workspace').toBe(scopeId);
            expect.soft(resolveSessionTerminalIdentity({ sessionId: session.id, scopeId: returningScope, terminal: member }).terminalKey)
                .toBe(request.terminalKey);
            const returningRequest = { ...request, terminalKey: resolveSessionTerminalIdentity({ sessionId: session.id,
                scopeId: returningScope, terminal: member }).terminalKey };
            const driverWrapper: React.ComponentType<React.PropsWithChildren> = ({ children }) => React.createElement(InjectedAuthProvider,
                { credentials: requesterCredentials }, React.createElement(AppPaneProvider, null,
                React.createElement(DestinationInstanceHost,
                    { tabId: mount === 'selected-recipient' ? 'recipient-instance' : pane.id, ref: pane.target, pathname: navigationBoundary.pathname, focused: true, visible: true,
                        navigation: navigation.navigationForTab(pane.id) }, children)));
            if (targetKind === 'own-session') {
                // Use the actual renderer controller and request producer, including
                // its ready/resize lifecycle rather than manually invoking admission.
                const renderer = await renderHook(() => {
                    const driverScope = useRegisterSessionPaneDriver(session.id, pane.target.params.serverId, undefined,
                        mount.startsWith('selected-') ? { scopeId } : undefined);
                    expect(driverScope).toBe(scopeId);
                    const identity = resolveSessionTerminalIdentity({ sessionId: session.id, scopeId: driverScope, terminal: member });
                    return useSessionEmbeddedTerminalPaneModel({ sessionId: session.id, scopeId: driverScope,
                        currentDockLocation: mount.startsWith('phone') ? 'sidebar' : 'bottom',
                        terminal: member, terminalIdentity: identity, focused: true }).controller;
                }, { wrapper: driverWrapper });
                try {
                    await act(async () => { renderer.getCurrent().onReady(mount.startsWith('phone') ? 42 : 160, 24); });
                    await vi.waitFor(() => expect(renderer.getCurrent().terminalId !== null
                        || renderer.getCurrent().approvalPending || renderer.getCurrent().status === 'error').toBe(true), { timeout: 30_000 });
                    expect(renderer.getCurrent(), mount).toMatchObject({ terminalId: receipt.terminalId,
                        approvalPending: false, error: null });
                    expect(await countRequesterApprovals()).toBe(1);
                } finally { await renderer.unmount(); }
            }
            const hook = await renderHook(() => {
                const driverScope = useRegisterSessionPaneDriver(session.id, pane.target.params.serverId, undefined,
                    mount.startsWith('selected-') ? { scopeId } : undefined);
                expect.soft(driverScope).toBe(scopeId);
                const identity = resolveSessionTerminalIdentity({ sessionId: session.id, scopeId: driverScope, terminal: member });
                return useMachineTerminalActionAdmission({ terminalKey: identity.terminalKey,
                    machineId: machine.id, serverId: learned.id, scopeId: driverScope, memberId: member.id });
            }, { wrapper: driverWrapper });
            const interest = new AbortController();
            let observed: Awaited<ReturnType<ReturnType<typeof useMachineTerminalActionAdmission>['admit']>> | undefined;
            const admission = hook.getCurrent().admit(returningRequest, false, interest.signal).then(value => { observed = value; return value; });
            try {
                await vi.waitFor(() => expect(observed !== undefined || hook.getCurrent().approvalPending).toBe(true), { timeout: 30_000 });
                expect(observed, mount).toEqual({ ok: true, terminalId: receipt.terminalId, reused: true });
                expect(hook.getCurrent().approvalPending).toBe(false);
                expect(await countRequesterApprovals()).toBe(1);
            } finally { interest.abort(); await admission; await hook.unmount(); await coldHost?.unmount(); }
        }
        expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(1);
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(await countRequesterApprovals()).toBe(1);
        const exit = lifecycle.getFiniteTerminalSessions().waitForExit({ terminalId: receipt.terminalId });
        const closeInput = { serverId: targetKind === 'own-session' ? daemonProfileId : homeId,
            machineId: machine.id, terminalId: receipt.terminalId };
        // C12 cleanup originated at the CLI Account carrier, then replayed its exact
        // original approval. An own-Machine UI direct close is a different ingress.
        const closed = pairedCredentials ? await dispatchPairedClose(closeInput) : targetKind === 'own-session'
            ? await createCliActionExecutorFromCredentials({ credentials: cliCredentials, serverId: daemonProfileId,
                serverApiUrl: endpoint, pluginActionExecutionOwner: 'current_process' })
                .execute('machines.terminal.close', closeInput, { surface: 'cli', authority: 'present_user',
                    actionCaller: { kind: 'host' }, serverId: daemonProfileId, actionRequestId: crypto.randomUUID() })
            : await executor.execute('machines.terminal.close', closeInput, { ...agentContext, actionRequestId: crypto.randomUUID() });
        if (!closed.ok) throw new Error(`Session close approval refused: ${closed.errorCode}`);
        expect(closed, JSON.stringify(closed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        const closeApproval = ActionApprovalRequestCreatedResultSchema.parse(closed.result);
        if (pairedCredentials) {
            const pendingCloseArtifact = await account.fetchArtifact(closeApproval.artifactId);
            if (typeof pendingCloseArtifact?.body !== 'string') throw new Error('Paired terminal close Artifact missing');
            const pendingClose = ApprovalRequestSchema.parse(JSON.parse(pendingCloseArtifact.body));
            if (pendingClose.v !== 2) throw new Error('Paired terminal execution origin missing');
            const origin = pendingClose.executionOriginV1;
            const authorization = origin.externalActionExecutionAuthorization;
            if (!authorization) throw new Error('Paired terminal signed root missing');
            expect(authorization.binding).toMatchObject({ authentication: { kind: 'terminal' },
                accountId: requester.id, custodianAccountId: owner.id, machineId: machine.id,
                installationId: installation.installationId });
            expect(authorization.requesterAccountContext).toBeUndefined();
            // Restrictive mutations of the real stored proof cannot borrow the
            // deciding Account's custody or close the retained requester PTY.
            const otherClose = ActionApprovalRequestCreatedResultSchema.parse(await dispatchPairedClose(closeInput)
                .then(result => result.ok ? result.result : result));
            const otherCloseArtifact = await account.fetchArtifact(otherClose.artifactId);
            const otherCloseRequest = ApprovalRequestSchema.parse(JSON.parse(String(otherCloseArtifact?.body)));
            const otherKey = otherCloseRequest.v === 2
                ? otherCloseRequest.executionOriginV1.externalActionExecutionAuthorization?.invocationTransportKey : undefined;
            if (!otherKey) throw new Error('Second paired close carries no key');
            for (const foreignBinding of [{ accountId: owner.id }, { installationId: crypto.randomUUID() }, { invocationTransportKey: otherKey }]) {
                const { invocationTransportKey } = authorization;
                const foreign = { ...pendingClose, executionOriginV1: { ...origin,
                    ...('accountId' in foreignBinding ? { accountId: foreignBinding.accountId } : {}),
                    externalActionExecutionAuthorization: { ...authorization,
                        ...('invocationTransportKey' in foreignBinding ? foreignBinding
                            : { binding: { ...authorization.binding, ...foreignBinding } }),
                        ...(invocationTransportKey && 'installationId' in foreignBinding
                            ? { invocationTransportKey: { ...invocationTransportKey, ...foreignBinding } } : {}) } } };
                // The header is the untouched Ask's; a stored body is whatever a tampering writer put there.
                const foreignArtifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(pendingClose), JSON.stringify(foreign));
                try {
                    const refused = await executor.execute('approval.request.decide', { artifactId: foreignArtifactId, decision: 'approve' },
                        { ...uiContext, actionRequestId: crypto.randomUUID() });
                    // An Ask whose sealed request names another Account is no readable Ask at all.
                    expect(refused).toMatchObject('accountId' in foreignBinding ? { ok: false, errorCode: 'approval_not_found' }
                        : { ok: true, result: { status: 'failed', execution: { ok: false, effectAttempted: false,
                            errorCode: 'installationId' in foreignBinding ? 'invalid_token' : 'approval_stale' } } });
                    expect(lifecycle.getFiniteTerminalSessions().list()).toMatchObject([{ terminalId: receipt.terminalId }]);
                } finally { await account.workflowArtifacts.delete(foreignArtifactId); }
            }
        }
        if (targetKind === 'own-session') {
            const originalCloseArtifact = await account.fetchArtifact(closeApproval.artifactId);
            if (typeof originalCloseArtifact?.body !== 'string') throw new Error('Original CLI close Artifact missing');
            const originalClose = ApprovalRequestSchema.parse(JSON.parse(originalCloseArtifact.body));
            // The person's own daemon opened this Ask itself, so it names them, their Home and Machine without a Home-signed root.
            if (originalClose.v !== 2) throw new Error('Original CLI close origin missing');
            expect(originalClose.executionOriginV1).toMatchObject({ surface: 'cli', accountId: owner.id,
                serverIdentityId: homeId, machineId: machine.id });
            const conflictingTarget = await createCliActionExecutorFromCredentials({ credentials: cliCredentials,
                serverId: daemonProfileId, serverApiUrl: endpoint, pluginActionExecutionOwner: 'current_process' })
                .execute('machines.terminal.close', { ...closeInput, machineId: crypto.randomUUID() }, {
                    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
                    serverId: daemonProfileId, externalActionTarget: { kind: 'machine', machineId: machine.id } });
            // No Ask can name one Machine and target another.
            expect(conflictingTarget).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
            expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(1);
        }
        // The encrypted guest answers this Ask from their own signed-in CLI: another person's Machine can't open it by itself.
        let guestCli: ReturnType<typeof createCliActionExecutorFromCredentials> | undefined;
        if (requesterMode === 'e2ee' && targetKind === 'session') {
            const guestProfileId = `${daemonProfileId}-guest`;
            await writeStoredCredentialsForServerId(guestProfileId, { token: requesterToken,
                encryption: { type: 'legacy', secret: requesterSecret } });
            const guestCredentials = await readStoredCredentialsForServerId(guestProfileId);
            if (!guestCredentials) throw new Error('Stored guest CLI credential missing');
            guestCli = createCliActionExecutorFromCredentials({ credentials: guestCredentials,
                readCredentials: async () => guestCredentials, externalActionClient: true,
                serverId: homeId, serverIdentityId: homeId, serverApiUrl: endpoint });
        }
        const readCloseAsk = async () => {
            const stored = await account.fetchArtifact(closeApproval.artifactId);
            return ApprovalRequestSchema.parse(JSON.parse(String(stored?.body)));
        };
        const decideInGuestCli = (cli: NonNullable<typeof guestCli>, authority: 'present_user' | 'account_automation' = 'present_user') =>
            cli.execute('approval.request.decide', { artifactId: closeApproval.artifactId, decision: 'approve' }, {
                surface: 'cli', authority, actionCaller: { kind: 'host' }, runtimeAccountId: requester.id,
                serverId: homeId, serverIdentityId: homeId, actionRequestId: crypto.randomUUID(),
                ...(authority === 'present_user' ? { presentUserConfirmation: { actionId: 'approval.request.decide' as const } } : {}) });
        if (guestCli) {
            // A background program holding the same sign-in can't decide, and an Action switched off since stays refused.
            const byProgram = await decideInGuestCli(guestCli, 'account_automation');
            expect(byProgram, JSON.stringify(byProgram)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
            expect((await readCloseAsk()).status).toBe('open');
            await saveTerminalPolicy('ask', 'off');
            const switchedOff = await decideInGuestCli(guestCli);
            expect(switchedOff, JSON.stringify(switchedOff)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect((await readCloseAsk()).status).toBe('open');
            await saveTerminalPolicy('ask');
            expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(1);
            // The owner's Machine runs the approved close, then the connection breaks before the CLI hears of it.
            let dropped = 0;
            app.server.prependListener('request', (incoming, outgoing) => {
                if (dropped || incoming.url !== '/v1/actions/approval.request.decide') return;
                dropped += 1;
                outgoing.end = () => outgoing.destroy();
            });
            const unheard = await decideInGuestCli(guestCli);
            expect(dropped).toBe(1);
            expect(unheard, JSON.stringify(unheard)).toMatchObject({ ok: false });
            expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(0);
        }
        const closeAskBeforeAnswer = guestCli ? await readCloseAsk() : null;
        const decision = guestCli
            ? await decideInGuestCli(guestCli)
            : targetKind === 'own-session'
            ? await createCliActionExecutorFromCredentials({ credentials: cliCredentials, serverId: daemonProfileId,
                serverApiUrl: endpoint, pluginActionExecutionOwner: 'current_process' })
                .execute('approval.request.decide', { artifactId: closeApproval.artifactId, decision: 'approve' }, {
                    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: daemonProfileId,
                    actionRequestId: crypto.randomUUID(), presentUserConfirmation: { actionId: 'approval.request.decide' } })
            : await executor.execute('approval.request.decide', { artifactId: closeApproval.artifactId, decision: 'approve' },
                { ...uiContext, actionRequestId: crypto.randomUUID(), presentUserConfirmation: { actionId: 'approval.request.decide' } });
        const closeDecisionResult = decision.ok && decision.result && typeof decision.result === 'object' ? decision.result : null;
        const closeDecisionExecution = closeDecisionResult ? Reflect.get(closeDecisionResult, 'execution') : null;
        const decisionShape = { ok: decision.ok, status: closeDecisionResult ? Reflect.get(closeDecisionResult, 'status') : null,
            executionOk: closeDecisionExecution && typeof closeDecisionExecution === 'object' ? Reflect.get(closeDecisionExecution, 'ok') : null,
            errorCode: !decision.ok ? decision.errorCode : closeDecisionExecution && typeof closeDecisionExecution === 'object'
                ? Reflect.get(closeDecisionExecution, 'errorCode') : null };
        expect(decisionShape, JSON.stringify(decisionShape)).toMatchObject({ ok: true, status: 'executed', executionOk: true });
        // Approving again after the lost answer reports the one run that happened; it doesn't start another.
        if (closeAskBeforeAnswer) expect(await readCloseAsk()).toEqual(closeAskBeforeAnswer);
        const closeArtifact = await account.fetchArtifact(closeApproval.artifactId);
        if (!closeArtifact || typeof closeArtifact.body !== 'string') throw new Error('Session close receipt missing');
        const closeRequest = ApprovalRequestSchema.parse(JSON.parse(closeArtifact.body));
        expect(DaemonTerminalCloseResponseSchema.parse(getActionSpec('machines.terminal.close').outputSchema!.parse(closeRequest.execution?.result)))
            .toEqual({ ok: true });
        expect(await exit).toMatchObject({ kind: 'exited' });
        expect(lifecycle.getFiniteTerminalSessions().list()).toHaveLength(0);
    }, 180_000);
});
