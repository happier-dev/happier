import { readStoredMachineRegistration, resolveMachineRegistrationPath, resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { connectUiActionClient } from '@happier-tests/ui-action-client';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import type { Settings } from '../../../../apps/cli/src/persistence';
import { fetchAccountSealEncryptionCurrentness } from '../../../../apps/cli/src/api/client/accountEncryptionCurrentness';
import { openResourceDataKeyEnvelope, requireOwnAccountSelfBirthRoot } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { ApiClient } from '../../../../apps/cli/src/api/api';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { buildMachineRegistrationProof } from '../../../../apps/cli/src/daemon/identity/proof';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import {
  createMachineScopedSocketCollector,
  type SocketCollector,
} from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import {
  buildMachineInstallationProof,
  createMachineInstallationIdentityFixture,
  type MachineInstallationIdentityFixture,
  fetchMachineIdentity,
  registerMachineIdentity,
  replaceMachineManually,
  undoMachineReplacement,
} from '../../src/testkit/machineIdentity';

const run = createRunDirs({ runLabel: 'core' });
const contentKeyspaceA = computeContentPublicKeyFingerprint(new Uint8Array([1, 2, 3, 4]));
const contentKeyspaceB = computeContentPublicKeyFingerprint(new Uint8Array([4, 3, 2, 1]));

async function connectMachineSocket(params: Readonly<{
  baseUrl: string;
  token: string;
  machineId: string;
  installation: MachineInstallationIdentityFixture;
}>): Promise<SocketCollector> {
  const { installation } = params;
  const socket = createMachineScopedSocketCollector(params.baseUrl, params.token, params.machineId, {
    ownership: {
      installationId: installation.installationId,
      installationPublicKey: installation.ed25519PublicKeyBase64,
      installationProof: buildMachineInstallationProof({
        installationId: installation.installationId,
        machineId: params.machineId,
        privateKeyBase64: installation.privateKeyBase64,
        accountId: readAccountIdFromToken(params.token),
      }),
    },
  });
  try {
    socket.connect();
    await waitFor(() => socket.isConnected(), {
      timeoutMs: 20_000,
      context: `machine ${params.machineId} socket connected for manual replacement`,
    });
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function expectReplacementState(params: Readonly<{
  baseUrl: string;
  token: string;
  oldMachineId: string;
  replacementMachineId: string;
  source: 'automatic' | 'manual';
}>): Promise<void> {
  const oldMachine = await fetchMachineIdentity({
    baseUrl: params.baseUrl,
    token: params.token,
    machineId: params.oldMachineId,
  });
  expect(oldMachine.replacedByMachineId).toBe(params.replacementMachineId);
  expect(oldMachine.replacementSource).toBe(params.source);
  expect(typeof oldMachine.replacedAt).toBe('number');
  expect(oldMachine.active).toBe(false);
}

describe('core e2e: machine installation identity replacement', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  // The composed fixture control uses lifecycle-owned phase budgets; this
  // journey likewise includes enrollment, daemon restart and an Agent turn.
  it('JOURNEYS-A.J7 retains a Session through restart and regains Machine control after re-pairing', async () => {
    const testDir = run.testDir('machine-replacement-retained-session-control');
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
    let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
    try {
      const directoryVerification = bindExternalActionExecutionAuthorizationVerifyHttpPathV1('daemon.filesystem.listDirectory');
      const sendRoute = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${SESSION_MESSAGE_SEND_ACTION_ID_V1}`;
      const verificationGate = Promise.withResolvers<void>();
      let holdDirectoryVerification = false;
      let directoryVerificationReached = false;
      fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres',
        advertiseRequestObservationEndpoint: true,
        captureResponseBody: request => request.method === 'POST' && request.path === sendRoute,
        async beforeForwardResponse(request) {
          if (!holdDirectoryVerification || request.method !== 'POST' || request.path !== directoryVerification) return;
          directoryVerificationReached = true;
          await verificationGate.promise;
        },
        serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl } });
      const account = await fixture.createAccount('rotation-owner');
      // Keep the actual Action client alive across registration, rather than
      // constructing an executor with the recovered identity afterwards.
      ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: account.uiCredentials });
      await waitFor(() => ui!.isAccountReady(), { timeoutMs: 60_000, context: 'rotation Account ready' });
      const directory = join(testDir, account.name);
      const invocationId = randomUUID();
      const vendor = await createIsolatedFakeClaudeControlShim({ testDir: directory, invocationId,
        captureEnvironmentKeys: [], logFullStdin: true });
      const enrolled = await fixture.enrollDaemon(account, { preserveRuntimeOnRestart: true, env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
      const { homeDir, workspaceDir } = enrolled;
      await writeFile(join(workspaceDir, 'rotation-sentinel.txt'), 'retained Session control');
      const session = await fixture.assertKnownGoodSessionControl(account, enrolled);
      const assertSessionControl = async (machineId: string, phase: string) => {
        const control = await ui!.executeConfirmed('daemon.filesystem.listDirectory', { rootPath: workspaceDir, path: '.' }, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui!.serverId,
          externalActionTarget: { kind: 'machine', machineId },
        });
        expect(control, `${phase}: ${JSON.stringify(control)}`).toMatchObject({ ok: true, result: { success: true,
          entries: expect.arrayContaining([expect.objectContaining({ name: 'rotation-sentinel.txt' })]) } });
        const message = `Machine rotation journey ${phase} ${invocationId}`;
        const sent = await account.executeAsPerson('session.message.send', { sessionId: session.sessionId, message });
        expect(sent, `${phase}: ${JSON.stringify(sent)}`).toMatchObject({ ok: true });
        expect(await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(message), { invocationId })).toContain(message);
      };
      // Inspect the real registration's recipient envelope, rather than a key
      // supplied by this fixture. Account material opens it but must not be it.
      const readPublishedKey = async (id: string) => {
        const response = await fetchJson<{ machine: unknown }>(`${fixture!.server.baseUrl}/v1/machines/${id}`, {
          headers: { Authorization: `Bearer ${account.auth.token}` },
        });
        expect(response.status).toBe(200);
        const row = MachinePublishedRowV1Schema.parse(response.data.machine);
        expect(row.storageMode).toBe('e2ee');
        expect(typeof row.dataEncryptionKey).toBe('string');
        const key = await openResourceDataKeyEnvelope({
          credentials: account.credentials,
          dataEncryptionKey: row.dataEncryptionKey!,
          purpose: 'machine',
        });
        if (!key) throw new Error('Published Machine envelope could not be opened');
        expect(Buffer.from(key).equals(account.auth.accountMachineKey)).toBe(false);
        expect(Buffer.from(key).equals(account.auth.accountSigningSeed)).toBe(false);
        return { key, envelope: row.dataEncryptionKey };
      };
      const firstKey = await readPublishedKey(enrolled.target.machineId);
      await assertSessionControl(enrolled.target.machineId, 'before rotation');
      const waitingMessage = `Send during a graceful restart ${invocationId}`;
      const readTarget = { baseUrl: fixture.server.baseUrl, token: account.auth.token, sessionId: session.sessionId };
      await account.withPersonActionClient(async (_execute, compose) => {
        holdDirectoryVerification = true;
        const held = ui!.executeConfirmed('daemon.filesystem.listDirectory', { rootPath: workspaceDir, path: '.' }, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui!.serverId,
          externalActionTarget: { kind: 'machine', machineId: enrolled.target.machineId },
        }).catch((error: unknown) => ({ error }));
        try {
          await waitFor(() => directoryVerificationReached, {
            timeoutMs: 20_000, context: 'the old daemon is already serving the directory Action',
          });
          const observeSend = async () => {
            const sends = () => fixture!.requestProxy!.entries().filter(request => request.method === 'POST' && request.path === sendRoute);
            const before = sends().length;
            const sent = await compose(session.sessionId, waitingMessage);
            const relayed = sends().slice(before).map(request => JSON.parse(request.responseBody?.text ?? 'null'));
            return { sent, relayed, pending: await listPendingQueueV2(readTarget) };
          };
          let observation: Awaited<ReturnType<typeof observeSend>> | undefined;
          await enrolled.restart('graceful', async () => {
            try {
              observation = await observeSend();
            } finally {
              verificationGate.resolve();
            }
          });
          expect(observation).toMatchObject({
            sent: { type: 'success' },
            relayed: [expect.objectContaining({
              error: 'invalid_request', code: 'target_unavailable',
              diagnostic: expect.objectContaining({ reason: 'machine_offline' }),
            })],
            pending: { status: 200, data: { pending: [expect.objectContaining({ status: 'queued' })] } },
          });
        } finally {
          verificationGate.resolve();
          await held;
        }
      });
      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(waitingMessage), { invocationId });
      await waitFor(async () => {
        const [current, queue] = await Promise.all([
          fetchSessionV2(readTarget.baseUrl, readTarget.token, readTarget.sessionId),
          listPendingQueueV2(readTarget),
        ]);
        return current.latestTurnStatus === 'completed' && queue.status === 200 && queue.data.pending?.length === 0;
      }, { timeoutMs: 60_000, context: 'the queued Send is accepted and its Agent turn completes' });
      const deliveries = (await readFakeClaudeLogEvents(vendor.logPath)).filter(event => event.type === 'sdk_stdin' && JSON.stringify(event).includes(waitingMessage));
      expect(deliveries).toHaveLength(1);
      const restarted = await readPublishedKey(enrolled.target.machineId);
      expect(restarted.envelope === firstKey.envelope && Buffer.from(restarted.key).equals(firstKey.key)).toBe(true);
      await assertSessionControl(enrolled.target.machineId, 'after same-identity restart');
      // Leave no incumbent before exercising revoked-identity startup recovery.
      await enrolled.daemon.stop();
      const paired = { serverId: enrolled.cliServerId, machineId: enrolled.target.machineId };
      const revoked = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/machines/${paired.machineId}/revoke`, {
        method: 'POST', headers: { Authorization: `Bearer ${account.auth.token}` },
      });
      expect(revoked.status).toBe(200);
      const pairedHome = await enrollProjectDaemonHome({
        homeDir, testDir: join(directory, 'repair-sign-in'), serverUrl: fixture.actionServerApiUrl,
        serverId: fixture.serverId, sourceOptions: fixture.sourceOptions, account,
      });
      expect(pairedHome.machineId).not.toBe(paired.machineId);
      const replacementKey = await readPublishedKey(pairedHome.machineId);
      expect(Buffer.from(replacementKey.key).equals(firstKey.key)).toBe(false);
      const repaired = await fixture.enrollDaemon(account, { workspaceDir, pairedHome,
        env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
      await ui.close();
      ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: account.uiCredentials });
      const control = await ui.executeConfirmed('daemon.filesystem.listDirectory', { rootPath: workspaceDir, path: '.' }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui.serverId,
        externalActionTarget: { kind: 'machine', machineId: repaired.target.machineId },
      });
      if (!control.ok) {
        throw new Error(`Re-paired Machine control refused (${control.errorCode})`);
      }
      expect(control.result).toMatchObject({ success: true,
        entries: expect.arrayContaining([expect.objectContaining({ name: 'rotation-sentinel.txt' })]) });
      const resumed = await account.executeAsPerson('session.open', { sessionId: session.sessionId, intent: 'resume' });
      expect(resumed).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      const replacementSession = await fixture.assertKnownGoodSessionControl(account, repaired);
      expect(replacementSession.sessionId).not.toBe(session.sessionId);
    } finally {
      try { await ui?.close(); } finally {
        try { await fixture?.stop(); } finally { await postgres.stop(); }
      }
    }
  });

  it('JOURNEYS-A.J8 recovers a committed registration after its acknowledgement is lost on daemon restart', async () => {
    const testDir = run.testDir('machine-registration-lost-ack');
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
    let dropNextRegistration = false;
    let committedRegistrationLost = false;
    let retryCommitted = false;
    try {
      fixture = await startTeamSetupFFixture({
        testDir, dbProvider: 'postgres', advertiseRequestObservationEndpoint: true,
        serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_HOME_IROH_MODE: 'disabled' },
        beforeForwardResponse(request) {
          if (request.method !== 'POST' || request.path !== '/v1/machines' || request.statusCode !== 200) return;
          if (dropNextRegistration) {
            dropNextRegistration = false;
            committedRegistrationLost = true;
            fixture!.requestProxy!.dropConnections();
          } else if (committedRegistrationLost) {
            retryCommitted = true;
          }
        },
      });
      const account = await fixture.createAccount('registration-owner');
      const enrolled = await fixture.enrollDaemon(account);
      const { machineId } = enrolled.target;
      const readEnvelope = async () => {
        const response = await fetchJson<{ machine: unknown }>(`${fixture!.server.baseUrl}/v1/machines/${machineId}`, {
          headers: { Authorization: `Bearer ${account.auth.token}` },
        });
        expect(response.status).toBe(200);
        return MachinePublishedRowV1Schema.parse(response.data.machine).dataEncryptionKey;
      };
      const publishedEnvelope = await readEnvelope();
      expect(typeof publishedEnvelope).toBe('string');
      await writeFile(join(enrolled.workspaceDir, 'registration-sentinel.txt'), 'published key retained');
      dropNextRegistration = true;
      await enrolled.restart();
      expect(committedRegistrationLost).toBe(true);
      expect(retryCommitted).toBe(true);
      expect(await readEnvelope() === publishedEnvelope).toBe(true);
      const input = { rootPath: enrolled.workspaceDir, path: '.' };
      const externalActionTarget = { kind: 'machine' as const, machineId };
      const cli = await account.actionsFromEnrolledCli(enrolled);
      const cliResult = await cli.execute('daemon.filesystem.listDirectory', input, { externalActionTarget });
      const uiResult = await account.executeAsPerson('daemon.filesystem.listDirectory', input, { externalActionTarget });
      for (const result of [cliResult, uiResult]) {
        expect(result).toMatchObject({ ok: true, result: { success: true,
          entries: expect.arrayContaining([expect.objectContaining({ name: 'registration-sentinel.txt' })]) } });
      }
    } finally {
      try { await fixture?.stop(); } finally { await postgres.stop(); }
    }
  });

  it('JOURNEYS-A.J8 accepts the registration winner at sign-in and replaces its unconfirmed key before serving control', async () => {
    const testDir = run.testDir('machine-registration-winning-key');
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
    let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
    let publishCompetingRegistration: ((token: string) => Promise<void>) | undefined;
    let verifyProposedKey: ((envelope: string) => Promise<void>) | undefined;
    let winningEnvelope: string | null | undefined;
    let competingProposalObserved = false;
    try {
      fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres', advertiseRequestObservationEndpoint: true,
        serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_HOME_IROH_MODE: 'disabled' },
        captureRequestBody: request => request.method === 'POST' && request.path === '/v1/machines',
        async beforeHttpRequest(request) {
          if (request.method !== 'POST' || request.path !== '/v1/machines' || !publishCompetingRegistration) return;
          const publish = publishCompetingRegistration;
          publishCompetingRegistration = undefined;
          const auth = request.headers.authorization;
          if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) throw new Error('Registration omitted its Terminal SignIn');
          await publish(auth.slice(7));
        },
        async beforeForwardResponse(request) {
          if (request.method === 'POST' && request.path === '/v1/machines' && winningEnvelope !== undefined
            && !competingProposalObserved) {
            expect(request.statusCode).toBe(200);
            if (!request.body?.complete) throw new Error('Actual daemon registration body was not captured');
            const proposal: unknown = JSON.parse(request.body.text);
            if (!proposal || typeof proposal !== 'object' || !('dataEncryptionKey' in proposal)) {
              throw new Error('Actual daemon registration omitted its proposed Machine envelope');
            }
            if (typeof proposal.dataEncryptionKey !== 'string' || !verifyProposedKey) {
              throw new Error('Actual daemon registration did not supply a verifiable recipient envelope');
            }
            await verifyProposedKey(proposal.dataEncryptionKey);
            competingProposalObserved = true;
          }
        },
      });
      const account = await fixture.createAccount('registration-owner');
      const homeDir = join(testDir, account.name, 'home');
      verifyProposedKey = async envelope => {
        if (typeof winningEnvelope !== 'string') throw new Error('Competing registrar omitted its envelope');
        const open = (dataEncryptionKey: string) => openResourceDataKeyEnvelope({ credentials: account.credentials, dataEncryptionKey, purpose: 'machine' });
        const [proposed, published] = await Promise.all([open(envelope), open(winningEnvelope)]);
        if (!proposed || !published || Buffer.from(proposed).equals(published)) {
          throw new Error('The competing registration must publish a distinct usable Machine key');
        }
      };
      // Hold the real first CLI registration at HTTP ingress after its absent
      // read. Another registrar for the same installation then wins with a
      // different random key; neither registrar's crypto is mocked.
      publishCompetingRegistration = async token => {
        const settings = JSON.parse(await readFile(join(homeDir, 'settings.json'), 'utf8')) as Settings;
        if (!settings.activeServerId) throw new Error('First registrar did not persist its active Home');
        const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(join(homeDir, 'servers'), settings.activeServerId));
        const machineId = registration ? resolveRegisteredMachineId(registration, readAccountIdFromToken(account.auth.token)) : null;
        if (!machineId) throw new Error('First registrar did not persist its Machine identity');
        if (readAccountIdFromToken(token) !== readAccountIdFromToken(account.credentials.token)) {
          throw new Error('Registration SignIn did not belong to the test Account');
        }
        const credentials = { ...account.credentials, token };
        const currentness = await fetchAccountSealEncryptionCurrentness({ token, serverBaseUrl: fixture!.server.baseUrl });
        const { recipient } = await requireOwnAccountSelfBirthRoot({ credentials, currentness, homeId: fixture!.serverId });
        const identity = MachineInstallationIdentityV1Schema.parse(JSON.parse(
          await readFile(join(homeDir, 'installation-identity.json'), 'utf8')));
        const api = await ApiClient.create(credentials);
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(recipient.publicKey);
        await runWithServerHttpBaseUrl(fixture!.server.baseUrl, () => api.getOrCreateMachine({
          machineId,
          metadata: { host: 'registration-winner', platform: process.platform,
            happyCliVersion: 'composed-fixture', homeDir, happyHomeDir: homeDir },
          registrationIdentity: buildMachineRegistrationProof({ identity, machineId, row: null,
            token: credentials.token,
            contentPublicKeyFingerprint }),
        })).catch((error: unknown) => {
          const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
          throw new Error(`Competing registrar failed before forwarding the real registration (status ${status ?? 'unavailable'})`);
        });
        const published = await fetchJson<{ machine: unknown }>(`${fixture!.server.baseUrl}/v1/machines/${machineId}`, {
          headers: { Authorization: `Bearer ${account.auth.token}` },
        });
        expect(published.status).toBe(200);
        winningEnvelope = MachinePublishedRowV1Schema.parse(published.data.machine).dataEncryptionKey;
        expect(typeof winningEnvelope).toBe('string');
      };
      const pairedHome = await enrollProjectDaemonHome({
        homeDir,
        testDir: join(testDir, account.name),
        serverUrl: fixture.actionServerApiUrl,
        serverId: fixture.serverId,
        sourceOptions: fixture.sourceOptions,
        account,
      }).catch(error => {
        const failed = fixture!.requestProxy!.entries().find(request =>
          request.method === 'POST' && request.path === '/v1/machines' && request.statusCode === 502);
        if (!failed) throw error;
        const phase = failed.error?.match(/^Competing registrar failed before forwarding the real registration [(]status ([0-9]{3}|unavailable)[)]$/u)?.[0];
        throw new Error(phase ?? 'Registration fixture hook aborted before the competing proposal completed');
      });
      expect(competingProposalObserved).toBe(true);
      const readKey = async (dataEncryptionKey: string | null | undefined) => {
        if (typeof dataEncryptionKey !== 'string') throw new Error('Machine read omitted the Account envelope');
        const key = await openResourceDataKeyEnvelope({ credentials: account.credentials, dataEncryptionKey, purpose: 'machine' });
        if (!key) throw new Error('Machine read envelope could not be opened');
        return Buffer.from(key);
      };
      const winningKey = await readKey(winningEnvelope);
      const readEnvelope = async () => {
        const response = await fetchJson<{ machine: unknown }>(`${fixture!.server.baseUrl}/v1/machines/${pairedHome.machineId}`, {
          headers: { Authorization: `Bearer ${account.auth.token}` },
        });
        expect(response.status).toBe(200);
        return MachinePublishedRowV1Schema.parse(response.data.machine).dataEncryptionKey;
      };
      expect((await readKey(await readEnvelope())).equals(winningKey), 'Machine key after terminal login').toBe(true);
      const enrolled = await fixture.enrollDaemon(account, { pairedHome });
      expect((await readKey(await readEnvelope())).equals(winningKey), 'Unconfirmed Machine key after daemon start').toBe(false);
      ui = await connectUiActionClient({ serverUrl: fixture.actionServerApiUrl, addressAnchorUrl: fixture.server.baseUrl,
        credentials: account.uiCredentials });
      await waitFor(() => ui!.isAccountReady(), { timeoutMs: 60_000, context: 'registration Account ready' });
      await writeFile(join(enrolled.workspaceDir, 'registration-sentinel.txt'), 'published key retained');
      const assertMachineControl = async () => {
        const input = { rootPath: enrolled.workspaceDir, path: '.' };
        const externalActionTarget = { kind: 'machine' as const, machineId: enrolled.target.machineId };
        const cliResult = await account.execute('daemon.filesystem.listDirectory', input, { externalActionTarget });
        const uiResult = await ui!.executeConfirmed('daemon.filesystem.listDirectory', input, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui!.serverId, externalActionTarget,
        });
        for (const result of [cliResult, uiResult]) {
          expect(result).toMatchObject({ ok: true, result: { success: true,
            entries: expect.arrayContaining([expect.objectContaining({ name: 'registration-sentinel.txt' })]) } });
        }
      };
      await assertMachineControl();
    } finally {
      try { await ui?.close(); } finally {
        try { await fixture?.stop(); } finally { await postgres.stop(); }
      }
    }
  });

  it('records automatic replacement only when registration includes explicit replacement proof', async () => {
    server = await startServerLight({ testDir: run.testDir('machine-replacement-automatic') });
    const auth = await createTestAuth(server.baseUrl);
    const installation = createMachineInstallationIdentityFixture();
    const oldMachineId = randomUUID();
    const newMachineId = randomUUID();
    const keyspace = contentKeyspaceA;

    const oldRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: oldMachineId,
      installation,
      contentPublicKeyFingerprint: keyspace,
    });
    expect(oldRegistration.status).toBe(200);

    const replacementRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: newMachineId,
      installation,
      replacesMachineId: oldMachineId,
      replacementReason: 'reauth',
      contentPublicKeyFingerprint: keyspace,
    });
    expect(replacementRegistration.status).toBe(200);

    await expectReplacementState({
      baseUrl: server.baseUrl,
      token: auth.token,
      oldMachineId,
      replacementMachineId: newMachineId,
      source: 'automatic',
    });
    const newMachine = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: newMachineId });
    expect(newMachine.installationId).toBe(installation.installationId);
    expect(newMachine.contentPublicKeyFingerprint).toBe(keyspace);
  });

  it('does not replace machines from installation id alone', async () => {
    server = await startServerLight({ testDir: run.testDir('machine-replacement-no-implicit-installation') });
    const auth = await createTestAuth(server.baseUrl);
    const installation = createMachineInstallationIdentityFixture();
    const firstMachineId = randomUUID();
    const secondMachineId = randomUUID();

    const firstRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: firstMachineId,
      installation,
      contentPublicKeyFingerprint: contentKeyspaceA,
    });
    expect(firstRegistration.status).toBe(200);
    const secondSignIn = await createTestTerminalAuth(server.baseUrl, auth);
    const secondRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: secondSignIn.token,
      machineId: secondMachineId,
      installation,
      contentPublicKeyFingerprint: contentKeyspaceA,
    });
    expect(secondRegistration.status).toBe(200);

    const firstMachine = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: firstMachineId });
    const secondMachine = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: secondMachineId });
    expect(firstMachine.installationId).toBe(installation.installationId);
    expect(secondMachine.installationId).toBe(installation.installationId);
    expect(firstMachine.replacedByMachineId ?? null).toBeNull();
    expect(secondMachine.replacedByMachineId ?? null).toBeNull();
  });

  it('blocks automatic replacement when the content keyspace does not match', async () => {
    server = await startServerLight({ testDir: run.testDir('machine-replacement-keyspace-mismatch') });
    const auth = await createTestAuth(server.baseUrl);
    const installation = createMachineInstallationIdentityFixture();
    const oldMachineId = randomUUID();
    const newMachineId = randomUUID();

    const oldRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: oldMachineId,
      installation,
      contentPublicKeyFingerprint: contentKeyspaceA,
    });
    expect(oldRegistration.status).toBe(200);
    const replacementRegistration = await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: newMachineId,
      installation,
      replacesMachineId: oldMachineId,
      replacementReason: 'reauth',
      contentPublicKeyFingerprint: contentKeyspaceB,
    });

    expect([200, 400, 409, 422]).toContain(replacementRegistration.status);
    const oldMachine = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: oldMachineId });
    expect(oldMachine.replacedByMachineId ?? null).toBeNull();
  });

  it('allows audited manual replacement and undo for legacy machines', async () => {
    server = await startServerLight({ testDir: run.testDir('machine-replacement-manual-undo') });
    const auth = await createTestAuth(server.baseUrl);
    const legacyMachineId = randomUUID();
    const currentMachineId = randomUUID();
    const installation = createMachineInstallationIdentityFixture();
    let currentMachineSocket: SocketCollector | null = null;

    try {
      const legacyRegistration = await registerMachineIdentity({
        baseUrl: server.baseUrl,
        token: auth.token,
        machineId: legacyMachineId,
      });
      expect(legacyRegistration.status).toBe(200);
      const currentSignIn = await createTestTerminalAuth(server.baseUrl, auth);
      const currentRegistration = await registerMachineIdentity({
        baseUrl: server.baseUrl,
        token: currentSignIn.token,
        machineId: currentMachineId,
        installation,
        contentPublicKeyFingerprint: contentKeyspaceA,
      });
      expect(currentRegistration.status).toBe(200);
      currentMachineSocket = await connectMachineSocket({
        baseUrl: server.baseUrl,
        token: currentSignIn.token,
        machineId: currentMachineId,
        installation,
      });

      const person = await createTestAccountRecoveryAuth(server.baseUrl, auth);
      const replacement = await replaceMachineManually({
        baseUrl: server.baseUrl,
        token: person.token,
        oldMachineId: legacyMachineId,
        replacementMachineId: currentMachineId,
        reason: 'user-confirmed-same-installation',
      });
      expect(replacement.status).toBe(200);
      await expectReplacementState({
        baseUrl: server.baseUrl,
        token: auth.token,
        oldMachineId: legacyMachineId,
        replacementMachineId: currentMachineId,
        source: 'manual',
      });
      const replaced = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: legacyMachineId });
      expect(typeof replaced.replacementActorUserId).toBe('string');

      const undo = await undoMachineReplacement({
        baseUrl: server.baseUrl,
        token: person.token,
        oldMachineId: legacyMachineId,
      });
      expect(undo.status).toBe(200);
      const restored = await fetchMachineIdentity({ baseUrl: server.baseUrl, token: auth.token, machineId: legacyMachineId });
      expect(restored.replacedByMachineId ?? null).toBeNull();
      expect(restored.replacementSource ?? null).toBeNull();
    } finally {
      currentMachineSocket?.close();
    }
  });
});
