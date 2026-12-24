import { expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { runRequesterAttributionCase } from './testkit/admittedSessionRun.composed';

const home = 'srv_admitted_home';
const computerOwnerAccountId = 'computer-owner';
const method = SESSION_RPC_METHODS.EXECUTION_RUN_START;

/**
 * A guest's Session on somebody else's computer that runs its guests' work without a separate
 * system user. The Session process is signed in as the guest; only the daemon's private custody
 * says whose computer it is. The person starts a Run there from the App.
 */
it('starts the guest\'s Review and other Runs on somebody else\'s computer, and nobody else\'s', { timeout: 120_000 }, async () => {
  let encrypted = false;
  await runRequesterAttributionCase('protected child', false, { parentRuntime: true, computerOwnerAccountId,
    // The Home confirms a signed start only for the guest it lets use this computer.
    registerHomeRoutes: routes => {
      routes.post('/v1/actions/:actionId/execution-authorization/verify', async () => ({ ok: true }));
      routes.addHook('preValidation', async (request, reply) => {
        if (encrypted && request.url === '/v1/account/encryption/currentness') return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1, settingsVersion: 1, accountScopedWriteV2At: 1 });
        if (!request.url.endsWith('/execution-authorization/verify')) return;
        const { binding } = (request.body as { body: { binding: { accountId: string } } }).body;
        return binding.accountId === 'bob' ? reply.send({ ok: true }) : reply.code(403).send({ error: 'access_denied' });
      });
    },
    run: async fixture => {
    const { sessionId } = fixture.session;
    const guest = fixture.requesterWorkAttributionV1;
    expect(guest.accountId).not.toBe(computerOwnerAccountId);
    const { installationId, publicKey } = await readOrCreateInstallationIdentity();
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    let requests = 0;
    const start = async (actionId: 'review.start' | 'subagents.delegate.start', input: Readonly<{
      accountId?: string; reportedOwner?: string; }> = {}) => {
      const requestId = `guest-run-${++requests}`;
      const accountId = input.accountId ?? guest.accountId;
      const custodianAccountId = input.reportedOwner ?? computerOwnerAccountId;
      const params = { sessionId, intent: actionId === 'review.start' ? 'review' : 'delegate', instructions: 'Look at the change.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null };
      const callerInputAuthorization = sealExternalActionRequesterAccountContextV1({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
          accountId, custodianAccountId, admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: encrypted ? 'e2ee' : 'plain', serverIdentityId: home, machineId: guest.machineId, installationId, actionId,
          requestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId } } }),
        credentials: { token: fixture.credentials.token }, purpose: { kind: 'machine_rpc', method, params },
        installationPublicKey: Buffer.from(publicKey, 'base64url'), randomBytes: nacl.randomBytes });
      return await fixture.rpc.handleRequest({ method: `${sessionId}:${method}`, params, traceId: requestId,
        requestId: `rpc_1111111${requests}-1111-4111-8111-111111111111`, callerAuthority: 'present_user', callerInputAuthorization,
        authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId, { admittedAgentStart: true })!,
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId: guest.machineId, installationId,
          role: 'use', encryptionMode: 'plain' },
      }, undefined, 'authenticated_home_socket').catch((error: unknown) => ({ thrown: String(error) }));
    };
    const started = { runId: expect.any(String) };
    expect(await start('review.start')).toMatchObject(started);
    expect(await start('subagents.delegate.start')).toMatchObject(started);
    // The Home names another owner than the one this computer is installed for.
    expect(await start('review.start', { reportedOwner: 'somebody-else' })).toMatchObject({ effectAttempted: false,
      failureCause: { errorCode: 'target_not_local' } });
    expect(await start('review.start', { accountId: 'stranger' })).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.requester_account_preparation' } });
    encrypted = true;
    expect(await start('subagents.delegate.start')).toMatchObject(started);
  } });
});
