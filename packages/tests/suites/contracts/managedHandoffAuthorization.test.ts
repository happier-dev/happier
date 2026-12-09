import { afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { auth } from '../../../../apps/server/sources/app/auth/auth';
import { createAuthenticatedTestApp } from '../../../../apps/server/sources/app/api/testkit/sqliteFastify';
import { installedSessionExternalActionStorage as storage } from '../../../../apps/server/sources/app/api/testkit/installedSessionExternalActionStorage';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../apps/cli/src/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliActionExecutor } from '../../../../apps/cli/src/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '../../../../apps/cli/src/settings/actionsSettingsProvider';
import { createCurrentSessionProjectionRecordFixture } from '../../../../apps/cli/src/testkit/backends/sessionFixtures';

const destination = { machineId: 'managed-guest', installationId: 'guest-installation' };

vi.mock('../../../../apps/server/sources/storage/db', async importOriginal => {
  const { installedSessionExternalActionStorage: storage } = await import(
    '../../../../apps/server/sources/app/api/testkit/installedSessionExternalActionStorage');
  const db = storage.db;
  const readMachine = async (input: Parameters<typeof db.machine.findUnique>[0]) => {
    if (input.where.id !== destination.machineId) return db.machine.findUnique(input);
    const source = await db.machine.findUnique({ where: { id: storage.state.machineId } });
    return source && { ...source, id: destination.machineId, installationId: destination.installationId };
  };
  const machine = {
    ...db.machine,
    findUnique: readMachine,
    findFirst: readMachine,
    findMany: async (input: Parameters<typeof db.machine.findMany>[0]) => {
      const rows = await db.machine.findMany(input);
      if (!input.where.id.in.includes(destination.machineId)) return rows;
      const guest = await readMachine({ where: { id: destination.machineId } });
      return guest ? [...rows, guest] : rows;
    },
  };
  return { ...await importOriginal<typeof import('../../../../apps/server/sources/storage/db')>(),
    db: { ...db, machine } };
});

afterEach(() => vi.unstubAllEnvs());

it('commits an admitted handoff to a managed Machine without a signed Machine inventory read', async () => {
  vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
  vi.stubEnv('HANDY_MASTER_SECRET', 'managed-handoff-test-secret');
  vi.stubEnv('AUTH_REQUIRED_LOGIN_PROVIDERS', '');
  const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(29));
  storage.state.publicKey = installation.publicKey;
  await auth.init();
  const { accountId, homeId, machineId, installationId, sessionId } = storage.state;
  const target = { kind: 'machine' as const, machineId };
  const actionId = 'session.handoff';
  const requestId = 'managed-handoff-request';
  const actionInput = { sessionId, targetMachineId: destination.machineId, workspaceAction: { kind: 'none' } };
  const credentials = { token: await auth.createToken(accountId, undefined, {
    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
  }), encryption: null };
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  app.decorate('resolveCurrentSessionMachine', async () => machineId);
  const signedReads: { machineId: string; effect: unknown; status: number; refusal: string | null }[] = [];
  const managedId = 'retained-guest';
  app.get<{ Params: { id: string } }>('/v1/machines/:id', {
    preHandler: app.authenticate,
    onSend: async (request, reply, payload) => {
      if (request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]) {
        const response = typeof payload === 'string' ? JSON.parse(payload) : null;
        signedReads.push({ machineId: request.params.id, effect: request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER],
          status: reply.statusCode, refusal: response?.authorizationRefusal ?? null });
      }
      return payload;
    },
  }, async (request, reply) => {
    const id = request.params.id;
    if (id !== machineId && id !== destination.machineId) return reply.code(404).send();
    return { machine: { id, kind: 'persistent', active: true,
      installationId: id === machineId ? installationId : destination.installationId,
      revokedAt: null, replacedByMachineId: null,
      managedMachineRef: id === destination.machineId ? { homeId, managedId } : null,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 } };
  });
  app.get('/v1/account/encryption/currentness', { preHandler: app.authenticate }, async () => ({
    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
    updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
  }));
  app.get('/v2/sessions/:id', { preHandler: app.authenticate }, async () => ({
    session: createCurrentSessionProjectionRecordFixture({
      id: sessionId, encryptionMode: 'plain', share: null, metadata: JSON.stringify({ machineId, path: '/repo' }),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }),
  }));
  const features = { features: {}, capabilities: {
    encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
  } };
  app.get('/v1/features', async () => features);
  app.get('/v1/features/authenticated', { preHandler: app.authenticate }, async () => features);
  try {
    const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const envelope = await auth.mintExternalActionExecutionAuthorization({
      accountId, actionId, serverIdentityId: homeId, machineId, target, requestId,
      authentication: { kind: 'account', tokenEpoch: storage.account.tokenEpoch },
      requestEnvelopeDigest: 'a'.repeat(43),
      handoffAdmission: { sessionId, sourceMachineId: machineId, sourceInstallationId: installationId,
        targetMachineId: destination.machineId, targetInstallationId: destination.installationId },
    });
    const accountAuthorization = await projectRequesterAccountActionAuthorization({
      authorization: envelope, serverIdentityId: homeId,
      bootstrap: { attribution: { serverId: homeId, accountId, machineId, installationId },
        credentials, serverHttpBaseUrl, isCurrent: async () => true },
    });
    if (!accountAuthorization) throw new Error('Requester Account custody must project');
    const authorization = await projectExternalActionRequesterHttpAuthorization({
      authorization: accountAuthorization, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl,
      target, installationId, privateKey: installation.secretKey, rootAdmitted: true, resolvedTargetAdmitted: true,
    });
    if (!authorization) throw new Error('Requester HTTP custody must project');

    // Keep host preparation, source enrichment and authorization real. The native
    // source Machine transport supplies the terminal Handoff result.
    const committed = vi.fn(async (_method: string, _request: unknown) => ({
      handoffId: 'moved', status: { handoffId: 'moved', status: 'completed', phase: 'finalizing', recoveryActions: [] },
      workspace: { kind: 'none' },
    }));
    const managedGuest = ManagedMachineV1Schema.parse({ id: managedId, homeId, custodianAccountId: accountId,
      enrolledMachineId: destination.machineId, allocation: 'bound', creationState: 'active', desired: 'start',
      desiredWhen: 'now', intentRevision: 4, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      controller: { machineId, installationId },
      observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
    });
    let reachedManagedWake = false;
    const executor = createCliActionExecutor({
      token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl,
      externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      machineActionDirectTargetTransport: { machineId, invoke: committed },
      managedMachineAction: async request => {
        expect(request).toMatchObject({ actionId: 'machines.managed.get', input: { homeId, managedId } });
        reachedManagedWake = true;
        return managedGuest;
      },
    });
    const result = await executor.execute(actionId, actionInput, {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: authorization.binding.custodianAccountId,
        machineId, installationId, role: authorization.binding.admittedMachineRole ?? 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: authorization.requesterHttpProjection?.isCurrent,
      serverId: homeId, serverIdentityId: homeId, actionRequestId: requestId,
      presentUserConfirmation: { actionId },
    });
    const outcome = result.ok ? result : { ok: result.ok, errorCode: result.errorCode };
    expect({ outcome, signedReads, nativeStarts: committed.mock.calls.length }).toMatchObject({
      outcome: { ok: true, result: { handoffId: 'moved', status: { status: 'completed' } } },
      signedReads: [],
      nativeStarts: 1,
    });
    expect(reachedManagedWake).toBe(true);
    expect(committed.mock.calls[0]?.slice(0, 2)).toEqual([RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3,
      expect.objectContaining({ sessionId, sourceMachineId: machineId, targetMachineId: destination.machineId })]);
  } finally {
    await app.close();
  }
});
