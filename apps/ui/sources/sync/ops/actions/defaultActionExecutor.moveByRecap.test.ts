import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { prepareExternalActionResponseV2, openExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AccountSignInForOtherComputerInputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionForkPoint } from '@happier-dev/protocol/sessions/forkPoint';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROFILE_RECORD_READ_ROUTE_V1, ProfileRecordV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerOtherComputerSignInForTests, createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { executeSessionHandoffAction } from '@/sync/domains/sessionHandoff/executeSessionHandoffAction';
import { presentWorkspaceSyncFailure } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { Encryption } from '@/sync/encryption/encryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { t } from '@/text';

const steps: string[] = [];
let daemonAnswer: (request: SocketRpcRequestPayload) => unknown;
installSessionActionRpcBoundary(request => daemonAnswer(request));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
afterAll(restoreExecutorModuleLoader);
const { storage } = await import('@/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const originalState = storage.getState();

const HOME = 'srv_move';
const SESSION = 'moved-session';
const BENS = 'machine-ben';
const GRACES = 'machine-grace';
const INSTALLATION = 'installation-ben';
const bytes = (value: number) => new Uint8Array(32).fill(value);

/** Ben's computer with the keys its start is sealed to, signed by Ben as the Home delivers them. */
async function bensInstallation() {
  const ben = bytes(62);
  const account = nacl.sign.keyPair.fromSeed(ben);
  const machine = installationKeyPairFixture(bytes(63));
  const machineXWing = await createXWingDraft11Recipient(bytes(64));
  const signing = deriveAccountSigningSeedV2(ben);
  const accountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(signing), 'base64url');
  const installationMlDsa65PublicKey = encodeBase64(machine.publicKey, 'base64url');
  const installationXWingPublicKey = encodeBase64(machineXWing.publicKey, 'base64url');
  const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: ben, accountMlDsa65Pk, randomBytes: getRandomBytes,
    payload: { v: 1, homeId: HOME, accountId: 'ben', machineId: BENS, installationId: INSTALLATION,
      installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
  const binding = { v: 1 as const, homeId: HOME, accountId: 'ben', ed25519Pk: encodeBase64(account.publicKey, 'base64url'), mlDsa65Pk: accountMlDsa65Pk,
    xWingDraft11Pk: encodeBase64((await createXWingDraft11Recipient(bytes(65))).publicKey, 'base64url'), predecessorInstallations: [] };
  return { machine, machineXWing, installationRecipient: { installationId: INSTALLATION, installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding,
    custodianRecipient: { recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: { binding,
      incumbentSignature: encodeBase64(nacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), account.secretKey), 'base64url'),
      possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signing, getRandomBytes), 'base64url') } } } };
}

describe("an encrypted Session moves to another person's computer", () => {
  let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
  let serverId = '';

  beforeEach(async () => {
    steps.length = 0;
    storage.setState(originalState, true);
    await homes.reset();
  });
  afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    storage.setState(originalState, true);
    vi.restoreAllMocks();
  });

  async function world(options: Readonly<{ onBens?: boolean; fromGraces?: boolean; withoutFolder?: boolean; folderThere?: boolean; cancels?: boolean; readRefused?: boolean;
    sessionMode?: 'plain' | 'e2ee'; alreadyPlaced?: boolean; answerDuringStop?: boolean; guestCanOnlyUse?: boolean; restricted?: boolean; presetSource?: 'named' | 'crew';
    launchRefusal?: Extract<SessionSpawnNewResultV1, { type: 'error' }>; conflictingTranscriptLinks?: boolean;
    quietInterval?: number | null }> = {}) {
    // Only the native dialog is replaced: it asks once before the first use of somebody else's computer.
    vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, buttons) => {
      steps.push('question');
      buttons?.at(options.cancels ? 0 : -1)?.onPress?.();
    });
    const secret = bytes(71);
    const dataKey = bytes(72);
    const credentials = { token: createAccountTokenForTests('ada', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://move.test', serverIdentityId: HOME, accountId: 'ada', currentAccount: true,
      accountEncryptionMode: 'e2ee', credentials });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
    homes.answer(serverId, 'POST /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'updated', revision: 1, cursor: 1 } });
    homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });

    const runsOn = options.fromGraces ? GRACES : options.onBens ? BENS : 'machine-own';
    const presetId = 'repository-environment';
    if (options.presetSource) {
      const record = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Repository environment',
          createdAt: 1, updatedAt: 1, extraEnvironmentVariables: [{ name: 'BUILD_CHANNEL', value: 'preview' }] } } });
      const codec = { mode: 'e2ee' as const, material: { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
      const content = sealProfileRecordContentV1({ ...codec, record });
      const transfer = sealProfileTransferContentV1({ ...codec,
        record: { v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } });
      homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
        row: { status: 'present', revision: 1, content }, transferControl: { status: 'present', revision: 1, content: transfer },
      } });
    }
    const admittedPreset = options.presetSource === 'crew' ? {
      sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({ v: 1,
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'test:crew', creationKey: SESSION }),
        recipe: { execution: { machineId: runsOn, directory: { kind: 'path', path: '/home/ada/app' } },
          organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          modelSelection: null, profileId: null, admittedPresetSecretBindingsV1: { presetId, requirements: [], bindings: {} },
          requestedPermissionMode: 'default', agentModeId: null, configuration: null, connectedServices: null,
          capabilitySelection: null, transcriptStorage: 'persisted', terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null },
      }),
    } : options.presetSource === 'named' ? { profileId: presetId } : {};
    const openedMetadata = { ...admittedPreset, path: '/home/ada/app', host: 'ada.local', homeDir: '/home/ada', machineId: runsOn,
      flavor: 'codex', permissionMode: 'default' as const, permissionModeUpdatedAt: 1,
      ...(options.quietInterval === undefined ? {} : { tellLeadWhenQuietAfterMs: options.quietInterval }), ...(options.withoutFolder ? { sessionDirectoryV1: { v: 1 as const, kind: 'managed' as const } } : {}) };
    const linkedTranscript = {
      v: 1, agentId: 'codex', machineId: runsOn, remoteSessionId: 'native-conversation',
      source: { kind: 'codexHome', home: 'user' },
    };
    const storedMetadata = options.conflictingTranscriptLinks ? {
      ...openedMetadata,
      externalSessionV1: linkedTranscript,
      directSessionV1: {
        v: 1, providerId: 'codex', machineId: runsOn, remoteSessionId: 'different-conversation',
        source: linkedTranscript.source,
      },
    } : openedMetadata;
    const [metadata] = await new AES256Encryption(dataKey).encrypt([storedMetadata]);
    const plainSession = createPlainSessionCurrentProjectionRecordFixture({
      id: SESSION, active: true, metadata: openedMetadata,
    });
    const { ownerMetadata, ...plainRow } = plainSession;
    if (ownerMetadata?.t !== 'plain') throw new Error('Expected plain owner metadata in the fixture');
    const row = options.sessionMode === 'plain' ? {
      ...plainSession,
      ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
        ownerMetadata: ownerMetadata.v,
        randomBytes: nacl.randomBytes,
      }),
    } : { ...plainRow, encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0 as const, metadata: encodeBase64(metadata!, 'base64'),
      dataEncryptionKey: encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64') };
    let transcriptHead = 1;
    const sessions = createSessionMetadataHttpBoundary(() => ({}));
    sessions.replaceSession(SESSION, row);

    const ben = await bensInstallation();
    const bensRow = { ...createPlainMachineRowFixture({ id: BENS, accountId: 'ben' }), accessClass: options.restricted ? 'restricted' as const : 'full' as const, installationId: INSTALLATION,
      installationMlDsa65PublicKey: ben.installationRecipient.installationMlDsa65PublicKey,
      access: { custodian: { accountId: 'ben', displayName: 'Ben' }, role: options.guestCanOnlyUse ? 'use' as const : 'manage' as const, resourceMode: 'plain' as const,
        accessState: 'ready' as const, sessionStart: 'scoped' as const } };
    // Ada's own computer talks to her devices with a key of her Account.
    const adas = await Encryption.create(secret);
    await adas.initializeMachines(new Map([['machine-own', null]]));
    const adasMachine = adas.getMachineEncryption('machine-own')!;
    const own = createPlainMachineRowFixture({ id: 'machine-own', accountId: 'ada' });
    const ownerMachine = { ...own, dataEncryptionKey: null, metadata: await adasMachine.encryptRaw(createMachineFixture().metadata),
      access: { ...own.access, resourceMode: 'e2ee' as const } };
    const ownTarget = 'machine-own-second';
    const graces = createPlainMachineRowFixture({ id: GRACES, accountId: 'grace' });
    const gracesRow = { ...graces, installationId: 'installation-grace', accessClass: 'full' as const,
      access: { ...graces.access, role: 'manage' as const, sessionStart: 'scoped' as const } };
    const rows = [ownerMachine, { ...ownerMachine, id: ownTarget }, bensRow, ...(options.fromGraces ? [gracesRow] : [])];
    homes.answer(serverId, '/v1/machines', { body: rows });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
      body: await createMachineReadBatchResponseFixture(body, id => rows.find(machine => machine.id === id) ?? null).json() }) });
    for (const machine of rows) homes.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine } });
    homes.answer(serverId, `GET /v1/machines/${BENS}/access`, { body: { machineId: BENS, custodian: bensRow.access.custodian,
      access: { ...bensRow.access, effectiveAccessClass: bensRow.accessClass },
      canManage: !options.guestCanOnlyUse, grants: [], ownDirectGrant: false, ownAccessSources: [] } });

    const signInRequests: { machineId: string; fromApp: boolean }[] = [];
    connection = await restoreServerAccountForTest({ serverUrl: 'https://move.test', accountId: 'ada', serverIdentityId: HOME, credentials,
      request: createSessionReadBatchFetchBoundary(async (url, init) => {
        const target = new URL(String(url));
        const opensSession = target.pathname.endsWith(`/sessions/${SESSION}`);
        if (opensSession && options.readRefused) return Response.json({ error: 'forbidden' }, { status: 403 });
        const signIn = answerOtherComputerSignInForTests(target, init, 'ada');
        if (signIn) {
          const { machineId } = AccountSignInForOtherComputerInputSchema.parse(JSON.parse(String(init?.body)));
          signInRequests.push({ machineId, fromApp: new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}` });
          return signIn;
        }
        return (opensSession ? sessions.handle(url, init) : null) ?? await homes.request(url, init);
      }) });
    storage.getState().activateProfileScope({ serverId, accountId: 'ada' });
    const machines = [createMachineFixture({ id: 'machine-own' }), createMachineFixture({ id: ownTarget }), createMachineFixture({ id: BENS, access: bensRow.access, ...(options.restricted ? { accessClass: 'restricted' as const } : {}) }),
      ...(options.fromGraces ? [createMachineFixture({ id: GRACES, access: gracesRow.access, accessClass: 'full' })] : [])];
    storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])), machineListByServerId: { [serverId]: machines } });
    installSessionActionFixture({ homes, storage, serverId, session: { id: SESSION, active: true, encryptionMode: options.sessionMode ?? 'e2ee', metadata: openedMetadata } });

    daemonAnswer = async request => {
      if (request.method === `machine-own:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`) {
        steps.push('native');
        const transport = { mode: 'e2ee' as const, cipher: adasMachine };
        const { callId } = await socketRpcCodec.decodeRequestParams(transport, request.params, request.method);
        return socketRpcCodec.encodeResponse(transport, { handoffId: 'native-move',
          status: { handoffId: 'native-move', status: 'completed', phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } }, callId);
      }
      if (request.method === `${BENS}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
        steps.push('folder');
        return { ok: true, directory: '/home/ben/app', directoryKind: 'path', directoryCreationRequired: options.folderThere === false, checkout: null };
      }
      if (request.method === `${ownTarget}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
        steps.push('folder');
        const transport = { mode: 'e2ee' as const, cipher: adasMachine };
        const { callId } = await socketRpcCodec.decodeRequestParams(transport, request.params, request.method);
        return socketRpcCodec.encodeResponse(transport, {
          ok: true, directory: '/home/ben/app', directoryKind: 'path', directoryCreationRequired: false, checkout: null,
        }, callId);
      }
      if (request.method === `machine-own:${RPC_METHODS.STOP_SESSION}`) {
        steps.push('stop');
        const transport = { mode: 'e2ee' as const, cipher: adasMachine };
        const { callId } = await socketRpcCodec.decodeRequestParams(transport, request.params, request.method);
        if (options.answerDuringStop) transcriptHead += 1;
        sessions.replaceSession(SESSION, { ...row, active: false, seq: transcriptHead });
        return socketRpcCodec.encodeResponse(transport, { status: 'stopped' }, callId);
      }
      if (request.method === `${GRACES}:${RPC_METHODS.STOP_SESSION}`) {
        steps.push('stop-grace');
        sessions.replaceSession(SESSION, { ...row, active: false });
        return { status: 'stopped' };
      }
      throw new Error(`Unexpected daemon request ${request.method}`);
    };
    const started: Array<ReturnType<typeof openStart>> = [];
    const root = (requestId: string) => ({ serverIdentityId: HOME, accountId: 'ada', authentication: { kind: 'account' as const, tokenEpoch: 0 },
      actionId: 'session.spawn_new' as const, requestId, target: { kind: 'machine' as const, machineId: BENS } });
    const openStart = (body: unknown) => {
      const { envelope, executionAuthorization: authorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      if (!authorization || envelope.v !== 2) throw new Error('Expected a sealed start');
      const box = openManagedControllerActionCodecV1({ authorization, machineId: BENS, installationId: INSTALLATION, serverIdentityId: HOME,
        includeInvocation: true, installationXWing: { recipient: ben.machineXWing, kem } });
      if (!box?.restrictedSessionBirth) throw new Error('Expected a Session in the box');
      return { envelope, box, atSeq: authorization.binding.movesSession?.atSeq, birth: box.restrictedSessionBirth, input: openExternalActionRequestV2({ envelope, binding: root(envelope.requestId), material: box.material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input };
    };
    const kem = await loadXWingDraft11();
    homes.answer(serverId, 'POST /v1/actions/session.spawn_new/execution-authorization', { select: body => {
      steps.push('sign');
      const { envelope, movesSessionId, restrictedSpawnBeforeActionSelection } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { body: { v: 1, token: 'signed-move', binding: { ...root(envelope.requestId!), machineId: BENS, installationId: INSTALLATION, custodianAccountId: 'ben',
        accountEncryptionMode: 'e2ee', restrictedSessionSpawnCodec: true, sealsRequesterSignIn: true, restrictedSpawnBeforeActionSelection,
        ...(movesSessionId ? { movesSession: { sessionId: movesSessionId, fromMachineId: options.alreadyPlaced ? BENS : runsOn,
          fromInstallationId: options.alreadyPlaced ? INSTALLATION : options.fromGraces ? gracesRow.installationId : 'installation-own', atSeq: transcriptHead } } : {}),
        machineRuntimeDemand: 'required', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
        installationRecipient: ben.installationRecipient } };
    } });
    // The Home signs the native move to somebody else's computer before the source hears of it.
    homes.answer(serverId, 'POST /v1/actions/session.handoff/execution-authorization', { select: () => {
      steps.push('native');
      return { status: 403, body: { error: 'forbidden' } };
    } });
    homes.answer(serverId, 'POST /v1/actions/session.spawn_new', { select: body => {
      steps.push('start');
      const start = openStart(body);
      started.push(start);
      const { sessionId } = start.birth;
      homes.answer(serverId, `POST /v1/access-keys/${sessionId}/${BENS}`, { body: { success: true } });
      homes.answer(serverId, `POST /v1/sessions/${sessionId}/machine-secret-grants`, { body: { ok: true, grants: [] } });
      return { body: prepareExternalActionResponseV2({ request: start.envelope, binding: root(start.envelope.requestId), executedMachineId: BENS,
        material: start.box.material, randomBytes: getRandomBytes, execution: { ok: true,
          result: options.launchRefusal ?? { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId } } }).response };
    } });
    const executor = createDefaultActionExecutor({ openSession: vi.fn(), presentUserActionConfirmation: async () => true });
    const fork = (forkPoint: SessionForkPoint, strategy: 'replay' | 'native' = 'replay') => executor
      .execute('session.fork', { sessionId: SESSION, serverId, forkPoint, strategy, requestId: 'fork-1' }, { surface: 'ui', authority: 'present_user', serverId });
    const openOwnerMetadata = (envelope: unknown) => openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) }, envelope });
    const context = { surface: 'ui', authority: 'present_user', serverId } as const;
    return { dataKey, started, signInRequests, fork, openOwnerMetadata, executor, context,
      readPublishedMetadata: async () => {
        const response = sessions.handle(new URL(`https://test.invalid/v2/sessions/${SESSION}`));
        if (!response?.ok) throw new Error('Expected to read the published Session');
        return openOwnerMetadata((await response.json()).session.ownerMetadata);
      },
      move: (targetMachineId = BENS) => executor.execute('session.handoff', { sessionId: SESSION, targetMachineId,
        ...(options.withoutFolder ? {} : { targetPath: '/home/ben/app' }) }, context) };
  }

  it.each([
    ['in a folder', false, 180_000], ['without a folder', true, null],
  ] as const)('and is accepted there with its own id and key (%s)', async (_name, withoutFolder, quietInterval) => {
    const { started, dataKey, move } = await world({ withoutFolder, quietInterval });
    const result = await move();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
    // Home confirms the source before the App stops it.
    expect(steps).toEqual([...(withoutFolder ? [] : ['folder']), 'question', 'sign', 'stop', 'start']);
    expect(started[0]?.birth.sessionId).toBe(SESSION);
    expect(decodeBase64(started[0]!.birth.sessionDataKey)).toEqual(dataKey);
    expect(started[0]?.box.startValues?.tellLeadWhenQuietAfterMs).toBe(quietInterval);
    expect(started[0]?.input).toMatchObject({ directory: withoutFolder ? { kind: 'managed' } : { kind: 'path', path: '/home/ben/app' } });
  });

  it('keeps a Session running on the shared computer when its transcript links disagree', async () => {
    const { move, started } = await world({ conflictingTranscriptLinks: true, fromGraces: true });
    const result = await move('machine-own-second');
    expect.soft(result, JSON.stringify(result)).toMatchObject({
      ok: false, errorCode: 'linked_session_reconciliation_required', effectAttempted: false,
      details: { reason: 'identity_conflict' },
    });
    expect(presentWorkspaceSyncFailure(result, undefined, 'Generic fallback')).toMatchObject({
      message: t('session.agentContinuation.handedOver.unavailableSource'),
    });
    expect(steps).toEqual([]);
    expect(started).toHaveLength(0);
  });

  it('finishes publishing the destination after Home accepted the move and the App lost its response', async () => {
    const { move, started, readPublishedMetadata } = await world({ alreadyPlaced: true, withoutFolder: true });
    const result = await move();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
    expect(steps).toEqual(['question', 'sign']);
    expect(started).toHaveLength(0);
    expect(await readPublishedMetadata()).toMatchObject({ ok: true, ownerMetadata: { workspace: { machineId: BENS } } });
  });

  it('includes the source’s last answer in the recap cutoff when it answers during Stop', async () => {
    const { move, started } = await world({ answerDuringStop: true, withoutFolder: true });
    expect(await move()).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
    expect(started.map(start => start.atSeq)).toEqual([2]);
  });

  it('uses the App’s sign-in to move Ada’s Session from Grace’s computer to Ben’s', async () => {
    const { move, started, signInRequests } = await world({ fromGraces: true, withoutFolder: true });
    expect(await move()).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
    expect(steps).toContain('stop-grace');
    expect(signInRequests).toEqual([{ machineId: BENS, fromApp: true }]);
    expect(started[0]?.birth.sessionId).toBe(SESSION);
    expect(started[0]?.birth.credentials?.token === createOtherComputerSignInTokenForTests('ada', BENS)).toBe(true);
  });

  it('starts on the other computer with the same environment whether the Session named it or received it from its Crew', async () => {
    const readMovedEnvironment = async (presetSource: 'named' | 'crew') => {
      const { started, move } = await world({ presetSource });
      const result = await move();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
      const profile = started[0]?.box.startValues?.launchProfile;
      return profile && 'extraEnvironmentVariables' in profile ? profile.extraEnvironmentVariables : undefined;
    };

    const named = await readMovedEnvironment('named');
    expect(named).toEqual([{ name: 'BUILD_CHANNEL', value: 'preview' }]);
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    storage.setState(originalState, true);
    expect(await readMovedEnvironment('crew')).toEqual(named);
  });

  it('and keeps running where it is when the folder is missing there', async () => {
    const { move } = await world({ folderThere: false });
    expect(await move()).toMatchObject({ ok: false, errorCode: 'invalid_directory' });
    expect(steps).toEqual(['folder']);
  });

  it('explains why a plain Session on an encrypted Account cannot move to a friend’s computer', async () => {
    const { move } = await world({ sessionMode: 'plain', withoutFolder: true, guestCanOnlyUse: true });
    const result = await move();
    expect(result).toMatchObject({ ok: false, errorCode: 'account_encryption_mode_mismatch' });
    expect(steps).toEqual(['question']);
  });

  it.each([true, false])('never sends the Agent\u2019s own conversation of a plain Session to a Restricted computer (restricted: %s)', async restricted => {
    const { move } = await world({ sessionMode: 'plain', withoutFolder: true, restricted });
    await move();
    expect(steps.includes('native')).toBe(!restricted);
  });

  it('moves a plain Session between the Account’s own computers when the Account is encrypted', async () => {
    const { move } = await world({ sessionMode: 'plain', withoutFolder: true });
    expect(await move('machine-own-second')).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
    expect(steps).toEqual(['native']);
  });

  it('reports the launch refusal from the receiving computer', async () => {
    const launchError = { kind: 'launch_error', code: 'agent_cli_not_found', message: 'The Agent is unavailable on the destination computer.' } as const;
    const launchRefusal = { type: 'error', code: 'spawn_failed', retryable: false, launchError } as const;
    const { executor, context } = await world({ launchRefusal });
    const result = await executeSessionHandoffAction({
      sessionId: SESSION, targetMachineId: BENS, targetPath: '/home/ben/app', context,
      execute: async (...args) => {
        const action = await executor.execute(...args);
        expect(action).toMatchObject({ ok: false, details: launchRefusal });
        return action;
      },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'spawn_failed', error: launchError.message,
      failureCause: { phase: 'session.launch', errorCode: launchError.code } });
    expect(presentWorkspaceSyncFailure(result)?.technicalDetails).toContainEqual(
      expect.objectContaining({ key: 'causeCode', value: launchError.code }),
    );
  });

  it("and keeps running where it is, with the Home's own reason, when the Home does not show it", async () => {
    const { move } = await world({ readRefused: true });
    expect(await move()).toMatchObject({ ok: false, errorCode: 'forbidden' });
    expect(steps).toEqual([]);
  });

  it('and keeps running where it is when the person cancels the question', async () => {
    const { move } = await world({ cancels: true });
    expect(await move()).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(steps).toEqual(['folder', 'question']);
  });

  describe('or is copied where it runs, on that computer', () => {
    const say = () => storage.getState().applyMessages(SESSION, [
      { id: 'said-1', localId: null, seq: 1, createdAt: 1, role: 'user', content: { type: 'text', text: 'Write the notes' }, isSidechain: false },
      { id: 'said-2', localId: null, seq: 2, createdAt: 2, role: 'agent', content: [{ type: 'text', text: 'Done.', uuid: 'said-2', parentUUID: null }], isSidechain: false },
      { id: 'said-3', localId: null, seq: 3, createdAt: 3, role: 'user', content: { type: 'text', text: 'Now shorter' }, isSidechain: false },
    ]);

    it('as a new Session with its own id and key that goes on from the messages before the chosen one, and in no other way', async () => {
      const home = { onBens: true, readRefused: false };
      const { fork, started, dataKey, openOwnerMetadata } = await world(home);
      say();
      const result = await fork({ type: 'seq', upToSeqInclusive: 3 });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true } });
      // The first Session is not stopped, and the start names no Session that would leave its place.
      expect(steps.filter(step => step !== 'question')).toEqual(['folder', 'sign', 'start']);
      const [{ birth, box }] = started as [NonNullable<typeof started[number]>];
      expect(result).toMatchObject({ result: { childSessionId: birth.sessionId } });
      expect(birth.sessionId).not.toBe(SESSION);
      expect(decodeBase64(birth.sessionDataKey)).not.toEqual(dataKey);
      expect(box.startValues?.recap).toMatchObject({ copies: { sessionId: SESSION, upToSeqInclusive: 2, sessionKeyDigest: digestScopedSessionKey(SESSION, dataKey) } });
      // Where it comes from and the message they edit are for the person's own devices alone.
      expect(openOwnerMetadata(birth.ownerMetadata)).toMatchObject({ ok: true, ownerMetadata: { history: { forkV1: { parentSessionId: SESSION, parentCutoffSeqInclusive: 2, strategy: 'replay', requestId: 'fork-1' },
        forkInitialPromptV1: { text: 'Now shorter' } } } });
      expect(JSON.stringify(box.startValues)).not.toContain('Now shorter');

      // Copying the Agent\u2019s own conversation, an unknown message, and going on from messages while that is switched off start nothing.
      steps.length = 0;
      expect(await fork({ type: 'latest' }, 'native')).toMatchObject({ ok: false, error: 'Requested fork strategy is not supported' });
      expect(await fork({ type: 'seq', upToSeqInclusive: 99 })).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      // Nor does a Session the Home does not show; the person reads the Home's own reason.
      home.readRefused = true;
      expect(await fork({ type: 'latest' })).toMatchObject({ ok: false, errorCode: 'forbidden' });
      home.readRefused = false;
      storage.getState().applySettingsLocal({ sessionReplayEnabled: false });
      expect(await fork({ type: 'latest' })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
      expect(steps).toEqual([]);
    });
  });
});
