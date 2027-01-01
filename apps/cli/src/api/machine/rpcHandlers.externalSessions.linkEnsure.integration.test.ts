import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import nacl from 'tweetnacl';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  computeAccountEncryptionMigrateKeyFingerprintV1,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
} from '@happier-dev/protocol';
import {
  bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { V2SessionListResponseSchema, V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { ExternalSessionLinkEnsureResponseSchema, ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { z } from 'zod/mini';

import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { installOhMyPiNativeImportFixture } from '@/testkit/backends/ohMyPiNativeImportFixture';
import { createCompactSessionListRowFixture, type SessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { encodeRequesterCredentials, type Credentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { logger } from '@/ui/logger';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const { mockIo, readCredentialsMock } = vi.hoisted(() => ({
  mockIo: vi.fn(),
  readCredentialsMock: vi.fn<() => Promise<Credentials | null>>(async () => null),
}));

vi.mock('socket.io-client', () => ({
  io: mockIo,
}));

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: readCredentialsMock,
    readStoredCredentials: readCredentialsMock,
  };
});

describe('daemon.externalSessions.link.ensure (integration)', () => {
  const envKeys = [
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_DIR',
    'HAPPIER_CLAUDE_CONFIG_DIR',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let claudeConfigDir = '';
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
  let loseCreationReceipt = false;
  let refuseCreation = false;
  let refusedCreations = 0;
  let protectedSessionOwnerToken: string | null = null;
  let vendorDirectory = '';
  let restoreVendorEnvironment: (() => void) | undefined;

  const sessionsByTag = new Map<string, SessionRecordFixture>();
  const sessionsById = new Map<string, SessionRecordFixture>();
  const requireSession = (id: string) => {
    const session = sessionsById.get(id);
    if (!session) throw new Error('Expected the linked Session record');
    return session;
  };

  beforeAll(async () => {
    vendorDirectory = await realpath(await createTempDir('happier-native-import-vendor-'));
    restoreVendorEnvironment = (await installOhMyPiNativeImportFixture(vendorDirectory)).restore;
    runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: {
          contributes: getResolvedContributionRegistry(),
          pluginIds: [
            'happier.agent.claude',
            'happier.agent.codex',
            'happier.agent.ohmypi',
          ],
      },
    });
  });

  afterAll(async () => {
    await runtime?.dispose();
    runtime = null;
    await pluginReloadController.shutdown({ timeoutMs: 5_000 });
    restoreVendorEnvironment?.();
    if (vendorDirectory) await removeTempDir(vendorDirectory);
  });

  beforeEach(async () => {
    sessionsByTag.clear();
    sessionsById.clear();
    loseCreationReceipt = false;
    refuseCreation = false;
    refusedCreations = 0;
    protectedSessionOwnerToken = null;
    envScope = createEnvKeyScope(envKeys);
    happyHomeDir = await createTempDir('happier-externalSessions-linkEnsure-');
    claudeConfigDir = join(happyHomeDir, 'claude');
    for (const [projectId, remoteSessionId] of [
      ['proj-a', 'remote_123'],
      ['proj-b', 'remote_456'],
      ['proj-c', 'remote_789'],
    ] as const) {
      const projectDir = join(claudeConfigDir, 'projects', projectId);
      await mkdir(projectDir, { recursive: true });
      await writeFile(
        join(projectDir, `${remoteSessionId}.jsonl`),
        `${JSON.stringify({
          type: 'user',
          uuid: `${projectId}-user`,
          timestamp: '2026-08-03T00:00:00.000Z',
          cwd: `/tmp/${projectId}`,
          message: { content: `Fixture for ${remoteSessionId}` },
        })}\n`,
        'utf8',
      );
    }

    const machineKeySeed = new Uint8Array(32).fill(7);
    const dataKeyPublicKey = nacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey;
    readCredentialsMock.mockResolvedValue({
      token: 'token_test',
      encryption: {
        type: 'dataKey',
        publicKey: dataKeyPublicKey,
        machineKey: machineKeySeed,
      },
    });

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && (url.pathname === '/v1/account/profile' || url.pathname === '/v2/account/settings')) {
        const isRequester = protectedSessionOwnerToken !== null
          && req.headers.authorization === `Bearer ${protectedSessionOwnerToken}`;
        res.setHeader('content-type', 'application/json');
        if (!isRequester) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'not_found' }));
          return;
        }
        if (url.pathname === '/v1/account/profile') {
          res.end(JSON.stringify({ id: 'account-1' }));
          return;
        }
        res.end(JSON.stringify({
          content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings', material: { type: 'dataKey', machineKey: machineKeySeed },
            payload: { experiments: true }, randomBytes,
          }) },
          version: 1,
        }));
        return;
      }

      if (req.method === 'POST' && url.pathname === bindExternalActionExecutionAuthorizationVerifyHttpPathV1(EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID)) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v1/account/plugin-settings/')) {
        if (protectedSessionOwnerToken && req.headers.authorization !== `Bearer ${protectedSessionOwnerToken}`) {
          res.statusCode = 403;
          res.end();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ status: 'absent' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/encryption') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ mode: 'e2ee', updatedAt: 1 }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/features`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          features: {},
          capabilities: {
            accountStoredContentCompatibility: {
              v: 1,
              minimumProtocolVersion: 2,
              currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
              declarationTransport: 'http-header-and-socket-auth-v1',
            },
            encryption: {
              storagePolicy: 'required_e2ee',
              allowAccountOptOut: false,
              defaultAccountMode: 'e2ee',
            },
          },
        }));
        return;
      }

      if (
        req.method === 'GET'
        && url.pathname === '/v1/account/encryption/currentness'
      ) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          mode: 'e2ee',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint:
            computeAccountEncryptionMigrateKeyFingerprintV1(dataKeyPublicKey),
          updatedAt: 1,
        }));
        return;
      }

      if (req.method === 'GET' && (url.pathname === `/v2/sessions` || url.pathname === `/v2/sessions/archived`)) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        const sessions = url.pathname === '/v2/sessions'
          && (!protectedSessionOwnerToken || req.headers.authorization === `Bearer ${protectedSessionOwnerToken}`)
          ? Array.from(sessionsByTag.values(), createCompactSessionListRowFixture)
          : [];
        res.end(JSON.stringify(V2SessionListResponseSchema.parse({ sessions, nextCursor: null, hasNext: false })));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v2/sessions/read-batch') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const { sessionIds } = SessionReadBatchRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        const canRead = !protectedSessionOwnerToken || req.headers.authorization === `Bearer ${protectedSessionOwnerToken}`;
        const results = sessionIds.map((sessionId) => {
          const session = canRead && sessionsById.get(sessionId);
          return { sessionId, detail: session
            ? { status: 200, body: { session } }
            : { status: 404, body: { error: 'Session not found' } } };
        });
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(SessionReadBatchResponseV1Schema.parse({ results })));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v2/sessions/lookup-by-tags') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          tags?: unknown;
        };
        const tags = Array.isArray(body.tags)
          ? body.tags.filter((tag): tag is string => typeof tag === 'string')
          : [];
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          sessions: tags.flatMap((tag) => {
            const session = sessionsByTag.get(tag);
            return session ? [session] : [];
          }),
        }));
        return;
      }

      if (req.method === 'PATCH' && url.pathname.startsWith('/v2/sessions/')) {
        const sessionId = decodeURIComponent(url.pathname.slice('/v2/sessions/'.length));
        const session = sessionsById.get(sessionId);
        if (!session) {
          res.statusCode = 404;
          res.end();
          return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          sharedMetadata?: { ciphertext?: unknown; expectedVersion?: unknown };
          ownerMetadata?: unknown;
          agentState?: { ciphertext?: unknown; expectedVersion?: unknown };
        };
        const expectedMetadataVersion = Number(body.sharedMetadata?.expectedVersion);
        const expectedAgentStateVersion = Number(body.agentState?.expectedVersion);
        if (
          typeof body.sharedMetadata?.ciphertext !== 'string'
          || !Number.isSafeInteger(expectedMetadataVersion)
          || expectedMetadataVersion !== session.metadataVersion
          || !Number.isSafeInteger(expectedAgentStateVersion)
          || expectedAgentStateVersion !== session.agentStateVersion
        ) {
          res.statusCode = 409;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({
            code: 'session_metadata_version_conflict',
            metadataLayoutVersion: 1,
            sharedMetadata: { version: session.metadataVersion },
            agentState: { version: session.agentStateVersion },
          }));
          return;
        }

        session.metadata = body.sharedMetadata.ciphertext;
        session.metadataVersion += 1;
        session.ownerMetadata = V2SessionRecordSchema.shape.ownerMetadata.parse(body.ownerMetadata);
        session.agentState = V2SessionRecordSchema.shape.agentState.parse(body.agentState?.ciphertext ?? null);
        session.agentStateVersion += 1;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          success: true,
          metadataLayoutVersion: 1,
          sharedMetadata: { version: session.metadataVersion },
          agentState: { version: session.agentStateVersion },
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v2/sessions/')) {
        if (protectedSessionOwnerToken && req.headers.authorization !== `Bearer ${protectedSessionOwnerToken}`) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const sessionId = decodeURIComponent(url.pathname.slice('/v2/sessions/'.length));
        const session = sessionsById.get(sessionId);
        if (!session) {
          res.statusCode = 404;
          res.end();
          return;
        }

        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session }));
        return;
      }

      if (req.method === 'POST' && url.pathname === `/v1/sessions`) {
        if (protectedSessionOwnerToken && req.headers.authorization !== `Bearer ${protectedSessionOwnerToken}`) {
          res.statusCode = 403;
          res.end();
          return;
        }
        if (refuseCreation) {
          refusedCreations += 1;
          res.statusCode = 503;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'database_transaction_conflict_exhausted', statusCode: 503 }));
          return;
        }
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const tag = String(body.tag ?? '');

        const existing = sessionsByTag.get(tag);
        if (existing) {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ session: existing }));
          return;
        }

        const session: SessionRecordFixture = {
          id: `sess_${sessionsByTag.size + 1}`,
          seq: 1,
          encryptionMode: 'e2ee',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          active: false,
          activeAt: 0,
          metadataLayoutVersion: body.metadataLayoutVersion,
          metadata: body.sharedMetadata?.ciphertext ?? body.metadata,
          metadataVersion: 0,
          ownerMetadata: body.ownerMetadata ?? null,
          agentState: body.agentState?.ciphertext ?? null,
          agentStateVersion: 0,
          pendingCount: 0,
          pendingVersion: 0,
          currentStorageState: body.currentStorageState,
          dataEncryptionKey: body.dataEncryptionKey ?? null,
          share: null,
        };
        sessionsByTag.set(tag, session);
        sessionsById.set(session.id, session);

        if (loseCreationReceipt) {
          res.destroy();
          return;
        }

        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session }));
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve test server address');
    }

    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    process.env.HAPPIER_CLAUDE_CONFIG_DIR = claudeConfigDir;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    mockIo.mockReset();
    bindApiSessionSocketMock(
      mockIo,
      createApiSessionSocketStub({
        emit: async (event, args) => {
          if (event !== 'update-metadata') return;
          const [data, callback] = args;
          const sessionId = String((data as { sid?: unknown })?.sid ?? '');
          const expectedVersion = Number((data as { expectedVersion?: unknown })?.expectedVersion ?? Number.NaN);
          const nextMetadata = String((data as { metadata?: unknown })?.metadata ?? '');
          const session = sessionsById.get(sessionId);
          if (!session || !Number.isFinite(expectedVersion) || typeof callback !== 'function') {
            return;
          }

          session.metadata = nextMetadata;
          session.metadataVersion = Math.max(Number(session.metadataVersion ?? 0), expectedVersion) + 1;
          callback({
            result: 'success',
            version: session.metadataVersion,
            metadata: session.metadata,
          });
        },
      }),
    );
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('preserves an unknown link outcome when the Home commits creation but loses its receipt', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine_1', encryptionMode: 'plain' });
    const registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });
    loseCreationReceipt = true;
    try {
      const result = ExternalSessionLinkEnsureResponseSchema.parse(await rpcHandlerManager.handleRequest({
        method: `machine_1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`,
        timeoutMs: null,
        params: {
          machineId: 'machine_1', agentId: 'claude', remoteSessionId: 'remote_123',
          source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
        },
      }));
      // Losing the response proves neither rollback nor failure to create. Keep
      // the released error class while exposing the precise safe outcome token.
      expect(sessionsByTag.size).toBe(1);
      expect(result).toEqual({ ok: false, errorCode: 'internal_error', error: 'external_session_outcome_unknown' });
    } finally {
      registration.dispose();
    }
  });

  it('projects the admitted requester for native conversion, retries Link and reopens the vendor journal', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine_1', encryptionMode: 'plain' });
    const registration = registerMachineExternalSessionsRpcHandlers({
      rpcHandlerManager, machineId: 'machine_1',
      async executeExternalSessionHistoricalImportCommand() {
        throw new Error('Native conversion used the historical import transport');
      },
    });
    try {
      const installed = await readCredentialsMock();
      if (!installed) throw new Error('Expected the Home credential fixture');
      const credentials = { ...installed, token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature' };
      readCredentialsMock.mockResolvedValue(credentials);
      protectedSessionOwnerToken = credentials.token;
      const requesterSettings = {
        scopeKey: resolveAccountSettingsScopeKey(credentials),
        source: 'network' as const,
        settings: accountSettingsParse({}),
        rawSettings: {},
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      };
      setActiveAccountSettingsSnapshot(requesterSettings);
      const checkoutPath = join(happyHomeDir, 'checkout');
      await mkdir(checkoutPath);
      const checkout = await realpath(checkoutPath);
      const sourceId = 'c3f5b0d5-b56b-4032-96a1-e275850978f9';
      const marker = 'Native conversion composed fixture';
      await writeFile(join(claudeConfigDir, 'projects', 'proj-a', `${sourceId}.jsonl`), `${JSON.stringify({
        type: 'user', uuid: 'b6fa7419-a0af-445f-a248-f1630b1c6465', parentUuid: null,
        sessionId: sourceId, cwd: checkout, timestamp: '2026-12-09T10:00:00.000Z',
        message: { role: 'user', content: marker },
      })}\n`);
      const source = ExternalSessionLinkEnsureResponseSchema.parse(await rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE,
        { machineId: 'machine_1', agentId: 'claude', remoteSessionId: sourceId, directoryHint: checkout,
          source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' } },
      ));
      expect(source).toMatchObject({ ok: true, created: true });
      if (!source.ok) throw new Error('Expected a linked Claude source');

      const request = { request: {
        v: 1, idempotencyKey: 'convert-and-retry', sessionId: source.sessionId,
        plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
        targetAgent: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' },
      } };
      const otherMachineKey = new Uint8Array(32).fill(13);
      const otherCredentials = {
        token: 'e30.eyJzdWIiOiJhY2NvdW50LTIifQ.signature',
        encryption: { type: 'dataKey' as const, publicKey: nacl.box.keyPair.fromSecretKey(otherMachineKey).publicKey, machineKey: otherMachineKey },
      };
      readCredentialsMock.mockResolvedValue(otherCredentials);
      setActiveAccountSettingsSnapshot({ ...requesterSettings, scopeKey: resolveAccountSettingsScopeKey(otherCredentials) });
      const { configuration } = await import('@/configuration');
      const installation = installationKeyPairFixture();
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'fixture-authorization', binding: {
          accountId: 'account-1', custodianAccountId: 'account-1', serverIdentityId: 'fixture-home',
          machineId: 'machine_1', installationId: 'installation', admittedMachineRole: 'manage',
          authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'e2ee',
          actionId: EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, requestId: 'convert-and-retry',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine_1' },
        },
      });
      const purpose = { kind: 'external_action' } as const;
      const sealed = sealExternalActionRequesterAccountContextV1({
        authorization, purpose, credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
        ...installationRecipientFixture(installation), randomBytes,
      });
      // The fixture supplies the preceding Home verification decision. The real opener
      // decrypts and admits the sealed requester, then loads that Account's Settings.
      const phases: string[] = [];
      const admissionLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation((_message, value) => {
        if (value && typeof value === 'object' && 'phase' in value && typeof value.phase === 'string') phases.push(value.phase);
      });
      const admitted = await prepareRequesterAccountActionContext({
        authorization: sealed, purpose, machineId: 'machine_1', installationId: 'installation',
        installationPrivateKey: installation.secretKey,
        serverId: 'fixture-home', serverIdentityId: 'fixture-home', serverHttpBaseUrl: configuration.serverUrl,
        // The requester's own computer: their request carries no key, this installation holds it.
        ownCredentials: credentials,
        isCurrent: async () => true, createExecutor: () => registration.hostExternalSessionActionExecutor,
      }).finally(() => admissionLog.mockRestore());
      if (!admitted) throw new Error(`The Home-admitted requester could not open its local custody (${phases.join(', ')})`);
      const account = readRequesterAccountActionContext(admitted.authorization);
      expect(account?.accountSettingsContext?.settings.experiments).toBe(true);
      const execute = () => rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, request, {
        rpcContext: { callerInputAuthorization: admitted.authorization },
      });
      const journalRoot = join(vendorDirectory, 'agent', 'sessions', '-import-fixture');
      let journals: string[];
      let response: unknown;
      try {
        refuseCreation = true;
        await expect(execute()).rejects.toMatchObject({
          errorCode: 'database_transaction_conflict_exhausted',
          error: 'database_transaction_conflict_exhausted',
        });
        expect(refusedCreations).toBeGreaterThan(0);
        expect(sessionsById.size).toBe(1);
        journals = await readdir(journalRoot);
        expect(journals).toHaveLength(1);
        refuseCreation = false;
        await expect(rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, request))
          .resolves.toMatchObject({ ok: false, error: { code: 'source_unavailable' } });
        expect(sessionsById.size).toBe(1);
        expect(await readdir(journalRoot)).toEqual(journals);
        loseCreationReceipt = true;
        await expect(execute()).rejects.toMatchObject({
          errorCode: 'internal_error', error: 'external_session_outcome_unknown',
        });
        expect(sessionsById.size).toBe(2);
        expect(await readdir(journalRoot)).toEqual(journals);
        loseCreationReceipt = false;
        response = await execute();
      } finally {
        await admitted.dispose();
      }
      readCredentialsMock.mockResolvedValue(credentials);
      setActiveAccountSettingsSnapshot(requesterSettings);
      const retried = z.looseObject({ ok: z.literal(true), conversion: z.strictObject({
        sessionId: z.string(), alreadyImported: z.literal(true),
      }) }).parse(response);
      const convertedId = retried.conversion.sessionId;
      expect(convertedId).not.toBe(source.sessionId);
      expect(sessionsById.size).toBe(2);
      expect(await readdir(journalRoot)).toEqual(journals);
      await expect(rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, request))
        .resolves.toEqual(retried);
      expect(await readdir(journalRoot)).toEqual(journals);

      const metadata = tryDecryptSessionOwnerMetadataView({
        credentials, accountEncryptionMode: 'e2ee', rawSession: requireSession(convertedId),
      });
      expect(metadata).toMatchObject({ forkV1: { parentSessionId: source.sessionId, strategy: 'external_native_import' } });
      const link = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
      if (!link.ok) throw new Error('Expected the converted Session to retain its native Link');
      expect(link.linkedSession.agentId).toBe('ohMyPi');
      expect(journals[0]).toContain(link.linkedSession.remoteSessionId);
      expect(link.linkedSession.source).toMatchObject({
        kind: 'ohMyPiAgentDir', sessionFilePath: join(journalRoot, journals[0]!),
      });
      const page = ExternalSessionTranscriptPageResponseSchema.parse(await rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE,
        { machineId: link.linkedSession.machineId, agentId: link.linkedSession.agentId,
          remoteSessionId: link.linkedSession.remoteSessionId, source: link.linkedSession.source, direction: 'older' },
      ));
      expect(await readFile(join(journalRoot, journals[0]!), 'utf8')).toContain(marker);
      expect(page, JSON.stringify(page)).toMatchObject({ ok: true, items: expect.arrayContaining([
        expect.objectContaining({ raw: { role: 'user', content: { type: 'text', text: marker } } }),
      ]) });
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      registration.dispose();
    }
  });

  it('creates a linked direct session row and returns created=true on first call', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_123',
      titleHint: 'Linked Claude Session',
      directoryHint: '/tmp/project-a',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
    });

    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
    expect(typeof res.sessionId).toBe('string');

    const createdSession = Array.from(sessionsByTag.values())[0];
    const creds = await readCredentialsMock();
    const meta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: createdSession,
    });
    const parsedMeta = z.looseObject({
      tag: z.string().check(z.minLength(1)),
      path: z.string(),
      summary: z.looseObject({
        text: z.string(),
      }),
      externalSessionV1: z.looseObject({
        agentId: z.string().check(z.minLength(1)),
        remoteSessionId: z.string().check(z.minLength(1)),
        machineId: z.string().check(z.minLength(1)),
      }),
    }).safeParse(meta);
    if (!parsedMeta.success) {
      throw new Error('Expected direct session metadata payload');
    }

    expect(parsedMeta.data.tag).toMatch(/^direct:v1:/);
    expect(parsedMeta.data.summary.text).toBe('Linked Claude Session');
    expect(parsedMeta.data.path).toBe('/tmp/project-a');
    expect(parsedMeta.data.externalSessionV1.agentId).toBe('claude');
    expect(parsedMeta.data.externalSessionV1.remoteSessionId).toBe('remote_123');
    expect(parsedMeta.data.externalSessionV1.machineId).toBe('machine_1');
  });

  it('normalizes released Codex backend affinity into plugin-owned link data and a generic descriptor', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'machine_1',
      agentId: 'codex',
      remoteSessionId: 'remote_codex_123',
      titleHint: 'Linked Codex Session',
      directoryHint: '/tmp/project-codex',
      codexBackendMode: 'appServer',
      source: { kind: 'codexHome', home: 'user' },
    });

    expect(res.ok).toBe(true);

    const createdSession = requireSession(res.sessionId);
    const creds = await readCredentialsMock();
    const meta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: createdSession,
    });
    const parsedMeta = z.looseObject({
      runtimeDescriptorV1: z.looseObject({
        v: z.literal(1),
        agentId: z.literal('codex'),
      }),
      externalSessionV1: z.looseObject({
        agentId: z.literal('codex'),
        linkData: z.looseObject({
          codexBackendMode: z.literal('appServer'),
        }),
      }),
    }).safeParse(meta);
    if (!parsedMeta.success) {
      throw new Error('Expected codex direct session metadata payload');
    }

    expect(parsedMeta.data).not.toHaveProperty('codexBackendMode');
    expect(parsedMeta.data.externalSessionV1).not.toHaveProperty('codexBackendMode');
    expect(parsedMeta.data.externalSessionV1.linkData.codexBackendMode).toBe('appServer');
  });

  it('returns created=false and the same sessionId on repeat calls', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const first = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_123',
      titleHint: 'Linked Claude Session',
      directoryHint: '/tmp/project-a',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
    });
    const second = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_123',
      titleHint: 'Linked Claude Session',
      directoryHint: '/tmp/project-a',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.sessionId).toBe(second.sessionId);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
  });

  it('refreshes stale missing metadata on repeat link.ensure without creating a new session', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const first = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_123',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
    });
    const second = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_123',
      titleHint: 'Recovered Claude Session',
      directoryHint: '/tmp/project-a',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' },
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.sessionId).toBe(second.sessionId);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);

    const updatedSession = requireSession(first.sessionId);
    const creds = await readCredentialsMock();
    const meta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: updatedSession,
    });
    const parsedMeta = z.looseObject({
      path: z.string(),
      summary: z.looseObject({
        text: z.string(),
      }),
    }).safeParse(meta);
    if (!parsedMeta.success) {
      throw new Error('Expected updated direct session metadata payload');
    }

    expect(parsedMeta.data.summary.text).toBe('Recovered Claude Session');
    expect(parsedMeta.data.path).toBe('/tmp/project-a');
  });

  it('does not overwrite an existing meaningful title on repeat link.ensure', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const first = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_456',
      titleHint: 'Original Claude Session',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-b' },
    });
    const second = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_456',
      titleHint: 'Replacement Title Should Not Win',
      directoryHint: '/tmp/project-b',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-b' },
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.sessionId).toBe(second.sessionId);
    expect(second.created).toBe(false);

    const updatedSession = requireSession(first.sessionId);
    const creds = await readCredentialsMock();
    const meta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: updatedSession,
    });
    const parsedMeta = z.looseObject({
      path: z.string(),
      summary: z.looseObject({
        text: z.string(),
      }),
    }).safeParse(meta);
    if (!parsedMeta.success) {
      throw new Error('Expected preserved direct session metadata payload');
    }

    expect(parsedMeta.data.summary.text).toBe('Original Claude Session');
    expect(parsedMeta.data.path).toBe('/tmp/project-b');
  });

  it('replaces an existing fallback remote-session title on repeat link.ensure', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE);
    expect(handler).toBeDefined();

    const first = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_789',
      titleHint: 'remote_789',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-c' },
    });

    expect(first.ok).toBe(true);
    expect(first.created).toBe(true);

    const firstSession = requireSession(first.sessionId);
    const creds = await readCredentialsMock();
    const firstMeta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: firstSession,
    });
    const firstParsedMeta = z.looseObject({
      summary: z.looseObject({
        text: z.string(),
      }),
    }).safeParse(firstMeta);
    if (!firstParsedMeta.success) {
      throw new Error('Expected initial direct session metadata payload');
    }
    expect(firstParsedMeta.data.summary.text).toBe('remote_789');

    const second = await handler!({
      machineId: 'machine_1',
      agentId: 'claude',
      remoteSessionId: 'remote_789',
      titleHint: 'Recovered Claude Session',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-c' },
    });

    expect(second.ok).toBe(true);
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.created).toBe(false);

    const updatedSession = requireSession(first.sessionId);
    const updatedMeta = tryDecryptSessionOwnerMetadataView({
      credentials: creds!,
      accountEncryptionMode: 'e2ee',
      rawSession: updatedSession,
    });
    const updatedParsedMeta = z.looseObject({
      summary: z.looseObject({
        text: z.string(),
      }),
    }).safeParse(updatedMeta);
    if (!updatedParsedMeta.success) {
      throw new Error('Expected refreshed direct session metadata payload');
    }

    expect(updatedParsedMeta.data.summary.text).toBe('Recovered Claude Session');
  });

  it('keeps distinct native vendor refusal codes when both writes require reconciliation', async () => {
    const { registerMachineExternalSessionsRpcHandlers } = await import('./rpcHandlers.externalSessions');
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine_1', encryptionMode: 'plain' });
    const registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager, machineId: 'machine_1' });
    const report = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    try {
      const installed = await readCredentialsMock();
      if (!installed) throw new Error('Expected the Home credential fixture');
      const credentials = { ...installed, token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature' };
      readCredentialsMock.mockResolvedValue(credentials);
      protectedSessionOwnerToken = credentials.token;
      setActiveAccountSettingsSnapshot({
        scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network', settings: accountSettingsParse({}),
        rawSettings: {}, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      });
      const checkoutPath = join(happyHomeDir, 'checkout');
      await mkdir(checkoutPath);
      const checkout = await realpath(checkoutPath);
      const journalRoot = join(vendorDirectory, 'agent', 'sessions', '-import-fixture');
      await mkdir(journalRoot, { recursive: true });
      const previousJournals = await readdir(journalRoot);

      for (const [fixtureNativeImportReply, sourceId] of [
        ['failed_exit', '962251ac-2cb4-4233-9eb3-5fc4ccd6eb88'],
        ['missing_identity', 'c5c50bb5-ee91-4065-9d6c-807896813d2a'],
      ] as const) {
        await writeFile(join(claudeConfigDir, 'projects', 'proj-a', `${sourceId}.jsonl`), `${JSON.stringify({
          type: 'user', uuid: 'b6fa7419-a0af-445f-a248-f1630b1c6465', parentUuid: null,
          sessionId: sourceId, cwd: checkout, timestamp: '2026-12-09T10:00:00.000Z',
          message: { role: 'user', content: 'Synthetic vendor refusal' }, fixtureNativeImportReply,
        })}\n`);
        const source = ExternalSessionLinkEnsureResponseSchema.parse(await rpcHandlerManager.invokeLocal(
          RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE,
          { machineId: 'machine_1', agentId: 'claude', remoteSessionId: sourceId, directoryHint: checkout,
            source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-a' } },
        ));
        if (!source.ok) throw new Error('Expected a linked Claude source');

        const execute = () => rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, {
          request: {
            v: 1, idempotencyKey: fixtureNativeImportReply, sessionId: source.sessionId,
            plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
            targetAgent: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' },
          },
        });
        const outcome = await execute();
        expect(outcome, 'native vendor refusal must settle without the historical writer')
          .toMatchObject({ ok: false, error: { code: 'reconciliation_required' } });
        const journals = await readdir(journalRoot);
        await expect(execute()).resolves.toEqual(outcome);
        expect(await readdir(journalRoot)).toEqual(journals);
      }

      expect(await readdir(journalRoot)).toHaveLength(previousJournals.length + 2);
      expect(report.mock.calls.filter(([, record]) =>
        (record as { context?: string } | undefined)?.context === 'native_import.vendor_write')).toEqual([
        ['[externalSessions][internal_error]', {
          context: 'native_import.vendor_write', errorCode: 'agent_error',
        }],
        ['[externalSessions][internal_error]', {
          context: 'native_import.vendor_write', errorCode: 'native_import_no_identity',
        }],
      ]);
    } finally {
      report.mockRestore();
      resetActiveAccountSettingsSnapshotForTests();
      registration.dispose();
    }
  });
});
