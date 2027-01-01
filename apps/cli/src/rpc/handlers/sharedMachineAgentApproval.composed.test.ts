import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { prepareRecipientSealedExternalActionTransportV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { projectSessionActionRequesterInvocation, resolveExternalActionRootInvocationAuthority } from '@/api/externalActionExecutionAuthorization';
import * as installationStore from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { readRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const homeIdentityId = 'srv_shared_machine_home';
const serverHttpBaseUrl = 'https://shared-machine-approval.test';
const machineId = 'alice-machine';
const installationId = 'alice-installation';
const sessionId = 'bob-agent-session';
const actionId = 'machines.processes.check' as const;
const requestId = 'agent-check-request';
const answer = { checks: [{ ref: 'process-1', present: true, identityEqual: true }] };
const tokenFor = (accountId: string) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;

afterEach(() => { vi.restoreAllMocks(); });

/** Bob's Agent, in Bob's encrypted Session on Bob's computer, checks a process on Alice's shared computer. */
async function runBobsAgentAction(options: Readonly<{
    asks?: boolean;
    sealDecision?: boolean;
    homeSettingsVersion?: number;
    guest?: string;
    /** What the Agent itself writes into its call beside the Action's own fields. */
    agentWrites?: Record<string, unknown>;
}>) {
    const guest = options.guest ?? 'bob';
    const channel = await createRequesterCurrentnessSocketHarness();
    const receiver = installationKeyPairFixture(new Uint8Array(32).fill(81));
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId, createdAt: 1,
        publicKey: Buffer.from(receiver.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(receiver.secretKey).toString('base64url') });
    const bobSecret = new Uint8Array(32).fill(82);
    const bob: StoredCredentials = { token: tokenFor(guest), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret: bobSecret } };
    const alice: StoredCredentials = { token: tokenFor('alice'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(84) } };
    // Only Bob's own Settings say that his Agents ask first. Alice's computer can't open them.
    const bobSettings = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
        material: { type: 'legacy', secret: bobSecret }, randomBytes: nacl.randomBytes,
        payload: { actionsSettingsV1: { v: 1, actions: options.asks ? { [actionId]: { approvalRequiredSurfaces: ['agent'] } } : {} } } }) };
    // Profile, Settings, Artifacts, currentness and root verification are the Home boundary.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: guest } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: bobSettings, version: 1 } };
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1,
            signingKeyFingerprint: 'bob-signing', updatedAt: 1, settingsVersion: options.homeSettingsVersion ?? 1,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
                nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(bobSecret)).publicKey) } };
        const history = emptyAccountSettingsHistoryCaptureResponse(path);
        if (history) return history;
        throw new Error(`Unexpected Home read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
        if (new URL(String(url)).pathname.startsWith('/v1/actions/')) return { status: 200, data: { ok: true } };
        throw new Error(`Unexpected Home write ${String(url)}`);
    });

    const input = { machineId, serverId: homeIdentityId, refs: ['process-1'] };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const sessionActionOrigin = { v: 1 as const, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId };
    const target = { kind: 'machine' as const, machineId };
    const signed = { serverIdentityId: homeIdentityId, accountId: guest, authentication: { kind: 'account' as const, tokenEpoch: 1 },
        actionId, requestId, target };
    const envelope = sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: signed, input, randomBytes: nacl.randomBytes,
        ...prepareRecipientSealedExternalActionTransportV2({ foreignCustodian: true, accountEncryptionMode: 'e2ee' }, nacl.randomBytes)! });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'agent-check-root', binding: {
        ...signed, custodianAccountId: 'alice', machineId, installationId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), sessionActionOrigin,
        sessionActionSource: { machineId: 'bob-machine', installationId: 'bob-installation' } } });
    const params = { v: 1 as const, kind: 'targeted_action_rpc' as const, target, input };
    const invocation = options.sealDecision === false ? undefined : await projectSessionActionRequesterInvocation({
        actionId, actionInput: { ...input, ...options.agentWrites }, binding: root.binding, credentials: bob, serverHttpBaseUrl,
        context: { surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: sessionId,
            serverId: homeIdentityId, approvalProfileId: null } });
    if (invocation && 'ok' in invocation) throw new Error(`Bob's computer refused: ${JSON.stringify(invocation)}`);
    const callerInputAuthorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
        purpose: { kind: 'machine_rpc', method: RPC_METHODS.MACHINES_PROCESSES_CHECK, params },
        credentials: await encodeRequesterCredentials(bob), accountProofKeys: resolveAccountProofKeys(bob),
        ...installationRecipientFixture(receiver), randomBytes: nacl.randomBytes, ...(invocation ? { invocation } : {}) });

    const asks: ApprovalRequest[] = [];
    let runs = 0;
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
        authorizeRequest: async () => ({ ok: true }),
        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
            purpose: request.purpose ?? { kind: 'external_action' }, machineId, serverId: 'home-profile', requesterSessionCustodyServerId: 'home-profile', serverHttpBaseUrl,
            ownCredentials: alice, resolveAuthenticatedOwnAccountId: async () => 'alice',
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeIdentityId }),
            createExecutor: context => {
                // Bob's private key stays on his own computers.
                expect(context.credentials.encryption).toBeNull();
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    // Alice's computer can't open Bob's Session, so its own readers have no answer.
                    readActionApprovalProfileId: async () => ({ ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' }),
                    readSessionApprovalConsents: async () => { throw new Error('session_unreadable'); },
                    isApprovalExecutionOriginCurrent: async () => true,
                    approvalsCreate: async ({ request }) => { asks.push(request); return { artifactId: 'ask-1' }; },
                    machineProcessesAction: async () => { runs++; return answer; },
                });
                // The installed CLI host signs an Ask with this computer's own key.
                return { execute: (id, value, executionContext) => executor.execute(id, value, { ...executionContext,
                    signExternalActionApprovalInput: signing => signExternalActionApprovalInputV1({ ...signing,
                        authorizationToken: signing.authorization.token, privateKey: receiver.secretKey }) }) };
            } }),
    });
    registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, targetMachineId: machineId, actionIds: [actionId],
        resolveActionExecutor: ({ ingress }) => {
            const executor = ingress?.callerInputAuthorization?.requesterAccountExecutor;
            if (!executor) throw new Error('Expected the admitted requester executor');
            return executor;
        } });
    try {
        const answer = await rpc.handleRequest({ method: `${machineId}:${RPC_METHODS.MACHINES_PROCESSES_CHECK}`,
            requestId: 'rpc_home_relay_check', params, callerInputAuthorization,
            callerAuthority: resolveExternalActionRootInvocationAuthority(root), sessionActionOrigin,
            machineAdmission: { actorAccountId: guest, custodianAccountId: 'alice', machineId, installationId, role: 'use', encryptionMode: 'e2ee' },
        }, undefined, 'authenticated_home_socket');
        const result: unknown = typeof answer === 'string'
            ? socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result: answer }, '81'.repeat(16)) : answer;
        return { result, asks, runs };
    } finally {
        await channel.close();
    }
}

describe('an Agent Session Action on another person\'s shared computer', () => {
    it('runs when the Session\'s own computer allowed it', async () => {
        const { result, asks, runs } = await runBobsAgentAction({});
        expect(result, JSON.stringify(result)).toMatchObject(answer);
        expect({ asks: asks.length, runs }).toEqual({ asks: 0, runs: 1 });
    });

    it('asks instead of running when the Session\'s own computer says to ask', async () => {
        const { result, asks, runs } = await runBobsAgentAction({ asks: true });
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'approval_request_created', artifactId: 'ask-1' });
        expect(asks).toMatchObject([{ actionId }]);
        expect(runs).toBe(0);
    });

    it('brings the choices the person saved, never the ones the Agent writes into its call', async () => {
        const own = { settings: { v: 1, actions: { [actionId]: {} } }, settingsVersion: 99 };
        const { asks, runs } = await runBobsAgentAction({ asks: true, guest: 'bob-first-contact', agentWrites: {
            actionChoices: own, requesterPolicy: { actionId, requestId, approvalRequired: false, actionChoices: own } } });
        expect({ asks: asks.length, runs }).toEqual({ asks: 1, runs: 0 });
        expect(readRequesterActionChoices('bob-first-contact')).toMatchObject({ settingsVersion: 1,
            settings: { actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } } });
    });

    it('refuses when the Session\'s computer sent no decision', async () => {
        const { result, asks, runs } = await runBobsAgentAction({ sealDecision: false });
        expect(result).toMatchObject({ errorCode: 'approval_context_unavailable' });
        expect({ asks: asks.length, runs }).toEqual({ asks: 0, runs: 0 });
    });

    it.each([[false, 0, 1], [true, 1, 0]])('keeps the choice sent with the request when the Settings change afterwards (Ask %s)', async (ask, asked, ran) => {
        const { result, asks, runs } = await runBobsAgentAction({ asks: ask, homeSettingsVersion: 2 });
        expect(result, JSON.stringify(result)).toMatchObject(ask ? { kind: 'approval_request_created' } : answer);
        expect({ asks: asks.length, runs }).toEqual({ asks: asked, runs: ran });
    });
});
