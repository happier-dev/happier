import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignInForTests, createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createProjectManifestActionClient } from '@/components/projects/projectSetup/projectManifestActionClient';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createUiProjectDefinitionAction } from './projectDefinitionActionDeps';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createUiProjectAction } from './projectActionDeps';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { Modal } from '@/modal';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture,
    createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createDataKeyAccountEncryptionCurrentnessFixture,
    createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const disclosure = vi.hoisted(() => vi.fn(async () => true));
// The network socket factory is the boundary; scoped transport and RPC codecs stay real.
vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installApprovalCommonModuleMocks();
installDisconnectedServerSocketBoundary();

describe('original Account finite Project admission', () => {
    it('opens the Restricted Scripts card from an App profile the daemon has never seen', async () => {
        const actionId = 'projects.inspect';
        const serverUrl = 'https://guest-script-card.example.test';
        const homeId = 'srv_guest_script_card_identity';
        const accountId = 'restricted-guest';
        const machineId = 'shared-machine';
        const installationId = 'shared-installation';
        const { id: profileId } = await upsertServerProfile({ serverUrl, name: 'Scripts Home' });
        expect(profileId).not.toBe(homeId);
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        const authentication = { kind: 'account' as const, tokenEpoch: 1 };
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: authentication.tokenEpoch,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId,
            accountId, machineId, installationId, actionId, tokenEpoch: 1, custodian: { accountId: 'owner', displayName: 'Owner' },
            accessClass: 'restricted', requesterInvocation: 'none', execute: () => { throw new Error('Expected the sealed recipient'); } });
        const ref = { id: 'guest-copy', serverId: homeId, machineId, rootPath: '/private/guest-copy', createdAtMs: 1 };
        const workspace = { serverId: profileId, workspaceId: ref.id, machineId, rootPath: ref.rootPath };
        const result = { definition: { basis: { kind: 'absent' }, document: null },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [] };
        let opened: ReturnType<typeof openExternalActionRequestV2> | undefined;
        setRuntimeFetch(async (url, init) => {
            const parsedUrl = new URL(String(url));
            expect(parsedUrl.origin).toBe(serverUrl);
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
            const path = parsedUrl.pathname;
            const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(path);
            if (currentness) return currentness;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({
                workspaceRefs: [ref, { ...ref, id: 'another-project', rootPath: '/private/unrelated' }],
            }));
            if (!path.startsWith('/v1/actions/')) {
                const response = await boundary.handle(parsedUrl, init);
                if (response) return response;
            }
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const envelope = ExternalActionRequestEnvelopeV2Schema.parse(request.envelope);
            expect(String(init?.body)).not.toContain(ref.rootPath);
            const binding = { serverIdentityId: homeId, accountId, authentication, actionId, requestId: envelope.requestId,
                target: { kind: 'machine' as const, machineId, project: { machineId, directory: '.', workspaceRefId: ref.id } } };
            expect(envelope.target).toEqual(binding.target);
            if (path === '/v1/actions/projects.inspect/execution-authorization') return Response.json(
                ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
                    ...binding, machineId, installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                    restrictedTarget: true, admittedMachineRole: 'use', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                }, installationRecipient: installationRecipientAnswerFixture({ secretKey: boundary.installationPrivateKey }, installationId) }));
            expect(path).toBe('/v1/actions/projects.inspect');
            const codec = openManagedControllerActionCodecV1({ authorization: request.executionAuthorization, machineId, installationId,
                serverIdentityId: homeId, installationXWing: installationXWingFixture(boundary.installationPrivateKey), includeInvocation: true });
            if (!codec) throw new Error('Expected a credential-free installation codec');
            expect(codec.invocation?.requesterPolicy?.projectRows).toEqual({ workspaceRefs: [ref] });
            opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                envelope, binding, material: codec.material });
            return Response.json(prepareExternalActionResponseV2({ binding, material: codec.material, request: envelope,
                executedMachineId: machineId, execution: { ok: true, result }, randomBytes: size => new Uint8Array(size).fill(7) }).response);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profileId);
        onTestFinished(() => account.dispose());
        expect(account.serverId).toBe(homeId);
        const executeDefinition = createUiProjectDefinitionAction(account);
        const card = createProjectManifestActionClient({ workspace, expectedAccountId: accountId, execute: async (id, input, context) => {
            if (id !== actionId) throw new Error('Expected the Scripts inspection');
            const reply = await executeDefinition({ actionId: id, input, context: { ...context, surface: 'ui', authority: 'present_user',
                actionRequestId: 'scripts-card', actionCaller: { kind: 'host' } } });
            const failure = ActionExecuteFailureSchema.safeParse(reply);
            return failure.success ? failure.data : { ok: true, result: reply };
        } });
        expect(await card.inspect()).toEqual(result);
        expect(opened).toMatchObject({ input: { workspace: { ...workspace, serverId: homeId }, read: { kind: 'scripts' } } });
    });
    it.each(['success', 'forbidden', 'database failure'] as const)('forwards the existing typed Session write scope and its disposition without Account HTTP admission (%s)', async outcome => {
        const homeId = 'srv_session_finite';
        const serverUrl = 'https://session-finite.example.test';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'ui-owner', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Session Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const authorization = { kind: 'session.write' as const, sessionId: 'source-session' };
        const result = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed' };
        const failureCause = { phase: 'home.database.transaction', errorClass: 'HttpStatusError',
            errorCode: 'database_transaction_timeout', httpStatus: 503 };
        const calls: unknown[] = [];
        let socketCreations = 0;
        const networkPaths: string[] = [];
        const emitWithAck = async (event: string, value: unknown) => {
            expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
            // Socket.io supplies an untyped wire payload at this genuine network boundary.
            const payload = value as Readonly<{ method: string; params: unknown; authorization?: unknown; requestId?: string }>;
            calls.push(payload);
            expect(payload.requestId).toBe('session-finite-request');
            if (outcome === 'forbidden') return { ok: false, error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN };
            if (outcome === 'database failure') return { ok: false, error: 'Database transaction timed out',
                errorCode: failureCause.errorCode, failureCause, effectAttempted: false };
            const opened = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
            return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, result, opened.callId) };
        };
        installDisconnectedServerSocketBoundary(socket => {
            socketCreations += 1;
            configureConnectedServerSocketBoundary(socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(emitWithAck);
        });
        let actionPosts = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            networkPaths.push(path);
            if (path.startsWith('/v1/actions/')) actionPosts += 1;
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(JSON.parse(String(init.body)), id => id === 'guest'
                    ? createPlainMachineRowFixture({ id, accountId: 'ui-owner' }) : null);
            }
            expect(init?.method ?? 'GET').toBe('GET');
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/machines/guest') return Response.json({ machine: { id: 'guest', kind: 'persistent', dataEncryptionKey: null,
                access: { custodian: { accountId: 'ui-owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } } });
            expect(path).toBe('/v1/auth/ping');
            return Response.json({ ok: true });
        });
        onTestFinished(async () => { await serverScopedRpcSocketPool.stopAll(); resetRuntimeFetch(); installDisconnectedServerSocketBoundary(); });
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const received = await createUiProjectAction(account)({ actionId: 'projects.prepare',
            input: { workspace: { serverId: homeId, workspaceId: 'checkout', machineId: 'guest', rootPath: '/repo' }, phase: 'setup' },
            context: { surface: 'agent', authority: 'account_automation', actionRequestId: 'session-finite-request',
                actionCaller: { kind: 'session', sessionId: authorization.sessionId, starterDepth: 0, turnDepth: 0 }, rpcSessionAuthorization: authorization } });
        const expected = outcome === 'success' ? result
            : outcome === 'forbidden' ? { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_CODES.FORBIDDEN }
              : { ok: false, errorCode: failureCause.errorCode, error: failureCause.errorCode, failureCause, effectAttempted: false };
        expect(received, JSON.stringify({ networkPaths, socketCreations, calls })).toEqual(expected);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ authorization, requestId: 'session-finite-request' });
        expect(actionPosts).toBe(0);
    });
    it('admits foreign finite execution with private original requester custody rather than the custodian sign-in', async () => {
        disclosure.mockReset().mockResolvedValue(true);
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(disclosure);
        onTestFinished(() => confirm.mockRestore());
        const homeId = 'srv_foreign_finite';
        const serverUrl = 'https://foreign-finite.example.test';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Requester Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const input = { workspace: { serverId: homeId, workspaceId: 'checkout', machineId: 'alice-guest', rootPath: '/repo' }, phase: 'setup' };
        let originalEnvelope: unknown;
        const result = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed' };
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            expect(new URL(String(url)).origin).toBe(serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(path);
            if (currentness) return currentness;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                id => id === 'alice-guest' ? {
                    ...createPlainSharedMachineRowFixture({ id, custodianAccountId: 'alice' }),
                    active: false, installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                } : null);
            const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, 'bob');
            if (otherComputerSignIn) return otherComputerSignIn;
            // D24 disclosure belongs to the ordinary share/approval surface;
            // requester transport must not impose another mandatory confirmation.
            expect(disclosure).not.toHaveBeenCalled();
            const body: unknown = JSON.parse(String(init?.body));
            if (path === '/v1/actions/projects.prepare/execution-authorization') {
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as Readonly<{ envelope: unknown }>).envelope);
                expect(envelope).toEqual({ v: 1, requestId: 'foreign-finite-request', target: { kind: 'machine', machineId: 'alice-guest' }, input });
                originalEnvelope = envelope;
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-origin', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                    accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: homeId,
                    machineId: 'alice-guest', installationId: 'alice-installation', custodianAccountId: 'alice', accountEncryptionMode: 'plain',
                    actionId: 'projects.prepare', requestId: envelope.requestId, target: envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } }));
            }
            expect(path).toBe('/v1/actions/projects.prepare');
            expect(body).toMatchObject({ v: 1, machineId: 'alice-guest', envelope: originalEnvelope });
            expect(JSON.stringify(body)).not.toContain(token);
            expect(openExternalActionRequesterAccountContextV1({ authorization: (body as Readonly<{ executionAuthorization: unknown }>).executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: 'alice-guest', installationId: 'alice-installation',
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) }))
                .toEqual({ token: createOtherComputerSignInTokenForTests('bob', 'alice-guest') });
            return Response.json({ v: 1, actionId: 'projects.prepare', requestId: 'foreign-finite-request', execution: { ok: true, result } });
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        expect(await createUiProjectAction(account)({ actionId: 'projects.prepare', input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'foreign-finite-request' } })).toEqual(result);
    });
    it('keeps E2EE input protected on the exact captured Home and rejects an unrelated response', async () => {
        const homeId = 'srv_encrypted_finite';
        const serverUrl = 'https://encrypted-finite.example.test';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'encrypted-owner', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const keys = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(6));
        await upsertServerProfile({ serverUrl, name: 'Encrypted Finite Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token, encryption: { publicKey: encodeBase64(keys.publicKey), machineKey: encodeBase64(keys.secretKey) },
        })).toBe(true);
        const input = { workspace: { serverId: homeId, workspaceId: 'checkout', machineId: 'guest', rootPath: '/private-repo' }, phase: 'setup' };
        const material = { type: 'dataKey' as const, machineKey: keys.secretKey };
        const binding = { serverIdentityId: homeId, accountId: 'encrypted-owner', authentication: { kind: 'account' as const, tokenEpoch: 3 },
            actionId: 'projects.prepare' as const, requestId: 'encrypted-request', target: { kind: 'machine' as const, machineId: 'guest' } };
        let wrongResponse = false;
        setRuntimeFetch(async (url, init) => {
            expect(new URL(String(url)).origin).toBe(serverUrl);
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(
                createDataKeyAccountEncryptionCurrentnessFixture({ machineKey: keys.secretKey, publicKey: keys.publicKey }));
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => {
                if (id !== 'guest') return null;
                const row = createPlainMachineRowFixture({ id, accountId: 'encrypted-owner' });
                return { ...row, active: false, installationId: 'installation',
                    metadata: null, dataEncryptionKey: 'sealed-key', access: { ...row.access, resourceMode: 'e2ee' } };
            });
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const envelope = ExternalActionRequestEnvelopeV2Schema.parse(request.envelope);
            expect(request.machineId).toBe('guest');
            expect(String(init?.body)).not.toContain('/private-repo');
            if (path === '/v1/actions/projects.prepare/execution-authorization') {
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'encrypted-home-authorization', binding: {
                    ...binding, machineId: 'guest', installationId: 'installation', custodianAccountId: 'encrypted-owner', accountEncryptionMode: 'e2ee',
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } }));
            }
            expect(path).toBe('/v1/actions/projects.prepare');
            expect(request.executionAuthorization).toMatchObject({ token: 'encrypted-home-authorization', binding: {
                ...binding, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } });
            expect(request.executionAuthorization?.requesterAccountContext).toBeUndefined();
            expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })).toEqual({ input });
            const response = prepareExternalActionResponseV2({ binding, material, request: envelope, executedMachineId: 'guest',
                execution: { ok: true, result: { kind: 'notRequired', reviewedEffectDigest: 'reviewed' } }, randomBytes: length => new Uint8Array(length).fill(8) }).response;
            return Response.json(wrongResponse ? { ...response, requestId: 'unrelated-request' } : response);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const send = () => createUiProjectAction(account)({ actionId: 'projects.prepare', input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: binding.requestId } });
        expect(await send()).toEqual({ kind: 'notRequired', reviewedEffectDigest: 'reviewed' });
        wrongResponse = true;
        expect(await send()).toEqual({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
    });
    it.each(['projects.prepare', 'projects.script.run', 'projects.compute.exec'] as const)(
        'admits %s at the original Home before the stopped guest can accept work', async (actionId) => {
            const homeId = `srv_finite_${actionId.replaceAll('.', '_')}`;
            const serverUrl = `https://${actionId.replaceAll('.', '-')}.example.test`;
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'finite-owner', tokenEpoch: 2,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            await upsertServerProfile({ serverUrl, name: 'Finite Home' });
            await setServerProfileIdentityForUrl(serverUrl, homeId);
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
            const workspace = { serverId: homeId, workspaceId: 'checkout', machineId: 'sleeping-guest', rootPath: '/repo' };
            const input = actionId === 'projects.prepare' ? { workspace, phase: 'setup' }
                : actionId === 'projects.script.run' ? { workspace, selection: { kind: 'named', name: 'check' }, choice: { kind: 'primary' } }
                : { workspace, executable: 'make', argv: ['check'], cwd: '/repo', choice: { kind: 'primary' } };
            const result = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed' };
            const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId,
                accountId: 'finite-owner', machineId: workspace.machineId, installationId: 'guest-installation',
                actionId, tokenEpoch: 2, requesterInvocation: 'none', execute: () => result });
            const actionPath = `/v1/actions/${actionId}`;
            const requests: string[] = [];
            let minted: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
            setRuntimeFetch(async (url, init) => {
                const parsedUrl = new URL(String(url));
                expect(parsedUrl.origin).toBe(serverUrl);
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(parsedUrl.pathname);
                if (currentness) return currentness;
                if (parsedUrl.pathname === '/v1/auth/ping') return Response.json({ ok: true });
                if (parsedUrl.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (parsedUrl.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === workspace.machineId ? { ...boundary.machine, active: false } : null);
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
                expect(request.machineId).toBe(workspace.machineId);
                expect(envelope).toEqual({ v: 1, requestId: 'original-finite-request', target: { kind: 'machine', machineId: workspace.machineId }, input });
                requests.push(parsedUrl.pathname);
                if (parsedUrl.pathname === `${actionPath}/execution-authorization`) {
                    expect(request.executionAuthorization).toBeUndefined();
                    const response = await boundary.handle(parsedUrl, init);
                    if (!response) throw new Error('Expected finite authorization response');
                    const { installationRecipient: _recipient, ...signed } = ExternalActionExecutionAuthorizationV1Schema.parse(await response.clone().json());
                    minted = signed;
                    return response;
                }
                expect(parsedUrl.pathname).toBe(actionPath);
                expect(minted).toBeDefined();
                expect(request.executionAuthorization).toEqual(minted);
                expect(request.executionAuthorization?.requesterAccountContext).toBeUndefined();
                expect(init?.signal).toBeDefined();
                const response = await boundary.handle(parsedUrl, init);
                if (!response) throw new Error('Expected finite execution response');
                return response;
            });
            onTestFinished(resetRuntimeFetch);
            const signal = new AbortController().signal;
            const account = await captureLazyActionAccountContext(homeId, signal);
            onTestFinished(() => account.dispose());
            expect(await createUiProjectAction(account)({ actionId, input,
                context: { surface: 'ui', authority: 'present_user', actionRequestId: 'original-finite-request', signal } })).toEqual(result);
            expect(requests).toEqual([`${actionPath}/execution-authorization`, actionPath]);
            if (actionId === 'projects.prepare') {
                expect(await createUiProjectAction(account)({ actionId, input,
                    context: { surface: 'agent', authority: 'account_automation', actionRequestId: 'unbound-hosted-request', signal } }))
                    .toEqual({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
                expect(requests).toEqual([`${actionPath}/execution-authorization`, actionPath]);
            }
        });
});
