import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { Server } from 'socket.io';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID as pageActionId,
    EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID as actionId, SESSION_RUNTIME_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionDaemonDispatchResponse, createExternalActionDaemonDispatchResponseV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV2Schema,
    prepareExternalActionResponseEnvelopeV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, bindExternalActionExecutionAuthorizationHttpPathV1,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, openExternalActionResponseV2, prepareExternalActionResponseV2,
    sealExternalActionRequestV2, type ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { prepareCurrentE2eeAccountApiTokenLabel, plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';

import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipal } from '@/app/auth/externalActionExecutionAuthorization';
import { executeExternalSessionHistoricalImportCommand } from '@/app/session/externalSessionHistoricalImportCommand';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

it.each(['account', 'terminal'] as const)('signs the exact cold linked Session for a %s credential and only its owner Machine', async kind => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-linked-session-placement-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const io = new Server();
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined,
            { signIn: { none: 'readiness' }, kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind] });
        const createMachine = (accountId: string) => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId, metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId: crypto.randomUUID(),
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey, active: true, lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const machine = await createMachine(account.id);
        const otherMachine = await createMachine(other.id);
        const createSession = (accountId: string, currentStorageState: string) => db.session.create({ data: {
            accountId, currentStorageState, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false,
        } });
        const link = await createSession(account.id, 'machine_only');
        const otherLink = await createSession(other.id, 'machine_only');
        const hosted = await createSession(account.id, 'hosted');
        const publisher = vi.fn(async () => null);
        const received: Array<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>> = [];
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io, resolveSessionMachine: publisher, forwardRpc: async request => {
                const packet = request.callParams;
                if (!packet || typeof packet !== 'object' || !('executionAuthorization' in packet) || !('envelope' in packet)) {
                    throw new Error('Expected the Home-issued Action authorization');
                }
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(packet.executionAuthorization);
                received.push(authorization);
                expect(packet.envelope).toMatchObject({
                    target: { kind: 'session', sessionId: link.id },
                    input: { machineId: machine.id, cursor: 'last-seen' },
                });
                const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: authorization.binding.requestId,
                    execution: { ok: true, result: { ok: true, items: [], nextCursor: 'advanced', truncated: false } } });
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepared) };
            },
        }) });
        const run = (sessionId: string, machineId: string) => app.inject({
            method: 'POST', url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, machineId, envelope: { v: 1, requestId: crypto.randomUUID(),
                target: { kind: 'session', sessionId }, input: { machineId, agentId: 'codex', remoteSessionId: 'native-record',
                    source: { kind: 'codexHome', home: 'user' }, cursor: 'last-seen' } } },
        });
        const result = await run(link.id, machine.id);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json(), result.body).toMatchObject({ execution: { ok: true, result: { nextCursor: 'advanced' } } });
        expect(received).toHaveLength(1);
        expect(received[0]?.binding).toMatchObject({ accountId: account.id, authentication: { kind }, machineId: machine.id,
            installationId: machine.installationId, target: { kind: 'session', sessionId: link.id } });
        expect(publisher).not.toHaveBeenCalled();
        expect((await run(otherLink.id, machine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect((await run(hosted.id, machine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect((await run(link.id, otherMachine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect(received).toHaveLength(1);
        const binding = received[0]!.binding;
        expect(await verifyCurrentExternalActionPrincipal(binding)).toMatchObject({
            accountId: account.id, authentication: { kind }, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind],
        });
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: null } });
        await db.session.update({ where: { id: link.id }, data: { currentStorageState: 'hosted' } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);

it('continues a protected transcript page on the exact cold linked Session and source Machine', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-linked-session-pat-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const io = new Server();
    try {
        const { accountId, retiredContent: ownerKey, rotatedRoot } = await createRotatedE2eeAccount();
        const machineKey = nacl.randomBytes(32);
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: accountId, metadata: 'opaque', active: true,
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                dataKey: machineKey, recipientPublicKey: ownerKey.publicKey, randomBytes: nacl.randomBytes }),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const createSession = (accountId: string, currentStorageState: string) => db.session.create({ data: {
            accountId, currentStorageState, tag: crypto.randomUUID(), metadata: 'opaque', encryptionMode: 'e2ee',
        } });
        const linkedSession = await createSession(accountId, 'machine_only');
        const hostedSession = await createSession(accountId, 'hosted');
        const stranger = await db.account.create({ data: {} });
        const foreignSession = await createSession(stranger.id, 'machine_only');

        const issue = async (ids: string[]) => {
            const tokenId = crypto.randomUUID();
            return auth.createApiToken({ accountId: accountId, tokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Linked transcript'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids },
                    targets: { machines: [machine.id], sessions: [] } } });
        };
        const credential = await issue([pageActionId, actionId]);
        const pageOnly = await issue([pageActionId]);
        const homeId = await getOrCreateServerIdentityId();
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } });
        const material = { type: 'dataKey' as const, machineKey, contentRoot: rotatedRoot };
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null });
        const original = { id: 'initial-turn', raw: { text: 'initial' } };
        const appended = { id: 'appended-turn', raw: { text: 'appended' } };
        const delivered: string[] = [];
        let deltaBinding: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['binding'] | undefined;
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io, resolveSessionMachine: async () => null, forwardRpc: async ({ callParams }) => {
                if (!callParams || typeof callParams !== 'object' || !('executionAuthorization' in callParams)
                    || !('envelope' in callParams)) throw new Error('Expected the Home-issued Action authorization');
                const { binding: admitted } = ExternalActionExecutionAuthorizationV1Schema.parse(callParams.executionAuthorization);
                const request = ExternalActionRequestEnvelopeV2Schema.parse(callParams.envelope);
                expect(admitted).toMatchObject({ accountId: accountId, machineId: machine.id, installationId: machine.installationId });
                expect(await verifyCurrentExternalActionPrincipal(admitted)).toMatchObject({ accountId: accountId });
                const binding = { serverIdentityId: homeId, accountId: accountId, credentialId: credential.tokenId,
                    actionId: admitted.actionId, requestId: admitted.requestId, target: admitted.target };
                const opened = openExternalActionRequestV2({ material, envelope: request, binding,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                expect(opened?.input).toMatchObject({ machineId: machine.id, remoteSessionId: 'native-record' });
                delivered.push(admitted.actionId);
                const result = admitted.actionId === pageActionId
                    ? { ok: true, items: [original], tailCursor: 'last-seen', hasMore: false }
                    : { ok: true, items: [appended], nextCursor: 'advanced', truncated: false };
                if (admitted.actionId === actionId) {
                    deltaBinding = admitted;
                    expect(admitted.target).toEqual({ kind: 'session', sessionId: linkedSession.id });
                    expect(opened?.input).toMatchObject({ cursor: 'last-seen' });
                }
                const prepared = prepareExternalActionResponseV2({ binding, request, material, executedMachineId: machine.id,
                    execution: { ok: true, result }, randomBytes: nacl.randomBytes });
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepared) };
            },
        }) });
        const read = async (id: typeof pageActionId | typeof actionId, target: ExternalActionEncryptionBindingV2['target'],
            token = credential, receiverId = machine.id) => {
            const binding = { serverIdentityId: homeId, accountId: accountId, credentialId: token.tokenId,
                actionId: id, requestId: crypto.randomUUID(), target };
            const input = { machineId: machine.id, agentId: 'codex', remoteSessionId: 'native-record',
                source: { kind: 'codexHome', home: 'user' },
                ...(id === pageActionId ? { direction: 'older' } : { cursor: 'last-seen' }) };
            const request = sealExternalActionRequestV2({ binding, input, material, writePolicy,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${id}`,
                headers: { authorization: `Bearer ${token.token}` },
                payload: id === pageActionId ? request : { v: 1, machineId: receiverId, envelope: request } });
            return { response, execution: openExternalActionResponseV2({ binding, material, request, envelope: response.json() }) };
        };
        const page = await read(pageActionId, { kind: 'machine', machineId: machine.id });
        expect(page.response.statusCode, page.response.body).toBe(200);
        expect(page.execution).toEqual({ ok: true, result: { ok: true, items: [original], tailCursor: 'last-seen', hasMore: false } });
        const linked = { kind: 'session' as const, sessionId: linkedSession.id };
        const delta = await read(actionId, linked);
        expect(delta.response.statusCode, delta.response.body).toBe(200);
        expect(delta.execution).toEqual({ ok: true, result: { ok: true, items: [appended], nextCursor: 'advanced', truncated: false } });
        expect((await read(actionId, linked, pageOnly)).response.json()).toMatchObject({ error: 'credential_scope_denied' });
        for (const session of [hostedSession, foreignSession]) {
            expect((await read(actionId, { kind: 'session', sessionId: session.id })).response.json())
                .toMatchObject({ code: 'target_unavailable' });
        }
        expect((await read(actionId, linked, credential, crypto.randomUUID())).response.json()).toMatchObject({ code: 'target_unavailable' });
        expect(delivered).toEqual([pageActionId, actionId]);
        if (!deltaBinding) throw new Error('Expected the issued continuation binding');
        await db.session.update({ where: { id: linkedSession.id }, data: { currentStorageState: 'hosted' } });
        expect(await verifyCurrentExternalActionPrincipal(deltaBinding)).toBeNull();
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);

it.each(['plain', 'e2ee'] as const)('delivers a Full guest’s retained transcript in %s mode', async mode => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-guest-retained-transcript-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        const protectedGuest = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
        const guest = protectedGuest
            ? await db.account.findUniqueOrThrow({ where: { id: protectedGuest.accountId } })
            : await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, active: true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'guest-retained-transcript', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'admin', accessClass: 'full',
        }))).toMatchObject({ kind: 'saved' });
        const homeId = await getOrCreateServerIdentityId();
        const sessionId = crypto.randomUUID();
        await db.session.create({ data: { id: sessionId, tag: crypto.randomUUID(), accountId: guest.id, active: false,
            currentStorageState: 'machine_only', encryptionMode: mode, metadata: 'opaque',
            runtimeMachineTarget: { homeId, machineId: machine.id, installationId: machine.installationId, sessionId, accountId: guest.id },
        } });
        await db.accessKey.create({ data: { accountId: guest.id, sessionId, machineId: machine.id, data: 'opaque-session-key' } });
        const token = await auth.createToken(guest.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const authentication = { kind: 'account' as const, tokenEpoch: guest.tokenEpoch };
        const target = { kind: 'session' as const, sessionId };
        const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
        const pageResult = { ok: true, items: [{ id: 'initial', raw: { text: 'initial turn' } }], tailCursor: 'tail', hasMore: false };
        const deltaResult = { ok: true, items: [{ id: 'added', raw: { text: 'appended turn' } }], nextCursor: 'next', truncated: false };
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io: new Server(), forwardRpc: async ({ callParams }) => {
                if (!callParams || typeof callParams !== 'object' || !('executionAuthorization' in callParams)
                    || !('envelope' in callParams)) throw new Error('Expected the Home-issued Action authorization');
                const admitted = ExternalActionExecutionAuthorizationV1Schema.parse(callParams.executionAuthorization).binding;
                const { actionId, requestId } = admitted;
                const binding = { serverIdentityId: homeId, accountId: guest.id, authentication, actionId, requestId, target };
                const result = actionId === pageActionId ? pageResult : deltaResult;
                const execution = { ok: true as const, result };
                if (mode === 'plain') {
                    return { ok: true, result: createExternalActionDaemonDispatchResponseV1(
                        prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId, execution })) };
                }
                const request = ExternalActionRequestEnvelopeV2Schema.parse(callParams.envelope);
                const opened = openExternalActionRequestV2({ material, envelope: request, binding,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                expect(opened?.input).toMatchObject({ machineId: machine.id, remoteSessionId: sessionId,
                    ...(actionId === pageActionId ? { direction: 'older' } : { cursor: 'tail' }) });
                return { ok: true, result: createExternalActionDaemonDispatchResponse(
                    prepareExternalActionResponseV2({ binding, request, material, executedMachineId: machine.id, execution,
                        randomBytes: nacl.randomBytes })) };
            },
        }) });
        for (const id of [pageActionId, actionId]) {
            const binding = { serverIdentityId: homeId, accountId: guest.id, authentication, actionId: id,
                requestId: crypto.randomUUID(), target };
            const input = { machineId: machine.id, agentId: 'opencode', remoteSessionId: sessionId, source: { kind: 'runningSession' },
                ...(id === pageActionId ? { direction: 'older' } : { cursor: 'tail' }) };
            const request = sealExternalActionRequestV2({ binding, input, material, writePolicy: 'invocation',
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
            const envelope = mode === 'e2ee' ? request : { v: 1, requestId: binding.requestId, target, input };
            const payload = { v: 1, machineId: machine.id, envelope };
            const headers = { authorization: `Bearer ${token}` };
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(id), headers, payload });
            expect(issued.statusCode, JSON.stringify({ action: id, code: issued.json().code, cause: issued.json().failureCause, diagnostic: issued.json().diagnostic })).toBe(200);
            const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            expect(executionAuthorization.binding).toMatchObject({ accountId: guest.id, custodianAccountId: custodian.id,
                accountEncryptionMode: mode, machineId: machine.id, installationId: machine.installationId, target });
            expect(executionAuthorization.requesterAccountContext).toBeUndefined();
            expect(executionAuthorization.invocationTransportKey).toBeUndefined();
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${id}`, headers,
                payload: { ...payload, executionAuthorization } });
            const body = response.json();
            expect(response.statusCode, JSON.stringify({ action: id, error: body.error, code: body.code })).toBe(200);
            const execution = mode === 'e2ee' ? openExternalActionResponseV2({ binding, material, request, envelope: body }) : body.execution;
            expect(execution).toEqual({ ok: true, result: id === pageActionId ? pageResult : deltaResult });
        }
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);

it.each(['plain', 'e2ee'] as const)('continues a published external Session by Replay on its source Machine in %s mode', async mode => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-external-replay-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    try {
        const protectedAccount = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
        const account = protectedAccount
            ? await db.account.findUniqueOrThrow({ where: { id: protectedAccount.accountId } })
            : await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineKey = nacl.randomBytes(32);
        const createMachine = async () => {
            const signer = installationKeyPairFixture();
            return {
                privateKey: signer.secretKey,
                row: await db.machine.create({ data: {
                    id: crypto.randomUUID(), accountId: account.id, active: true,
                    metadata: protectedAccount ? 'opaque' : encodePlainMachineStoredContent({}),
                    dataEncryptionKey: protectedAccount ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                        dataKey: machineKey, recipientPublicKey: protectedAccount.retiredContent.publicKey,
                        randomBytes: nacl.randomBytes }) : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                    installationId: crypto.randomUUID(), installationMlDsa65PublicKey: signer.publicKey,
                    operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                } }),
            };
        };
        const source = await createMachine();
        const other = await createMachine();
        const session = await db.session.create({ data: {
            accountId: account.id, tag: crypto.randomUUID(), metadata: 'opaque',
            encryptionMode: mode, currentStorageState: 'machine_only',
        } });
        const token = await auth.createToken(account.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const actionId = 'session.fork';
        const homeId = await getOrCreateServerIdentityId();
        const verify = async ({ row, privateKey }: Awaited<ReturnType<typeof createMachine>>) => {
            const requestId = crypto.randomUUID();
            const target = { kind: 'machine' as const, machineId: row.id };
            const input = { sessionId: session.id, strategy: 'replay', forkPoint: { type: 'latest' } };
            const envelope = protectedAccount ? sealExternalActionRequestV2({
                binding: { serverIdentityId: homeId, accountId: account.id,
                    authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId, requestId, target },
                input, material: { type: 'dataKey', machineKey, contentRoot: protectedAccount.rotatedRoot },
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
            }) : { v: 1, requestId, target, input };
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: row.id, envelope } });
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
            const resolvedTarget = { kind: 'session' as const, sessionId: session.id };
            const body = { v: 1, admittedMachineRole: authorization.binding.admittedMachineRole };
            if (!row.installationId) throw new Error('Expected the fixture Machine to have an installation');
            return app.inject({ method: 'POST', url: path, payload: body, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(resolvedTarget),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: actionId, target: resolvedTarget, requestId,
                    installationId: row.installationId, method: 'POST', path, body, privateKey,
                }),
            } });
        };
        const claim = { sessionId: session.id, operationId: crypto.randomUUID(), operationClaimId: crypto.randomUUID() };
        const execute = (machineId: string, command: unknown) => executeExternalSessionHistoricalImportCommand({
            actorUserId: account.id, transportMachineId: machineId, command,
            limits: { maxItems: 200, maxSerializedBytes: 512 * 1024 },
        });
        expect(await execute(source.row.id, { v: 1, kind: 'begin', claim, expectedRevision: 0,
            expectedPriorStableStorage: { state: 'machine_only' } })).toMatchObject({ kind: 'ready' });
        const finalize = { v: 1, kind: 'finalize', claim, expectedRevision: 0, expectedAcceptedThroughServerSeq: 0 };
        expect(await execute(other.row.id, finalize)).toMatchObject({ kind: 'error' });
        expect(await execute(source.row.id, finalize)).toMatchObject({ kind: 'finalized' });
        const accepted = await verify(source);
        expect(accepted.statusCode, accepted.body).toBe(200);
        const wrongMachine = await verify(other);
        expect(wrongMachine.statusCode, wrongMachine.body).toBe(401);
        expect(wrongMachine.json()).toMatchObject({ authorizationRefusal: 'original_target' });
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);

it('admits a signed Session restart for its current writer on the committed installation only', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-restart-placement-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    try {
        const [installer, alice, bob] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const createMachine = async (accountIds: readonly string[]) => {
            const keys = installationKeyPairFixture();
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: installer.id,
                metadata: encodePlainMachineStoredContent({ host: 'restart-test', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/restart-test', happyHomeDir: '/home/restart-test/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId, installationMlDsa65PublicKey: keys.publicKey, active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            } });
            for (const accountId of accountIds) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: installer.id, machineId: machine.id, principal: { kind: 'account', accountId }, level: 'view',
            }))).toMatchObject({ kind: 'saved' });
            return { id: machine.id, installationId, privateKey: keys.secretKey };
        };
        const hosting = await createMachine([alice.id, bob.id]);
        const different = await createMachine([bob.id]);
        const session = await db.session.create({ data: { accountId: alice.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: true } });
        await db.accessKey.create({ data: { accountId: alice.id, sessionId: session.id,
            machineId: hosting.id, data: 'opaque-session-key' } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId: await getOrCreateServerIdentityId(), accountId: alice.id, sessionId: session.id,
            machineId: hosting.id, installationId: hosting.installationId,
        } } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
            createdByAccountId: alice.id, accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
        const token = await auth.createToken(bob.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const actionId = SESSION_RUNTIME_REFRESH_ACTION_ID_V1;
        const issue = (machine: typeof hosting, bearer: string, requestId: string) =>
            app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${bearer}` }, payload: { v: 1, machineId: machine.id,
                    envelope: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                        input: { sessionId: session.id, machineId: machine.id, mode: 'force_current_cli' } },
                } });
        const verify = async (machine: typeof hosting, privateKey = machine.privateKey) => {
            const requestId = crypto.randomUUID();
            const issued = await issue(machine, token, requestId);
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            expect(authorization.binding).toMatchObject({ accountId: bob.id, custodianAccountId: installer.id });
            const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
            const target = { kind: 'session' as const, sessionId: session.id };
            const body = { v: 1, admittedMachineRole: authorization.binding.admittedMachineRole };
            const headers = {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: actionId, target, requestId,
                    installationId: machine.installationId, method: 'POST', path, body, privateKey,
                }),
            };
            return app.inject({ method: 'POST', url: path, headers, payload: body });
        };
        const accepted = await verify(hosting);
        expect(accepted.statusCode, accepted.body).toBe(200);
        const wrongSigner = await verify(hosting, different.privateKey);
        expect(wrongSigner.statusCode, wrongSigner.body).toBe(401);
        expect(wrongSigner.json()).toMatchObject({ authorizationRefusal: 'machine_signature' });
        const pat = await auth.createApiToken({ accountId: bob.id, tokenId: crypto.randomUUID(),
            label: plainPrivateLabel('Refresh regression') });
        const unattended = await issue(hosting, pat.token, crypto.randomUUID());
        expect(unattended.statusCode, unattended.body).toBe(409);
        expect(unattended.json()).toMatchObject({ failureCause: { errorCode: 'unsupported_operation' } });
        const wrongHost = await verify(different);
        expect(wrongHost.statusCode, wrongHost.body).toBe(401);
        expect(wrongHost.json()).toMatchObject({ authorizationRefusal: 'original_target' });

        await db.sessionGrant.update({ where: { principalKind: 'account', id: grant.id }, data: { accessLevel: 'view' } });
        const readOnly = await verify(hosting);
        expect(readOnly.statusCode, readOnly.body).toBe(401);
        expect(readOnly.json()).toMatchObject({ authorizationRefusal: 'original_target' });
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);

it.each([
    ['session.pending.resetStart.cancel', { localId: 'held-message' }],
    ['session.transcript.get', {}],
    ['session.usageLimit.waitResume.cancel', {}],
    ['session.goal.set', { objective: 'Finish the release notes' }],
] as const)('runs %s on a stopped Session through its committed Machine', async (actionId, operands) => {
    const signedRelay = actionId !== 'session.pending.resetStart.cancel' && actionId !== 'session.transcript.get';
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-held-message-placement-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const received: Array<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['binding']> = [];
    // No Runner is connected: the real resolvers see an empty socket census.
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: new Server(),
        forwardRpc: async ({ callParams }) => {
            if (!callParams || typeof callParams !== 'object' || !('executionAuthorization' in callParams)) {
                throw new Error('Expected the Home-issued Action authorization');
            }
            const { binding } = ExternalActionExecutionAuthorizationV1Schema.parse(callParams.executionAuthorization);
            received.push(binding);
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: binding.requestId, execution: { ok: true, result: { outcome: 'removed' } } })) };
        } }) });
    try {
        const [owner, stranger, custodian] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const machineOwner = signedRelay ? custodian.id : owner.id;
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: machineOwner,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            active: true, lastActiveAt: new Date(), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] } } } });
        if (signedRelay) {
            for (const accountId of [owner.id, stranger.id]) {
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                    machineId: machine.id, principal: { kind: 'account', accountId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            }
        }
        const presence = createSessionPublisherPresence();
        const createStoppedSession = async (placed: boolean) => {
            const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
                encryptionMode: 'plain', metadata: '{}', active: false } });
            // Both hold the Machine's access key. Only a started Session has a committed placement.
            await db.accessKey.create({ data: { accountId: owner.id, sessionId: session.id, machineId: machine.id, data: 'opaque-session-key' } });
            if (placed) {
                const publisher = { data: {} };
                expect(await presence.registerPublisher({
                    socket: publisher, binding: { accountId: owner.id, machineId: machine.id, sessionId: session.id },
                    completeActivitySnapshot: { state: 'active', activeCount: 1 },
                })).toMatchObject({ status: 'registered' });
                expect(await presence.closePublisher({ socket: publisher })).toMatchObject({ status: 'closed' });
            }
            return session;
        };
        const stopped = await createStoppedSession(true);
        const neverStarted = await createStoppedSession(false);
        const cancel = async (accountId: string, sessionId: string) => {
            const token = await auth.createToken(accountId, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const envelope = { v: 1, requestId: crypto.randomUUID(), target: { kind: 'session', sessionId },
                input: { sessionId, ...operands } };
            if (!signedRelay) return app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: envelope });
            const payload = { v: 1, machineId: machine.id, envelope };
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId), headers, payload });
            if (accountId === stranger.id) return issued;
            expect(issued.statusCode, issued.body).toBe(200);
            const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            return app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
                payload: { ...payload, executionAuthorization } });
        };
        const cancelled = await cancel(owner.id, stopped.id);
        expect(cancelled.statusCode, cancelled.body).toBe(200);
        expect(cancelled.json().execution).toEqual({ ok: true, result: { outcome: 'removed' } });
        expect(received).toEqual([expect.objectContaining({ accountId: owner.id, custodianAccountId: machineOwner, machineId: machine.id,
            installationId: machine.installationId, target: { kind: 'session', sessionId: stopped.id } })]);
        expect((await cancel(owner.id, neverStarted.id)).json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        const refused = await cancel(stranger.id, stopped.id);
        if (signedRelay) expect(refused.json()).toMatchObject({ code: 'target_unavailable' });
        else expect(refused.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        expect(received).toHaveLength(1);
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
