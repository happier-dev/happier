import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  AccountEncryptionCurrentnessResponseSchema,
  accountSettingsParse,
  deriveBoxPublicKeyFromSeed,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import {
  createCompactSessionListQueryResponseFixture, createCompactSessionListRowFixture, createSessionNotificationContextFixture,
  createSessionReadBatchResponseFixture, createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { readRequestedIntentPluginIds } from '@/testkit/http/accountPluginAvailability';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { OLDER_HOME_CODE, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

describe('happier session list (integration)', () => {
  const envKeys = [
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_DIR',
    'HAPPIER_ACCOUNT_SETTINGS_MODE',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let queryRequests: unknown[] = [];
  let savedHome: 'older' | 'current' | 'current without currentness' | undefined;
  let includeActivityFixtures = false;
  let includePluginFixture = false;
  let pluginEnabled = true;
  let intentReads = 0;
  const pluginId = 'acme.resume';
  const pluginSessionId = 'sess_plugin_resume';

  const normalSessionId = 'sess_integration_list_123';
  const systemSessionId = 'sess_integration_system_456';
  const archivedSessionId = 'sess_integration_archived_999';
  const inactiveSessionId = 'sess_integration_inactive_789';

  beforeEach(async () => {
    queryRequests = [];
    savedHome = undefined;
    includeActivityFixtures = false;
    includePluginFixture = false;
    pluginEnabled = true;
    intentReads = 0;
    process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = 'never';

    happyHomeDir = await createTempDir('happier-cli-session-list-');
    const dek = new Uint8Array(32).fill(3);
    const machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = deriveBoxPublicKeyFromSeed(machineKeySeed);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    const { encodeBase64: encodeBase64Session, encryptWithDataKey } = await import('@/api/encryption');
    const normalMetadata = encodeBase64Session(
      encryptWithDataKey(
        {
          path: '/tmp/happier-session-control-integration',
          flavor: 'claude',
          claudeSessionId: 'claude_vendor_session_1',
          tag: 'MyTag',
          host: 'host1',
          summary: { text: 'My Title', updatedAt: 123 },
        },
        dek,
      ),
      'base64',
    );
    const systemMetadata = encodeBase64Session(
      encryptWithDataKey(
        {
          path: '/tmp/happier-session-control-system',
          flavor: 'claude',
          tag: 'Carrier',
          host: 'host1',
          systemSessionV1: {
            v: 1,
            key: 'voice_carrier',
            hidden: true,
          },
        },
        dek,
      ),
      'base64',
    );
    const archivedMetadata = encodeBase64Session(
      encryptWithDataKey(
        {
          path: '/tmp/happier-session-control-archived',
          flavor: 'claude',
          tag: 'ArchivedTag',
          host: 'host1',
          summary: { text: 'Archived Title', updatedAt: 456 },
        },
        dek,
      ),
      'base64',
    );
    const dataEncryptionKeyBase64 = encodeBase64Session(envelope, 'base64');

    const dataEncryptionKey = dataEncryptionKeyBase64;
    const normalSession = createSessionRecordFixture({
      id: normalSessionId, seq: 1, createdAt: 1, updatedAt: 2, metadata: normalMetadata, metadataVersion: 0, dataEncryptionKey,
    });
    const pluginSession = createSessionRecordFixture({
      id: pluginSessionId, seq: 4, createdAt: 1, updatedAt: 2, dataEncryptionKey,
      metadata: encodeBase64Session(encryptWithDataKey({
        path: '/tmp/happier-session-plugin',
        runtimeDescriptorV1: { v: 1, agentId: 'acme.resume/resume', agent: {} },
        nativeResumeIdentityV1: { v: 1, vendorResumeId: 'fixture-native-resume' },
      }, dek), 'base64'),
    });
    const systemSession = createSessionRecordFixture({
      id: systemSessionId, seq: 2, createdAt: 3, updatedAt: 4, activeAt: 3, metadata: systemMetadata, metadataVersion: 0, dataEncryptionKey,
    });
    const archivedSession = createSessionRecordFixture({
      id: archivedSessionId, seq: 3, createdAt: 10, updatedAt: 11, archivedAt: 12, metadata: archivedMetadata, metadataVersion: 0, dataEncryptionKey,
    });
    const activeSession = { ...createSessionNotificationContextFixture(normalSessionId), ...normalSession, active: true, activeAt: 2 };
    const inactiveSession = { ...createSessionNotificationContextFixture(inactiveSessionId), ...normalSession, id: inactiveSessionId };

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (savedHome && req.method === 'GET' && url.pathname === '/v1/features/authenticated') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          features: {},
          capabilities: {
            serverIdentity: { serverIdentityId: 'srv_saved_home' },
            ...(savedHome === 'older' ? {} : CURRENT_HOME_CAPABILITIES),
          },
        }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        if (savedHome === 'older' || savedHome === 'current without currentness') {
          res.writeHead(404).end();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(AccountEncryptionCurrentnessResponseSchema.parse({
          mode: 'e2ee', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'available' },
        })));
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${pluginSessionId}` && includePluginFixture) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: pluginSession }));
        return;
      }
      if (req.method === 'POST' && url.pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
          intentReads += 1;
          const ids = readRequestedIntentPluginIds(JSON.parse(body));
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({
            availabilityCursor: 1, pluginIds: ids, failedPluginIds: [],
            intentReads: ids.map(id => ({
              pluginId: id,
              response: {
                availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: id === pluginId ? {
                  pluginId, desiredVersion: null, enabled: pluginEnabled, offlineUiHosting: 'disabled',
                  writableCollections: [], revision: '1',
                } : null,
                release: null, uiArtifacts: [], packageAssets: [],
              },
            })),
          }));
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v2/sessions/query') {
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', () => {
          const query = JSON.parse(body);
          queryRequests.push(query);
          const rows = !includeActivityFixtures ? []
            : query.includeInactive === false ? [activeSession] : [activeSession, inactiveSession];
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(createCompactSessionListQueryResponseFixture({
            sessions: rows,
            nextCursor: null,
            hasNext: false,
            attentionNextCursor: 'cursor_v1_attention-next',
            attentionHasNext: true,
          })));
        });
        return;
      }
      // The list carries facts only; the records follow for the rows it names.
      if (req.method === 'GET' && (url.pathname === '/v2/sessions' || url.pathname === '/v2/sessions/archived')) {
        const rows = url.pathname === '/v2/sessions/archived' ? [archivedSession]
          : includeActivityFixtures ? [activeSession, inactiveSession] : [normalSession, systemSession, ...(includePluginFixture ? [pluginSession] : [])];
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ sessions: rows.map(createCompactSessionListRowFixture), nextCursor: null, hasNext: false }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v2/sessions/read-batch') {
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', () => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(createSessionReadBatchResponseFixture({
            request: JSON.parse(body), sessions: [
              includeActivityFixtures ? activeSession : normalSession, inactiveSession, systemSession, archivedSession,
              ...(includePluginFixture ? [pluginSession] : []),
            ],
          })));
        });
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

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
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
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('returns a session_list JSON envelope', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['list', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.v).toBe(1);
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_list');
      expect(parsed.data?.sessions?.[0]?.id).toBe('sess_integration_list_123');
      expect(parsed.data?.sessions?.[0]?.tag).toBe('MyTag');
      expect(parsed.data?.sessions?.[0]?.title).toBe('My Title');
      expect(parsed.data?.sessions?.[0]?.host).toBe('host1');
      expect(parsed.data?.sessions?.[0]?.encryption?.type).toBe('dataKey');
      expect(parsed.data?.sessions?.some((s: any) => s.id === systemSessionId)).toBe(false);
    } finally {
      output.restore();
    }
  });

  const readListCredentials = async () => ({
    token: 'token_test',
    encryption: {
      type: 'dataKey' as const,
      publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
      machineKey: new Uint8Array(32).fill(8),
    },
  });

  it.each([
    {
      home: 'older',
      expected: { ok: false, error: { code: OLDER_HOME_CODE, message: OLDER_HOME_MESSAGE } },
    },
    {
      home: 'current',
      expected: { ok: true, data: { sessions: [{ id: normalSessionId, title: 'My Title' }] } },
    },
    {
      home: 'current without currentness',
      expected: { ok: false, error: { code: 'action_failed', message: expect.stringContaining('(404)') } },
    },
  ] as const)('reports compatibility when listing sessions on a saved $home Home', async ({ home, expected }) => {
    savedHome = home;
    const { reloadConfiguration } = await import('@/configuration');
    const { addServerProfile } = await import('@/server/serverProfiles');
    const { writeStoredCredentialsForServerId } = await import('@/persistence');
    const { handleSessionCommand } = await import('./index');
    const serverUrl = process.env.HAPPIER_SERVER_URL!;
    envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const profile = await addServerProfile({ name: 'Saved Home', serverUrl, webappUrl: serverUrl, use: true });
    reloadConfiguration();
    await writeStoredCredentialsForServerId(profile.id, await readListCredentials());

    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await handleSessionCommand(['list', '--json']);
      expect(output.json()).toMatchObject({ kind: 'session_list', ...expected });
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  });

  it('lists the same resumable plugin session as the resume picker', async () => {
    includePluginFixture = true;
    const pluginRoot = join(happyHomeDir, 'resume-plugin');
    const manifestDir = join(pluginRoot, '.happier-plugin');
    await mkdir(manifestDir, { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.js'), 'export {};', 'utf8');
    await writeFile(join(manifestDir, 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({
      schemaVersion: 2,
      id: pluginId,
      version: '1.0.0',
      displayName: 'Acme Resume',
      engines: { happier: '^0.3.0' },
      entrypoints: { daemon: './daemon.js' },
      activation: { events: [{ kind: 'startup' }] },
      hostAccess: { required: [], optional: [] },
      contributes: {
        agents: [{
          id: 'resume', title: 'Acme Resume', primary: 'sessions', runtime: { kind: 'custom' },
          capabilities: {
            surfaces: ['terminal'],
            sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
          },
        }],
      },
    })), 'utf8');
    await seedCurrentLocalPathPluginFixture({
      happyHomeDir, pluginRoot, pluginId, manifestVersion: '1.0.0',
    });

    const { handleSessionCommand } = await import('./index');
    const { buildResumeSelectionModel } = await import('../resumeInteractiveSelection');
    const { fetchSessionsPage } = await import('@/session/transport/http/sessionsHttp');
    const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
    const readSignedInCredentials = async () => ({ ...await readListCredentials(), credentialProvenance: 'stored_session' as const });
    const readRegistry = () => resolveMergedContributionRegistry({
      happyHomeDir, accountStorageDependencies: { readCredentials: readSignedInCredentials },
    });
    const contributionRegistry = await readRegistry();
    const registryIntentReads = intentReads;
    expect(registryIntentReads).toBeGreaterThan(0);
    const picker = await buildResumeSelectionModel({
      credentials: await readListCredentials(),
      accountEncryptionMode: 'e2ee',
      accountSettings: accountSettingsParse({}),
      contributionRegistry,
      fetchSessionsPageFn: fetchSessionsPage,
    });
    expect(picker.rows).toContainEqual(expect.objectContaining({ sessionId: pluginSessionId, disabled: false }));

    for (const flags of [[], ['--resumable']]) {
      const output = captureConsoleJsonOutput();
      try {
        const beforeList = intentReads;
        await handleSessionCommand(['list', '--json', ...flags], { readCredentialsFn: readSignedInCredentials });
        expect(intentReads - beforeList).toBe(registryIntentReads);
        const parsed = output.json();
        expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
        expect.soft(parsed.data.sessions).toContainEqual(expect.objectContaining({
          id: pluginSessionId,
          vendorResumeEligible: true,
        }));
      } finally {
        output.restore();
      }
    }
    for (const flags of [[], ['--resumable']]) {
      const output = captureConsoleLogAndMuteStdout();
      try {
        const beforeList = intentReads;
        await handleSessionCommand(['list', '--plain', ...flags], { readCredentialsFn: readSignedInCredentials });
        expect(output.logs.join('\n')).toContain(pluginSessionId);
        expect(intentReads - beforeList).toBe(flags.length === 0 ? 0 : registryIntentReads);
      } finally {
        output.restore();
      }
    }

    const { listSessions } = await import('@/session/services/listSessions');
    const withoutInstalledPlugins = join(happyHomeDir, 'empty-registry');
    const beforeReuse = intentReads;
    const result = await listSessions({
      credentials: await readSignedInCredentials(),
      includeSystem: false,
      resumableOnly: true,
      contributionRegistry,
      happyHomeDir: withoutInstalledPlugins,
    });
    expect(result.sessions).toContainEqual(expect.objectContaining({ id: pluginSessionId, vendorResumeEligible: true }));
    expect(intentReads).toBe(beforeReuse);

    const { createRestrictedCurrentSessionListActionDependency } = await import('@/session/actions/sessionListActionDependency');
    const listAdmittedSession = createRestrictedCurrentSessionListActionDependency({
      credentials: await readListCredentials(),
      serverId: 'fixture-home',
      serverHttpBaseUrl: process.env.HAPPIER_SERVER_URL!,
      sessionId: pluginSessionId,
      material: { mode: 'e2ee', dataEncryptionKey: new Uint8Array(32).fill(3) },
      contributionRegistry,
    });
    await expect(listAdmittedSession({
      context: {
        surface: 'agent', authority: 'account_automation',
        defaultSessionId: pluginSessionId, sessionListAccess: 'current_session',
      },
      resumableOnly: true,
    })).resolves.toMatchObject({
      sessions: [{ id: pluginSessionId, vendorResumeEligible: true }],
    });
    expect(intentReads).toBe(beforeReuse);

    pluginEnabled = false;
    const disabledPicker = await buildResumeSelectionModel({
      credentials: await readListCredentials(),
      accountEncryptionMode: 'e2ee',
      accountSettings: accountSettingsParse({}),
      contributionRegistry: await readRegistry(),
      fetchSessionsPageFn: fetchSessionsPage,
    });
    expect(disabledPicker.rows.find(row => row.sessionId === pluginSessionId)?.disabled ?? true).toBe(true);
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', '--json', '--resumable'], { readCredentialsFn: readSignedInCredentials });
      expect(output.json()).toMatchObject({ ok: true, data: { sessions: expect.any(Array) } });
      expect(output.json().data.sessions).not.toContainEqual(expect.objectContaining({ id: pluginSessionId }));
    } finally {
      output.restore();
    }
  });

  it.each([
    { options: [], includeInactive: undefined },
    { options: ['--no-include-inactive'], includeInactive: false },
    { options: ['--include-inactive'], includeInactive: true },
  ])('lists active and quiet Sessions with includeInactive=$includeInactive', async ({ options, includeInactive }) => {
    includeActivityFixtures = true;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', ...options, '--json'], { readCredentialsFn: readListCredentials });
      const actual = output.json();
      expect(actual, JSON.stringify(actual)).toMatchObject({ ok: true, data: { sessions: expect.any(Array) } });
      expect(actual.data.sessions.map((session: { id: string }) => session.id).sort()).toEqual(
        (includeInactive === false ? [normalSessionId] : [normalSessionId, inactiveSessionId]).sort(),
      );
      expect(queryRequests).toEqual(includeInactive === undefined ? [] : [expect.objectContaining({ includeInactive })]);
    } finally {
      output.restore();
    }
  });

  it.each([
    { options: ['--limit', '5'], hasRow: true },
    { options: ['--input-json', '{"limit":5}'], hasRow: true },
    { options: ['--input-json', '{"limit":5,"includeRows":true}'], hasRow: true },
    { options: ['--input-json', '{"limit":5,"includeRows":false}'], hasRow: false },
  ])('honors row selection in human Session list output for $options', async ({ options, hasRow }) => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleSessionCommand(['list', ...options], { readCredentialsFn: readListCredentials });
      expect(output.logs.join('\n').includes('My Title')).toBe(hasRow);
    } finally {
      output.restore();
    }
  });

  it('retains the machine Session list envelope for JSON input', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', '--json', '--input-json', '{"limit":5}'], { readCredentialsFn: readListCredentials });
      const actual = output.json();
      expect(actual).toMatchObject({ ok: true, data: { sessions: [expect.objectContaining({ id: normalSessionId, title: 'My Title' })] } });
      expect(actual.data).not.toHaveProperty('rows');
    } finally {
      output.restore();
    }
  });

  it('preserves unfinished attention paging in the summary JSON', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', '--scope', 'my_work', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const result = output.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result).toMatchObject({
        ok: true,
        data: {
          sessions: [],
          nextCursor: null,
          hasNext: false,
          attentionNextCursor: 'cursor_v1_attention-next',
          attentionHasNext: true,
          queryVersion: 1,
        },
      });
    } finally {
      output.restore();
    }
  });

  it('emits the marked awareness query page with truthful attention continuation', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', '--scope', 'my_work', '--json', '--awareness'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const result = output.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.data).toEqual({
        view: 'awareness',
        projectionVersion: 1,
        sessions: [],
        nextCursor: null,
        hasNext: false,
        attentionNextCursor: 'cursor_v1_attention-next',
        attentionHasNext: true,
      });
    } finally {
      output.restore();
    }
  });

  it('continues attention paging independently through the session query endpoint', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', '--attention-cursor', 'cursor_v1_attention-next', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const result = output.json();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, data: { attentionHasNext: true } });
      expect(queryRequests).toEqual([{
        v: 1, storage: 'active', includeInactive: false, scope: 'my_work',
        attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, attentionCursor: 'cursor_v1_attention-next',
      }]);
    } finally {
      output.restore();
    }
  });

  it.each([
    ['--attention-cursor', ''],
    ['--attention-cursor', 'garbage'],
    ['--attention-cursor', 'cursor_v1_attention-next', '--cursor', 'cursor_v1_ordinary-next'],
  ])('rejects invalid attention continuation before credentials: %j', async (...flags) => {
    const { handleSessionCommand } = await import('./index');
    let credentialReads = 0;
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['list', ...flags, '--json'], {
        readCredentialsFn: async () => { credentialReads += 1; return null; },
      });
      expect(output.json()).toMatchObject({ ok: false });
      expect(credentialReads).toBe(0);
      expect(queryRequests).toEqual([]);
    } finally {
      output.restore();
    }
  });

  it('supports --archived by listing /v2/sessions/archived', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['list', '--archived', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_list');
      expect(parsed.data?.sessions?.[0]?.id).toBe(archivedSessionId);
      expect(parsed.data?.sessions?.[0]?.tag).toBe('ArchivedTag');
      expect(parsed.data?.sessions?.[0]?.title).toBe('Archived Title');
    } finally {
      output.restore();
    }
  });

  it('omits system sessions without --include-system', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleLogAndMuteStdout();

    try {
      await handleSessionCommand(['list'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const rendered = output.logs.join('\n');
      expect(rendered).toContain('ID');
      expect(rendered).not.toContain(systemSessionId);
      expect(rendered).toContain(normalSessionId.slice(0, 12));
    } finally {
      output.restore();
    }
  });

  it('includes system sessions with --include-system and marks them in human output', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleLogAndMuteStdout();

    try {
      await handleSessionCommand(['list', '--include-system'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const rendered = output.logs.join('\n');
      expect(rendered).toContain('ID');
      expect(rendered).toContain(`system:${'voice_carrier'}`);
      expect(rendered).toContain(systemSessionId.slice(0, 12));
    } finally {
      output.restore();
    }
  });

  it('supports --plain by printing the legacy one-line format', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleLogAndMuteStdout();

    try {
      await handleSessionCommand(['list', '--include-system', '--plain'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const rendered = output.logs.join('\n');
      expect(rendered).toContain(systemSessionId);
      expect(rendered).toContain(`system:${'voice_carrier'}`);
      expect(rendered).not.toContain('ID');
    } finally {
      output.restore();
    }
  });

  it('includes system markers in JSON when --include-system is used', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['list', '--include-system', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const parsed = output.json();
      const systemSession = parsed.data?.sessions?.find((session: any) => session.id === systemSessionId);
      expect(systemSession).toMatchObject({
        id: systemSessionId,
        isSystem: true,
        systemPurpose: 'voice_carrier',
      });
    } finally {
      output.restore();
    }
  });

  it('supports --resumable by filtering to vendor-resumable inactive sessions', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleLogAndMuteStdout();

    try {
      await handleSessionCommand(['list', '--resumable'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });

      const rendered = output.logs.join('\n');
      expect(rendered).toContain('ID');
      expect(rendered).toContain(normalSessionId.slice(0, 12));
      expect(rendered).not.toContain('system:voice_carrier');
      expect(rendered).not.toContain('ArchivedTag');
    } finally {
      output.restore();
    }
  });
});
