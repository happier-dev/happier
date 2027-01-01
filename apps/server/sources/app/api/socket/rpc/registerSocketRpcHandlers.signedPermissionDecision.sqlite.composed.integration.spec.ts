import { signExternalActionMachineRpcRequestV1, verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import {
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExecutionRunStartRequestSchema, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  SOCKET_RPC_EVENTS,
  type SocketRpcRequestPayload,
} from '@happier-dev/protocol/socketRpc';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { auth } from '@/app/auth/auth';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { encryptWithDataKey, decryptWithDataKey } from '../../../../../../cli/src/api/encryption';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { resolveSessionScopedSocketBinding } from '@/app/api/socket/sessionScopedBinding';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import {
  createFakeSocket,
  createSocketRoomDiscoveryHarness,
  triggerSocketHandler,
} from '@/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { readCurrentSessionInputMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { registerSocketRpcHandlers } from './registerSocketRpcHandlers';

/**
 * An approved replay of `session.permission.respond` carries the requester's
 * signed root through the CLI Session transport (cliPermissionActionDeps →
 * sessionRpc → callSocketRpc). Home admits that root once; the router consumes
 * it and routes to the Session's current publisher.
 */
describe('signed Session permission decision RPC admission', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'signed-permission-decision-',
      initAuth: true,
      env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
    });
  }, 300_000);
  afterAll(async () => {
    await harness?.close();
  });

  type Requester = 'present_user' | 'terminal';
  const sideQuestionMethods = {
    'execution.run.start': SESSION_RPC_METHODS.SIDE_QUESTION_START_V1,
    'execution.run.stop': SESSION_RPC_METHODS.SIDE_QUESTION_STOP_V1,
    'execution.run.cancel_turn': SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
    'execution.run.action': SESSION_RPC_METHODS.SIDE_QUESTION_PROMOTE_V1,
  } as const;

  async function fixture(
    requester: Requester,
    effectActionId: 'session.permission.respond' | 'session.message.send' | keyof typeof sideQuestionMethods = 'session.permission.respond',
    sharedMode?: 'plain' | 'e2ee',
    sharedRunRequester?: boolean,
  ) {
    const ownerContentKey = sharedMode === 'e2ee' ? nacl.box.keyPair().publicKey : null;
    const sessionKey = nacl.randomBytes(32);
    const accountData = {
      encryptionMode: sharedMode ?? 'plain',
      ...(ownerContentKey ? createSignedAccountContentBinding(ownerContentKey) : { publicKey: null }),
    };
    const account = await db.account.create({ data: accountData });
    const actor = sharedMode ? await db.account.create({ data: {
      encryptionMode: sharedMode,
      ...(sharedMode === 'e2ee' ? createSignedAccountContentBinding(nacl.box.keyPair().publicKey) : {}),
    } }) : account;
    const keys = installationKeyPairFixture();
    const machineKey = ownerContentKey ? nacl.randomBytes(32) : null;
    const machine = await db.machine.create({
      data: {
        id: randomUUID(),
        accountId: sharedRunRequester ? actor.id : account.id,
        installationId: randomUUID(),
        ...(sharedRunRequester ? { active: true, operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
          operationProtocolCapabilitiesRevision: 1 } : {}),
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
        metadata: machineKey ? encodeBase64(encryptWithDataKey({}, machineKey)) : encodePlainMachineStoredContent({ host: 'signed-action', platform: 'linux',
          happyCliVersion: 'test', homeDir: '/home/signed-action', happyHomeDir: '/home/signed-action/.happier' }),
        dataEncryptionKey: machineKey && ownerContentKey ? sealEncryptedDataKeyEnvelopeV1({
          purpose: 'machine', suite: 'legacy', dataKey: machineKey,
          recipientPublicKey: ownerContentKey, randomBytes: nacl.randomBytes,
        }) : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      },
    });
    const session = await db.session.create({
      data: {
        accountId: account.id,
        tag: randomUUID(),
        metadata: ownerContentKey ? encodeBase64(encryptWithDataKey({}, sessionKey)) : '{}',
        encryptionMode: sharedMode ?? 'plain',
      },
    });
    const grant = sharedMode ? await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
      createdByAccountId: account.id, accountId: actor.id, accessLevel: 'edit' } }) : null;
    if (sharedRunRequester) {
      expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: actor.id,
        machineId: machine.id, principal: { kind: 'account', accountId: account.id }, level: 'view' })))
        .toMatchObject({ kind: 'saved' });
    } else if (sharedMode) {
      // The signed machine-placed Action already requires Full Machine access.
      // Keep that grant fixed while varying Session access in the Cancel test.
      await db.machineGrant.create({ data: {
        machineId: machine.id,
        principalKind: 'account',
        accountId: actor.id,
        accessLevel: 'view',
        accessClass: 'full',
        createdByAccountId: machine.accountId,
      } });
    }
    await db.accessKey.create({
      data: {
        accountId: account.id,
        machineId: machine.id,
        sessionId: session.id,
        data: 'session-key',
      },
    });

    const terminal = requester === 'terminal';
    const token = await auth.createToken(
      actor.id,
      undefined,
      terminal
        ? { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' }
        : { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' },
    );
    const sideQuestion = sharedRunRequester || effectActionId !== 'session.permission.respond' && effectActionId !== 'session.message.send';
    const target = sideQuestion
      ? { kind: 'machine' as const, machineId: machine.id }
      : { kind: 'session' as const, sessionId: session.id };
    const cancelInput = { runId: 'side-question', occurrenceId: 'current-occurrence', turnId: 'current-turn' };
    const sharedRunInput = sharedRunRequester ? ExecutionRunStartRequestSchema.parse({
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Inspect the Session changes.', permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    }) : undefined;
    const actionInput = sharedRunInput ? { sessionId: session.id, ...sharedRunInput } : effectActionId === 'execution.run.cancel_turn'
      ? { sessionId: session.id, ...cancelInput, sideQuestion: true }
      : effectActionId === 'session.message.send' ? {
      sessionId: session.id,
      message: 'Follow up',
    } : {
      sessionId: session.id,
      requestId: 'tool-call-1',
      decision: 'allow',
    };
    const envelope = {
      v: 1 as const,
      requestId: randomUUID(),
      target,
      input: actionInput,
    };
    const presence = createSessionPublisherPresence();
    const attributedAccount = sharedRunRequester ? await db.account.create({ data: { encryptionMode: 'plain' } }) : null;
    const source = attributedAccount ? await db.session.create({ data: {
      accountId: actor.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
    } }) : null;
    if (source) {
      await db.accessKey.create({ data: { accountId: actor.id, machineId: machine.id, sessionId: source.id, data: 'source-key' } });
      const socket = createFakeSocket({ id: randomUUID(), data: { clientType: 'session-scoped', userId: actor.id,
        sessionId: source.id, machineId: machine.id } });
      qualifyCurrentAccountStoredContentSocket(socket);
      expect(await presence.registerPublisher({ socket, binding: { accountId: actor.id, machineId: machine.id, sessionId: source.id },
        completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
    }
    const serverId = await getOrCreateServerIdentityId();
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(
      await auth.mintExternalActionExecutionAuthorization({
        serverIdentityId: serverId,
        accountId: actor.id,
        authentication: {
          kind: terminal ? 'terminal' : 'account',
          tokenEpoch: actor.tokenEpoch,
        },
        actionId: effectActionId,
        machineId: machine.id,
        target,
        requestId: envelope.requestId,
        requestEnvelopeDigest:
          computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(source && attributedAccount ? {
          sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
          sessionActionOrigin: { v: 1 as const, caller: { kind: 'session' as const, sessionId: source.id, starterDepth: 0, turnDepth: 1 },
            sourceTurnId: 'source-turn', requestId: envelope.requestId, callerPermissionMode: 'default' as const,
            actionRequestAttributionV1: { requestRef: 'source-turn', requester: { serverId, accountId: attributedAccount.id },
              persona: { serverId, sessionId: source.id }, origin: null } },
        } : {}),
      }, source ? { resolveCurrentSessionMachine: async () => machine.id } : undefined),
    );
    const methodSuffix = sharedRunRequester ? SESSION_RPC_METHODS.EXECUTION_RUN_START : effectActionId === 'session.permission.respond' || effectActionId === 'session.message.send'
      ? RPC_METHODS.SESSION_PERMISSION_RESPOND : sideQuestionMethods[effectActionId];
    const request = sharedRunInput ?? (methodSuffix === RPC_METHODS.SESSION_PERMISSION_RESPOND ? buildSessionPermissionRespondRpcParamsV1({
      id: 'tool-call-1',
      decision: 'allow',
    }) : effectActionId === 'execution.run.cancel_turn' ? cancelInput : { runId: 'run-side-question' });
    // sessionRpc seals the requester's own credential for this exact Session RPC purpose.
    const authorization = sealExternalActionRequesterAccountContextV1({
      authorization: root,
      credentials: { token },
      invocation: {
        caller: root.binding.sessionActionOrigin?.caller ?? { kind: 'host' },
        surface: root.binding.sessionActionOrigin ? 'agent' : 'cli',
        authority: terminal || root.binding.sessionActionOrigin ? 'account_automation' : 'present_user',
      },
      purpose: { kind: 'machine_rpc', method: methodSuffix, params: request },
      ...installationRecipientFixture(keys),
      randomBytes: nacl.randomBytes,
    });

    const method = `${session.id}:${methodSuffix}`;
    const encodeParams = (callId: string) => socketRpcCodec.encodeParams(sharedMode === 'e2ee' ? {
      mode: 'e2ee', cipher: {
        encryptRaw: async value => encodeBase64(encryptWithDataKey(value, sessionKey)),
        decryptRaw: async value => decryptWithDataKey(decodeBase64(value, 'base64'), sessionKey),
      },
    } : { mode: 'plain' }, request, { method, callId });
    const publisherBinding = sharedRunRequester ? await resolveSessionScopedSocketBinding({
      userId: account.id, sessionId: session.id, machineId: machine.id,
    }) : undefined;
    if (publisherBinding && !publisherBinding.ok) throw new Error(JSON.stringify(publisherBinding));
    const forwarded: SocketRpcRequestPayload[] = [];
    const publisher = createFakeSocket({
      id: `publisher-${requester}`,
      data: {
        clientType: 'session-scoped',
        userId: account.id,
        sessionId: session.id,
        machineId: machine.id,
        ...(publisherBinding ? { sessionScopedBinding: publisherBinding.binding } : {}),
      },
      timeout: () => ({
        emitWithAck: async (_event, packet: SocketRpcRequestPayload) => {
          forwarded.push(packet);
          return { ok: true };
        },
      }),
    });
    qualifyCurrentAccountStoredContentSocket(publisher);
    const publisherRegistration = await presence.registerPublisher({
        socket: publisher,
        binding: {
          accountId: account.id,
          sessionId: session.id,
          machineId: machine.id,
        },
        completeActivitySnapshot: { state: 'active', activeCount: 1 },
    });
    expect(publisherRegistration).toMatchObject({ status: 'registered' });
    const runtimeTarget = await readCurrentSessionInputMachineTargetInTx(db, {
      accountId: account.id,
      sessionId: session.id,
      machineId: machine.id,
    });
    await db.session.update({
      where: { id: session.id },
      data: { runtimeMachineTarget: runtimeTarget },
    });

    const rooms = new Map<string, readonly unknown[]>([
      [`rpc:${account.id}:${method}`, [publisher]],
      [publisher.id, [publisher]],
      [`session:${session.id}:${account.id}`, [publisher]],
    ]);
    const io = createSocketRoomDiscoveryHarness(
      async (room) => rooms.get(room) ?? [],
    );
    // The replay executor connects with the requester's own credential.
    const caller = createFakeSocket({
      id: `caller-${requester}`,
      data: {
        clientType: 'user-scoped',
        userId: actor.id,
        authTokenKind: terminal ? 'terminal' : 'account',
        tokenEpoch: actor.tokenEpoch,
        authAuthority: terminal ? 'account_automation' : 'present_user',
        authTokenAuthenticationEvidence: [],
      },
    });
    qualifyCurrentAccountStoredContentSocket(caller);
    registerSocketRpcHandlers({
      userId: actor.id,
      socket: caller as unknown as Socket,
      io,
      sessionPublisherPresence: presence,
    });

    const signedPacket = async (signingKey = keys.secretKey) => {
      const requestId = randomUUID();
      const params = await encodeParams(requestId.replaceAll('-', ''));
      return {
        method,
        requestId,
        params,
        authorization: { kind: 'session.write', sessionId: session.id },
        externalActionExecution: {
          v: 1 as const,
          authorization,
          effectActionId,
          target,
          installationId: machine.installationId!,
          machineSignature: signExternalActionMachineRpcRequestV1({
            authorizationToken: authorization.token,
            requesterAccountContext: authorization.requesterAccountContext,
            effectActionId,
            target,
            installationId: machine.installationId!,
            event: SOCKET_RPC_EVENTS.CALL,
            method,
            requestId,
            params,
            privateKey: signingKey,
          }),
        },
      };
    };
    return {
      account,
      actor,
      attributedAccount,
      grant,
      machine,
      session,
      caller,
      forwarded,
      method,
      encodeParams,
      signedPacket,
    };
  }

  it('forwards the attributed requester of a shared Run start from an Agent', async () => {
    const { actor, attributedAccount, caller, forwarded, signedPacket } =
      await fixture('present_user', 'execution.run.start', 'plain', true);
    expect(attributedAccount?.id).toBeDefined();
    expect(attributedAccount?.id).not.toBe(actor.id);
    const callback = vi.fn();
    await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, await signedPacket(), callback);
    expect.soft(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
    expect(forwarded).toMatchObject([{ actingAccountId: attributedAccount?.id, callerAuthority: 'account_automation' }]);
  });

  it.each(['execution.run.start', 'execution.run.stop', 'execution.run.action'] as const)(
    'routes signed Side Question %s without a second routing read for placement',
    async (actionId) => {
      const f = await fixture('present_user', actionId);
      const ack = vi.fn();
      const requests: string[] = [];
      const packet = await f.signedPacket();
      const stopObserving = observeSqliteRequests({ before: ({ model, action }) => { requests.push(`${model}.${action}`); } });
      try {
        await triggerSocketHandler(f.caller, SOCKET_RPC_EVENTS.CALL, packet, ack);
      } finally {
        stopObserving();
      }
      expect(ack).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
      expect(f.forwarded).toHaveLength(1);
      expect(f.forwarded[0]?.method).toBe(`${f.session.id}:${sideQuestionMethods[actionId]}`);
      expect(requests.filter(request => request === 'Session.findUnique'), requests.join(' → ')).toHaveLength(3);
    },
  );

  it.each(['plain', 'e2ee'] as const)('relays signed Cancel from a separate editor of a %s Session', async mode => {
    const f = await fixture('present_user', 'execution.run.cancel_turn', mode);
    const call = async (packet: Awaited<ReturnType<typeof f.signedPacket>>) => {
      const ack = vi.fn();
      await triggerSocketHandler(f.caller, SOCKET_RPC_EVENTS.CALL, packet, ack);
      expect(ack).toHaveBeenCalledOnce();
      return ack.mock.calls[0]![0];
    };
    const packet = await f.signedPacket();
    expect(await call(packet)).toMatchObject({ ok: true });
    expect(f.forwarded).toHaveLength(1);
    expect(f.forwarded[0]).toMatchObject({
      method: f.method,
      params: packet.params,
      callerInputAuthorization: { binding: { accountId: f.actor.id, actionId: 'execution.run.cancel_turn' } },
      authorization: { kind: 'session.write', sessionId: f.session.id },
    });
    expect(f.forwarded[0]?.authorization).not.toHaveProperty('authority');
    await db.sessionGrant.update({ where: { id: f.grant!.id }, data: { accessLevel: 'view' } });
    expect(await call(await f.signedPacket())).toMatchObject({ ok: false });
    await db.sessionGrant.delete({ where: { id: f.grant!.id } });
    expect(await call(await f.signedPacket())).toMatchObject({ ok: false });
    expect(f.forwarded).toHaveLength(1);
  });

  it('routes the Session owner\'s terminal-signed Side Question start and refuses it after revocation or Machine withdrawal', async () => {
    // A CLI sign-in is a terminal credential: person-class, with its fixed automation floor.
    const f = await fixture('terminal', 'execution.run.start');
    const admitted = vi.fn();
    await triggerSocketHandler(f.caller, SOCKET_RPC_EVENTS.CALL, await f.signedPacket(), admitted);
    expect(admitted).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
    expect(f.forwarded.map(packet => packet.method)).toEqual([`${f.session.id}:${SESSION_RPC_METHODS.SIDE_QUESTION_START_V1}`]);

    await db.accessKey.deleteMany({ where: { sessionId: f.session.id } });
    const withdrawn = vi.fn();
    await triggerSocketHandler(f.caller, SOCKET_RPC_EVENTS.CALL, await f.signedPacket(), withdrawn);
    expect(withdrawn).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: 'RPC_FORBIDDEN' }));

    expect(f.forwarded).toHaveLength(1);

    const g = await fixture('terminal', 'execution.run.start');
    await db.account.update({ where: { id: g.account.id }, data: { tokenEpoch: { increment: 1 } } });
    const revoked = vi.fn();
    await triggerSocketHandler(g.caller, SOCKET_RPC_EVENTS.CALL, await g.signedPacket(), revoked);
    expect(revoked).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(g.forwarded).toEqual([]);
  });

  it.each(['present_user', 'terminal'] as const)(
    'routes the approved %s replay to the Session publisher once',
    async (requester) => {
      const f = await fixture(requester);
      const ack = vi.fn();
      await triggerSocketHandler(
        f.caller,
        SOCKET_RPC_EVENTS.CALL,
        await f.signedPacket(),
        ack,
      );
      expect(ack).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
      expect(f.forwarded).toHaveLength(1);
      expect(f.forwarded[0]).toMatchObject({
        method: f.method,
        authorization: {
          kind: 'session.permission.respond',
          sessionId: f.session.id,
          actor: { kind: 'accountUser', accountId: f.account.id },
        },
      });
    },
  );

  it('refuses a valid signed message effect on the Session permission response method', async () => {
    const f = await fixture('present_user', 'session.message.send');
    const packet = await f.signedPacket();
    const execution = packet.externalActionExecution;
    // The installation signed this exact method and mismatched effect; refusal
    // must not depend on a substituted signature or terminal credential floor.
    expect(verifyExternalActionMachineRpcRequestV1({
      authorizationToken: execution.authorization.token,
      requesterAccountContext: execution.authorization.requesterAccountContext,
      effectActionId: execution.effectActionId,
      target: execution.target,
      installationId: execution.installationId,
      event: SOCKET_RPC_EVENTS.CALL,
      method: packet.method,
      requestId: packet.requestId,
      params: packet.params,
      publicKey: f.machine.installationMlDsa65PublicKey!,
      signature: execution.machineSignature,
    })).toBe(true);
    const ack = vi.fn();
    await triggerSocketHandler(f.caller, SOCKET_RPC_EVENTS.CALL, packet, ack);
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, errorCode: 'RPC_FORBIDDEN' }),
    );
    expect(f.forwarded).toEqual([]);
  });

  it('refuses an unadmitted terminal decision and a substituted installation signature', async () => {
    const f = await fixture('terminal');
    const unsigned = vi.fn();
    const unsignedRequestId = randomUUID();
    await triggerSocketHandler(
      f.caller,
      SOCKET_RPC_EVENTS.CALL,
      {
        method: f.method,
        requestId: unsignedRequestId,
        params: await f.encodeParams(unsignedRequestId.replaceAll('-', '')),
        authorization: { kind: 'session.write', sessionId: f.session.id },
      },
      unsigned,
    );
    expect(unsigned).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, errorCode: 'RPC_FORBIDDEN' }),
    );
    const forged = vi.fn();
    await triggerSocketHandler(
      f.caller,
      SOCKET_RPC_EVENTS.CALL,
      await f.signedPacket(installationKeyPairFixture().secretKey),
      forged,
    );
    expect(forged).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, errorCode: 'RPC_FORBIDDEN' }),
    );
    expect(f.forwarded).toEqual([]);
  });
});
