import {  } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import axios from 'axios';
import { beforeEach, afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent, MachineServicesListResultV1Schema, DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, parseAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { db } from '../../../../../../server/sources/storage/db';
import { inTx } from '../../../../../../server/sources/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../../server/sources/testkit/lightSqliteHarness';
import { eventRouter } from '../../../../../../server/sources/app/events/connectionEventRouter';
import { evaluateAccountStoredContentCompatibility } from '../../../../../../server/sources/app/clientCompatibility/accountStoredContentCompatibility';
import { createSocketRoomDiscoveryHarness } from '../../../../../../server/sources/app/api/testkit/socketHarness';
import { forwardRpcCall } from '../../../../../../server/sources/app/api/socket/rpc/forwardRpcCall';
import { removeMachineAccessGrantInTx, resolveMachineAdmission } from '../../../../../../server/sources/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '../../../../../../server/sources/testkit/machineAccessGrant.testkit';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerMachineAccessLossReceiver } from '@/daemon/externalActions/registerMachineAccessLossReceiver';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { authorizeResolvedProjectExecLaunchForHost, createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { ApiMachineClient } from '@/api/apiMachine';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationVerifyResponseV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1, usesManagedControllerExternalActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { logger } from '@/ui/logger';
import { adoptServerProfileHomeConnectionDescriptor, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Runs beside the Service owner because it needs the native process helper, which only CLI test runs build.
describe('Machine custody over a member Service', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-member-service-custody-', initAuth: true, initEncrypt: false, initFiles: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_filesystem_held_owner', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('lets the Machine custodian see and stop a removed member running Service without widening Manage visibility', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        let machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: 'service-host', platform: process.platform, happyCliVersion: 'test',
                homeDir: '/fixture', happyHomeDir: '/fixture/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        for (const [accountId, level] of [[member.id, 'view'], [manager.id, 'admin']] as const) {
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
                principal: { kind: 'account', accountId }, level }))).toMatchObject({ kind: 'saved' });
        }
        const directory = join(harness.baseDir, `service-owner-${machine.id}`);
        const homeId = 'srv_requester_service_custody';
        const endpoint = 'https://requester-service-custody.test';
        const token = (accountId: string, terminal = false) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
            provenance: { v: 1, kind: terminal ? 'terminal' : 'account',
                authority: terminal ? 'account_automation' : 'present_user' } })).toString('base64url')}.signature`;
        // Installed daemon sign-in uses its terminal credential. Each incoming
        // present-person Action still seals that actor's separate Account token.
        const credentials = { token: token(custodian.id, true), encryption: null };
        // This fixture exercises Service custody, with the custodian's deliberate
        // UI Stop preference served by the real Account-settings reader.
        const custodianSettings = { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {},
            approvalWaivedSurfaces: { 'localServices.actions.stopManaged': ['ui'] } }) };
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(async () => { await channel.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
        type ServiceAction = 'machines.services.list' | 'localServices.actions.stopManaged';
        const authorizations = new Map<string, ExternalActionExecutionAuthorizationV1>();
        const homeRequests: Array<Readonly<{ method: 'GET' | 'POST'; path: string }>> = [];
        // Substitute authenticated Home HTTP only. Membership and each fresh
        // authorization decision use the real server's database-backed owner.
        vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
            const path = new URL(String(url)).pathname;
            homeRequests.push({ method: 'GET', path });
            if (path === '/v1/account/profile') {
                const account = [custodian, member, manager].find(candidate =>
                    options?.headers?.Authorization === `Bearer ${token(candidate.id)}`
                    || candidate.id === custodian.id && options?.headers?.Authorization === `Bearer ${credentials.token}`);
                if (!account) throw new Error('Unexpected Account credentials');
                return { status: 200, data: { id: account.id } };
            }
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain',
                v: options?.headers?.Authorization === `Bearer ${token(custodian.id)}` ? custodianSettings : {} }, version: 1 } };
            throw new Error(`Unexpected Home read: ${path}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, _body, options) => {
            const path = new URL(String(url)).pathname;
            homeRequests.push({ method: 'POST', path });
            if (!path.endsWith('/execution-authorization/verify')) throw new Error(`Unexpected Home write: ${path}`);
            const authorization = authorizations.get(String(options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]));
            if (!authorization) throw new Error('Unexpected execution authorization');
            const admission = await resolveMachineAdmission({ actorAccountId: authorization.binding.accountId,
                machineId: authorization.binding.machineId, actionId: authorization.binding.actionId, requireOnline: true });
            return { status: admission.kind === 'admitted' ? 200 : 403,
                data: admission.kind === 'admitted' ? ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true })
                    : { error: 'access_denied' } };
        });
        // First-use Service restoration reads the installed Account's deployment
        // inventory through Axios's generic request method, rather than get/post.
        vi.spyOn(axios, 'request').mockImplementation(async options => {
            const path = new URL(String(options.url)).pathname;
            if (options.method === 'GET' && path === '/v1/deployments/environments') {
                homeRequests.push({ method: 'GET', path });
                expect(options.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
                return { status: 200, data: DeploymentEnvironmentListResultV1Schema.parse({ ok: true,
                    items: [], nextCursor: null, runtimeTargetLinks: [], coverage: 'complete' }) };
            }
            throw new Error(`Unexpected Home request: ${options.method} ${path}`);
        });
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
            const path = new URL(String(url)).pathname;
            homeRequests.push({ method: 'GET', path });
            if (path === '/v1/account/profile') {
                const authorization = new Headers(options?.headers).get('Authorization');
                const account = [custodian, member, manager].find(candidate => authorization === `Bearer ${token(candidate.id)}`
                    || candidate.id === custodian.id && authorization === `Bearer ${credentials.token}`);
                if (!account) throw new Error('Unexpected Account credentials');
                return Response.json({ id: account.id });
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({
                features: { localServices: { enabled: true, inventory: { enabled: true },
                    managed: { enabled: true }, actions: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            throw new Error(`Unexpected Home fetch: ${path}`);
        }));
        let apiMachine!: ApiMachineClient;
        const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory,
            activeServerDir: join(directory, 'servers', homeId), serverId: homeId, serverHttpBaseUrl: endpoint,
            machineId: machine.id, custodianAccountId: custodian.id, credentials,
            connectedServicesMaterializationBaseDir: join(directory, 'connected-services'), registry: new ConnectedServiceRuntimeRegistry(),
            trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
            getApiMachineForSessions: () => apiMachine,
            beforeStartup: async () => {
                await writeStoredCredentialsForServerId(homeId, credentials);
                const installation = await readOrCreateInstallationIdentity();
                machine = await db.machine.update({ where: { id: machine.id }, data: { installationId: installation.installationId } });
                await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: homeId, createIfMissing: true,
                    suggestedName: 'Service Home', webappUrl: endpoint, observation: 'exact',
                    descriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: homeId,
                        canonicalServerUrl: endpoint, revision: 1, endpoints: [{ kind: 'https', url: endpoint }] }) });
                expect(await resolveServerProfileHomeIdentityId(homeId)).toBe(homeId);
                apiMachine = new ApiMachineClient(credentials.token, { id: machine.id, installationId: installation.installationId,
                    encryptionMode: 'plain', metadata: { host: 'service-host', platform: process.platform,
                        happyCliVersion: 'test', homeDir: directory, happyHomeDir: directory },
                    metadataVersion: 1, daemonState: null, daemonStateVersion: 0 });
            }, startup: { pluginRuntimeController: pluginReloadController,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: homeId }) },
        });
        onTestFinished(() => host.dispose());
        onTestFinished(() => apiMachine.shutdown());
        const installation = host.installation!;
        const ingress = host.runtime.externalActionIngressOwner!;
        apiMachine.setRPCHandlers({ spawnSession: async () => { throw new Error('No Session launch expected'); },
            stopSession: async () => false, requestShutdown() {} }, { externalActionIngressOwner: ingress });
        const fixture = await createAdmittedPluginRuntimeFixture({ happyHomeDir: directory,
            controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        onTestFinished(() => fixture.dispose());
        const serviceOwner = fixture.registry.projectManagedServices;
        const target = { serverId: homeId, machineId: machine.id };
        const phaseLog = vi.spyOn(logger, 'warnLocalFile');
        const failureDiagnostic = (phase: string, result: unknown) => JSON.stringify({ phase,
            errorCode: result && typeof result === 'object' ? Reflect.get(result, 'errorCode') : undefined,
            runtimeReason: result && typeof result === 'object' && Reflect.get(result, 'errorCode') === 'runtime_action_disabled'
                && typeof Reflect.get(result, 'error') === 'string'
                && Reflect.get(result, 'error').startsWith('runtime_action_disabled:localServices:')
                ? Reflect.get(result, 'error') : undefined,
            failures: phaseLog.mock.calls.flatMap(([name, detail]) => name === '[external-action-phase]'
                && detail !== null && typeof detail === 'object' ? [{ phase: Reflect.get(detail, 'phase'),
                    errorClass: Reflect.get(detail, 'errorClass'), refusalBranch: Reflect.get(detail, 'refusalBranch'),
                    httpStatus: Reflect.get(detail, 'httpStatus') }] : []), homeRequests });
        const createInvocation = async (actor: string, actionId: ServiceAction, input: unknown) => {
            const admission = await resolveMachineAdmission({ actorAccountId: actor, machineId: machine.id,
                actionId, requireOnline: true });
            if (admission.kind !== 'admitted') throw new Error('Expected current Service admission');
            const requestId = randomUUID();
            const envelope = { v: 1 as const, requestId, target: { kind: 'machine' as const, machineId: machine.id }, input };
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `service-custody-${requestId}`, binding: {
                accountId: actor, custodianAccountId: custodian.id, authentication: { kind: 'account', tokenEpoch: 0 },
                accountEncryptionMode: 'plain', admittedMachineRole: admission.role, machineId: machine.id, installationId: installation.installationId,
                serverIdentityId: homeId, actionId, requestId, target: envelope.target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
            authorizations.set(authorization.token, authorization);
            return { admission, envelope, authorization };
        };
        const invoke = async (actor: string, actionId: ServiceAction, input: unknown) => {
            const { admission, envelope, authorization } = await createInvocation(actor, actionId, input);
            const invocation = { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const };
            const recipient = await readOwnInstallationRecipient(installation);
            const boxed = usesManagedControllerExternalActionCodecV1(authorization.binding)
                ? sealManagedControllerActionCodecV1({ authorization, invocation, ...recipient,
                    material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) }, randomBytes: tweetnacl.randomBytes })
                : sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
                    invocation, ...recipient, credentials: { token: token(actor) }, randomBytes: tweetnacl.randomBytes });
            const projected = usesManagedControllerExternalActionCodecV1(boxed.binding)
                ? await projectExternalActionRequesterHttpAuthorization({ authorization: boxed,
                    serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, target: envelope.target,
                    installationId: installation.installationId, privateKey: decodeBase64(installation.privateKey, 'base64url') })
                : boxed;
            if (!projected) throw new Error('Expected authenticated requester HTTP projection');
            const { kind: _admittedKind, ...machineAdmission } = admission;
            const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope,
                principal: { accountId: actor, authentication: { kind: 'account', tokenEpoch: 0 }, authority: 'present_user' },
                executionAuthorization: projected, currentMachineId: machine.id, currentAccountId: custodian.id,
                currentInstallationId: installation.installationId, currentServerId: homeId,
                currentServerHttpBaseUrl: endpoint, surface: 'ui', signal: new AbortController().signal,
                machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse(machineAdmission),
                verifyMachineAdmissionCurrent: async () => {
                    const current = await resolveMachineAdmission({ actorAccountId: actor, machineId: machine.id,
                        actionId, requireOnline: true });
                    return current.kind === 'admitted' && current.installationId === admission.installationId;
                },
                // Signature/currentness is the authenticated Home boundary substituted above.
                verifyExecutionAuthorization: async ({ authorization: carried }) => authorizations.has(carried.token),
                externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
                prepareRequesterAccountContext: ingress.prepareRequesterAccountContext,
                executor: ingress.executor, resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
                invokeResource: (method, request, context) => apiMachine.invokeLocalMachineAction(method, request, {
                    signal: context.signal, localActionContext: context.localActionContext, rpcContext: context,
                }),
            });
            return result.kind === 'response' && result.response.v === 1 ? result.response.execution : result;
        };
        const root = process.cwd();
        const workspace = { id: randomUUID(), ...target, rootPath: root, createdAtMs: 1 };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: 'member-worker' } };
        const serviceId = `project:${workspace.id}:manifest:member-worker`;
        const reviewedEffectDigest = 'admitted-member-worker';
        let stopSeededService: (() => Promise<void>) | undefined;
        try {
            // Seed already admitted work through its real process/supervisor owner.
            // This test's authority boundary is grant withdrawal and the next owner request.
            const service = await serviceOwner.superviseProject({ kind: 'workspace', workspace, declaration, cwd: root, serviceId,
                requester: { ...target, accountId: member.id, installationId: machine.installationId! },
                specIdentity: reviewedEffectDigest, isCurrent: () => true,
                processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
                authorizeLaunch: ({ signal }) => authorizeResolvedProjectExecLaunchForHost({ signal, assertCurrent() {},
                    projectLaunch: { status: 'ready', reviewedEffectDigest, toolchain: { selection: { kind: 'host' }, root,
                        platform: process.platform, io: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }) } },
                    launch: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: root, env: {}, release() {} } }),
            });
            stopSeededService = async () => { await service.stop(); };
            const stop = { requestId: randomUUID(), action: 'stop_managed' as const, force: false,
                target: { kind: 'managed_service' as const, machineId: machine.id, managedServiceId: service.instanceId,
                    workspaceId: workspace.id, cwd: root, declaration } };
            const confirmedStop = { ...stop, confirmationNonce: createLocalServiceActionConfirmationNonceV1(stop) };
            const memberStop = await createInvocation(member.id, 'localServices.actions.stopManaged', confirmedStop);
            const rpc = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain', logger: () => {},
                authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: machine.id,
                    resolveCustodianAccountId: async () => custodian.id, resolveInstallationId: () => machine.installationId,
                    verifyMachineAdmission: async input => {
                        const current = await resolveMachineAdmission({ actorAccountId: input.context.actorAccountId, machineId: machine.id,
                            rpcMethod: RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS, requireOnline: true });
                        return current.kind === 'admitted' && current.installationId === input.context.installationId;
                    } }) });
            registerMachineAccessLossReceiver(rpc, { ...target, resolveInstallationId: () => machine.installationId });
            let settle!: (result: unknown) => void;
            const settled = new Promise<unknown>(resolve => { settle = resolve; });
            const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
            const receiver = { id: 'service-custody-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
                machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
                accountStoredContentCompatibility: evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                    accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                })) }, timeout: () => ({
                    emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => rpc.handleRequest(request),
                }) };
            const io = createSocketRoomDiscoveryHarness(async room =>
                room === receiver.id || room === `rpc:${custodian.id}:${method}` ? [receiver] : []);
            eventRouter.setIo(io, { forwardRpc: async request => {
                const result = await forwardRpcCall({ io, ...request });
                // Observe the actual forward outcome too, so a refused network
                // fixture fails here instead of waiting for an impossible ACK.
                settle(result);
                return result;
            } });
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
                principal: { kind: 'account', accountId: member.id } }))).toMatchObject({ kind: 'removed' });
            expect(await settled).toMatchObject({ ok: true, result: { kind: 'settled' } });
            expect(service.snapshot().state).toBe('running');
            expect(await resolveMachineAdmission({ actorAccountId: member.id, machineId: machine.id,
                actionId: 'localServices.actions.stopManaged', requireOnline: true })).toEqual({ kind: 'denied', code: 'access_denied' });
            expect(service.snapshot().state).toBe('running');

            const manageAdmission = await resolveMachineAdmission({ actorAccountId: manager.id, machineId: machine.id,
                requiredRole: 'manage', requireOnline: true });
            expect(manageAdmission).toMatchObject({ kind: 'admitted', actorAccountId: manager.id, custodianAccountId: custodian.id, role: 'manage' });
            if (manageAdmission.kind !== 'admitted') throw new Error('Manage grantee admission missing');
            const manageResult = await invoke(manager.id, 'machines.services.list', target);
            // A generic Manage grant admits placement, without disclosing
            // another requester's Service.
            expect(manageResult, failureDiagnostic('manage_list', manageResult)).toEqual({ ok: true,
                result: { kind: 'snapshot', services: [] } });

            const ownerAdmission = await resolveMachineAdmission({ actorAccountId: custodian.id, machineId: machine.id,
                actionId: 'localServices.actions.stopManaged', requireOnline: true });
            expect(ownerAdmission).toMatchObject({ kind: 'admitted', actorAccountId: custodian.id, custodianAccountId: custodian.id });
            if (ownerAdmission.kind !== 'admitted') throw new Error('Machine custodian admission missing');
            const ownerResult = await invoke(custodian.id, 'machines.services.list', target);
            expect(ownerResult, failureDiagnostic('owner_list', ownerResult)).toMatchObject({ ok: true });
            const ownerList = MachineServicesListResultV1Schema.parse('result' in ownerResult ? ownerResult.result : undefined);
            let unavailableBasis: Readonly<{ reason: string; metadataStatus: string; exactHome: boolean;
                nativeOwnerMatches: boolean; restorationFailure?: Readonly<{ name: string; message: string; stack?: string }> }> | undefined;
            if (ownerList.kind === 'unavailable') {
                let restorationFailure: Readonly<{ name: string; message: string; stack?: string }> | undefined;
                try { await apiMachine.ensureEnvironmentServices(); }
                catch (error) { restorationFailure = error instanceof Error
                    ? { name: error.name, message: error.message, stack: error.stack }
                    : { name: 'UnknownThrownValue', message: String(error) }; }
                const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
                try {
                    unavailableBasis = { reason: ownerList.reason, metadataStatus: apiMachine.getMachineMetadataSnapshot().status,
                        exactHome: await resolveServerProfileHomeIdentityId(homeId) === homeId,
                        nativeOwnerMatches: lease?.registry.projectManagedServices === serviceOwner,
                        ...(restorationFailure ? { restorationFailure } : {}) };
                } finally { await lease?.release(); }
            }
            expect(ownerList, JSON.stringify({ phase: 'owner_service_projection', unavailableBasis,
                admission: failureDiagnostic('owner_list', ownerResult) }))
                .toMatchObject({ kind: 'snapshot', services: [{ serviceId, generation: service.instanceId, state: 'running' }] });

            // A signed wire root copied without its receiver-certified custody
            // cannot turn a caller-selected Account id into owner disclosure.
            const ownerWire = [...authorizations.values()].find(authorization =>
                authorization.binding.accountId === custodian.id && authorization.binding.actionId === 'machines.services.list');
            if (!ownerWire) throw new Error('Expected the verified owner list root');
            expect(await apiMachine.executeMachineServiceAction({ actionId: 'machines.services.list', input: target,
                requesterAccountId: custodian.id, context: { surface: 'ui', authority: 'present_user',
                    externalActionExecutionAuthorization: ownerWire } })).toEqual({ kind: 'snapshot', services: [] });

            // Consume the incumbent Workspace Stop Action owner, not a captured member handle.
            const recipient = await readOwnInstallationRecipient(installation);
            expect(() => sealExternalActionRequesterAccountContextV1({ authorization: memberStop.authorization,
                purpose: { kind: 'external_action' }, invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
                ...recipient,
                credentials: { token: token(member.id) }, randomBytes: tweetnacl.randomBytes }))
                .toThrow('managed_controller_credentials_forbidden');
            expect(service.snapshot().state).toBe('running');
            const ownerStop = await invoke(custodian.id, 'localServices.actions.stopManaged', confirmedStop);
            expect(ownerStop, failureDiagnostic('owner_stop', ownerStop)).toMatchObject({ ok: true,
                result: { status: 'succeeded' } });
            expect(service.snapshot().state).toBe('stopped');
            // The persistent Service owner retains a stopped declaration for retry.
            expect(serviceOwner.listProjectServices()).toEqual([service]);
            expect(serviceOwner.readProcessRoots().map(({ live, owner }) => ({ live, owner }))).toEqual([
                { live: false, owner: { kind: 'service', serviceId: service.instanceId, workspaceId: workspace.id } },
            ]);
        } finally {
            eventRouter.clearIo();
            await stopSeededService?.();
        }
    });
});
