import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';

import { DEFAULT_CATALOG_AGENT_ID } from '@/agent/catalog/ids';
import { createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveBundledAgentRoutingIdForContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionKey';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { clearDaemonStateForTestTeardown, writeDaemonState } from '@/persistence';
import { logger } from '@/ui/logger';
import { SESSION_HELP_LINES } from './shared/sessionCommandUsage';
import { installationRecipientAnswerFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const accountId = 'integration-create-owner';
const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;

const machineId = 'machine_integration';
const installationId = 'installation_integration';
const serverIdentityId = 'srv_create_integration';
const sessionId = 'sess_integration_create_123';
const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;

describe('happier session create (integration)', () => {
  const envKeys = [
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_DIR',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let machineKeySeed: Uint8Array;
  let observedHttpRequests: string[];
  let observedSpawnBody: ReturnType<typeof SessionSpawnNewMachineActionInputV2Schema.parse> | null;
  let observedSpawnRequestId: string | null;
  let observedTarget: unknown;
  let fixtureFailure: unknown;
  let mintAnswer: 'compatible' | 'unknown-field' | 'upgrade' | 'auth-unavailable';

  beforeEach(async () => {
    happyHomeDir = await createTempDir('happier-cli-session-create-');

    machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey;
    const machineEnvelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'legacy',
      dataKey: machineKeySeed,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(6),
    });
    const { encodeBase64 } = await import('@/api/encryption');
    const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
    const codec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: machineKeySeed });
    const installationKeys = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const installationKey = installationKeys.publicKey;
    observedHttpRequests = [];
    observedSpawnBody = null;
    observedSpawnRequestId = null;
    observedTarget = null;
    fixtureFailure = null;
    mintAnswer = 'compatible';

    const currentness = await createAccountEncryptionCurrentnessRequestFixture({
      token,
      encryption: { type: 'dataKey', publicKey: recipientPublicKey, machineKey: machineKeySeed },
    })();

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      observedHttpRequests.push(`${req.method} ${url.pathname}`);
      if (req.method === 'GET' && url.pathname === '/v1/machines/machine_integration') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          machine: {
            ...createAvailableSessionSpawnMachineSnapshot('machine_integration', {
              dataEncryptionKey: encodeBase64(machineEnvelope, 'base64'),
            }),
            active: true,
            kind: 'persistent',
            installationId,
            installationMlDsa65PublicKey: encodeBase64(installationKey, 'base64url'),
            storageMode: 'e2ee',
            access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
            managedMachineRef: null,
            metadata: codec.encodeStored({ host: 'fixture', platform: process.platform, happyCliVersion: '0.3.0',
              homeDir: happyHomeDir, happyHomeDir, ...machineMetadataKeysFixture(encodeBase64(installationKey, 'base64url')) }),
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
          },
        }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v2/sessions/lookup-by-tags') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ sessions: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/profile') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: accountId }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v2/account/settings') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ version: 0, content: null }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v2/account/settings/history') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ snapshots: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v1/features')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/encryption') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ mode: 'e2ee', updatedAt: 1 }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(currentness.data));
        return;
      }

      if (req.method === 'POST' && (url.pathname === `/v1/actions/${actionId}` ||
        url.pathname === `/v1/actions/${actionId}/execution-authorization`)) {
        res.setHeader('content-type', 'application/json');
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          const { envelope } = request;
          if (envelope.v !== 2 || !envelope.target) throw new Error('Expected a targeted encrypted Session create');
          const binding = { accountId, authentication: { kind: 'account' as const, tokenEpoch: 1 },
            serverIdentityId, actionId, requestId: envelope.requestId, target: envelope.target };
          if (url.pathname.endsWith('/execution-authorization')) {
            for (const [name, value] of Object.entries(buildCurrentAccountStoredContentCompatibilityHttpHeaders())) {
              expect(req.headers[name]).toBe(value);
            }
            if (mintAnswer === 'upgrade') {
              res.statusCode = 426;
              res.end(JSON.stringify({ error: 'client-upgrade-required',
                requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 5 } }));
              return;
            }
            if (mintAnswer === 'auth-unavailable') {
              res.statusCode = 503;
              res.end(JSON.stringify({ error: 'auth_unavailable' }));
              return;
            }
            res.end(JSON.stringify({ v: 1, token: 'fixture-authorization',
              ...(mintAnswer === 'unknown-field' ? { futureInstallationRecipient: 'private-response-value' } : {}),
              installationRecipient: installationRecipientAnswerFixture(installationKeys, installationId), binding: { ...binding,
              machineId, installationId, custodianAccountId: accountId, accountEncryptionMode: 'e2ee',
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
              ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
            } }));
            return;
          }
          if (request.executionAuthorization?.token !== 'fixture-authorization') throw new Error('Expected admitted Session create');
          const material = { type: 'dataKey' as const, machineKey: machineKeySeed };
          const opened = openExternalActionRequestV2({ envelope, binding, material,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
          if (!opened) throw new Error('Unable to open admitted Session create');
          const spawnBody = SessionSpawnNewMachineActionInputV2Schema.parse(opened.input);
          const previousSpawn = observedSpawnRequestId === envelope.requestId ? observedSpawnBody : null;
          observedSpawnBody = spawnBody;
          observedSpawnRequestId = envelope.requestId;
          observedTarget = envelope.target;
          // The remote target rejoins a previously admitted attempt only if its launch modes match.
          const creationConflict = previousSpawn && (previousSpawn.agentModeId !== spawnBody.agentModeId
            || previousSpawn.permissionMode !== spawnBody.permissionMode);
          res.end(JSON.stringify(prepareExternalActionResponseV2({ request: envelope, binding, material,
            executedMachineId: machineId, randomBytes: tweetnacl.randomBytes, execution: { ok: true, result: creationConflict
              ? { type: 'error', code: 'creation_conflict', retryable: false }
              : {
                type: 'success', sessionId, disposition: previousSpawn ? 'rejoined' : 'created',
                executionTarget: { serverId: configuration.activeServerId, machineId },
                organizationPlacement: { sectionId: null, tagIds: [] },
                initialInput: spawnBody.initialInput
                  ? { status: 'accepted', localId: 'fixture-first-input' }
                  : { status: 'notRequested' },
              } },
          }).response));
        } catch (error) {
          fixtureFailure = error;
          res.statusCode = 500;
          res.end('{}');
        }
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
      throw new Error('Failed to resolve session control integration test server address');
    }

    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;

    reloadConfiguration();

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: 'test',
      controlToken: 'test-token',
    });
  });

  afterEach(async () => {
    await clearDaemonStateForTestTeardown();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    reloadConfiguration();
  });

  it.each(['compatible', 'unknown-field'] as const)('creates a Session with a %s mint answer', async answer => {
    mintAnswer = answer;
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.v).toBe(1);
      expect(parsed.ok, JSON.stringify({ parsed, observedHttpRequests, fixtureFailure: String(fixtureFailure) })).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.created).toBe(true);
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(resolveBundledAgentRoutingIdForContributionIdentityV1(observedSpawnBody?.agentTarget?.identity)).toBe(DEFAULT_CATALOG_AGENT_ID);
      expect(observedSpawnBody).toEqual(expect.objectContaining({
        directory: { kind: 'path', path: process.cwd() },
        initialInput: { text: 'Plan the refactor' },
        title: 'My Title',
      }));
      expect(observedTarget).toMatchObject({ kind: 'machine', machineId });
      expect(observedHttpRequests).not.toContain(`GET /v2/sessions/${sessionId}`);
      expect(observedHttpRequests.some(request => request.startsWith('PATCH /v2/sessions/'))).toBe(false);
    } finally {
      output.restore();
    }
  });

  it.each([
    'upgrade',
    'auth-unavailable',
  ] as const)('reports the %s mint answer without submitting the Session start', async answer => {
    mintAnswer = answer;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    const warnFile = vi.spyOn(logger, 'warnLocalFile');

    try {
      await handleSessionCommand(['create', '--machine-id', machineId, '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const observed = output.json();
      expect(fixtureFailure).toBeNull();
      expect(observedHttpRequests).toContain(`POST /v1/actions/${actionId}/execution-authorization`);
      expect(observedHttpRequests).not.toContain(`POST /v1/actions/${actionId}`);
      expect(observed).toMatchObject({ ok: false, kind: 'session_create', error: { code: 'auth_unavailable' } });
      const schemaWarnings = warnFile.mock.calls.filter(([message]) => message.includes('Invalid execution-authorization response'));
      if (answer === 'upgrade') {
        expect(observed.error).toMatchObject({ message: expect.stringMatching(/CLI.*Home.*[Uu]pdate/u), failureCause: { errorCode: 'client-upgrade-required' } });
        expect(schemaWarnings).toEqual([]);
      } else {
        expect(observed.error.message ?? '').not.toMatch(/update/iu);
        expect(schemaWarnings).toEqual([]);
      }
    } finally {
      warnFile.mockRestore();
      output.restore();
    }
  });

  it('carries the create-time title through the exact-machine spawn request', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok, JSON.stringify({ parsed, observedHttpRequests, fixtureFailure: String(fixtureFailure) })).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(observedSpawnBody).toEqual(expect.objectContaining({ title: 'My Title' }));
      expect(observedHttpRequests.some(request => request.startsWith('PATCH /v2/sessions/'))).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('accepts --message as an alias for the initial prompt', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--title', 'My Title', '--message', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok, JSON.stringify({ parsed, observedHttpRequests, fixtureFailure: String(fixtureFailure) })).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(resolveBundledAgentRoutingIdForContributionIdentityV1(observedSpawnBody?.agentTarget?.identity)).toBe(DEFAULT_CATALOG_AGENT_ID);
      expect(observedSpawnBody).toEqual(expect.objectContaining({
        directory: { kind: 'path', path: process.cwd() },
        initialInput: { text: 'Plan the refactor' },
        title: 'My Title',
      }));
      expect(observedTarget).toMatchObject({ kind: 'machine', machineId });
      expect(observedHttpRequests.some(request => request.startsWith('PATCH /v2/sessions/'))).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('accepts --agent as a single-target alias for the spawned backend target', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--agent', 'codex', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok, JSON.stringify({ parsed, observedHttpRequests, fixtureFailure: String(fixtureFailure) })).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(resolveBundledAgentRoutingIdForContributionIdentityV1(observedSpawnBody?.agentTarget?.identity)).toBe('codex');
      expect(observedSpawnBody).toEqual(expect.objectContaining({
        directory: { kind: 'path', path: process.cwd() },
      }));
      expect(observedTarget).toMatchObject({ kind: 'machine', machineId });
    } finally {
      output.restore();
    }
  });

  it.each([
    { modeArgs: [], expectedMode: 'plan', expectedPermission: undefined },
    { modeArgs: ['--mode', 'build'], expectedMode: 'build', expectedPermission: 'plan' },
  ])('creates and rejoins the same owner Session in $expectedMode', async ({ modeArgs, expectedMode, expectedPermission }) => {
    const { handleSessionCommand } = await import('./index');
    const command = ['create', '--machine-id', machineId, '--agent', 'claude',
      '--permission-mode', 'plan', ...modeArgs, '--spawn-attempt-id', 'owner-plan-attempt', '--json'];
    const run = async (args: string[]) => {
      const output = captureConsoleJsonOutput();
      try {
        await handleSessionCommand(args, {
          readCredentialsFn: async () => ({
            token,
            credentialProvenance: 'stored_session',
            encryption: {
              type: 'dataKey',
              publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
              machineKey: machineKeySeed,
            },
          }),
        });
        return output.json();
      } finally {
        output.restore();
      }
    };

    const created = await run(command);
    expect(created.ok, JSON.stringify({ created, observedHttpRequests, fixtureFailure: String(fixtureFailure) })).toBe(true);
    expect(created.data).toMatchObject({ created: true, session: { id: sessionId } });
    expect(observedSpawnBody?.agentModeId).toBe(expectedMode);
    expect(observedSpawnBody?.permissionMode).toBe(expectedPermission);

    const retry = await run([...command, '--resume-spawn-attempt']);
    expect(retry, JSON.stringify({ retry, observedSpawnBody, fixtureFailure: String(fixtureFailure) })).toMatchObject({ ok: true, data: { created: false, session: created.data.session } });
    expect(observedSpawnBody?.agentModeId).toBe(expectedMode);
    expect(observedSpawnBody?.permissionMode).toBe(expectedPermission);
  });

  it('rejects the obsolete --no-load-existing flag before spawning', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--title', 'My Title', '--no-load-existing', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.error?.code).toBe('invalid_arguments');
      expect(observedSpawnBody).toBeNull();
      expect(observedHttpRequests.some(request => request.startsWith('PATCH /v2/sessions/'))).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('rejects multi-backend csv input for the single-target create wrapper', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--backend', 'claude,codex', '--json'], {
        readCredentialsFn: async () => ({
          token,
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey,
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.error?.code).toBe('invalid_arguments');
      expect(parsed.error?.message).toBe(
        `Usage: ${SESSION_HELP_LINES.create}`,
      );
    } finally {
      output.restore();
    }
  });
});
