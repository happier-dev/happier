import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildLinkedExternalSessionQualifiedIdentityV1 } from '@happier-dev/protocol';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { buildPendingSessionWakeBindingV1, withPendingSessionWakeProofV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED } from '../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';
import { decodeBase64, decrypt, encodeBase64, encrypt, getRandomBytes } from '@/api/encryption';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { withTempDir } from '@/testkit/fs/tempDir';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.resetModules(); });

const homeId = 'srv_12345678901234567890123456789013';
const accountId = 'rotated-session-owner';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;

/**
 * A terminal paired again after two recovery-key replacements reads Sessions written before them: one the App
 * started (SELF under the original root) and one a Machine started (OTHER to the original X-Wing recipient).
 */
async function pairedTerminal(
  dir: string, firstKeyByte?: number,
  configureHome?: NonNullable<Parameters<typeof startReplacedRecoveryHome>[0]['configure']>,
) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId, ...(firstKeyByte ? { firstKeyByte } : {}) });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account, configure: configureHome });
  onTestFinished(async () => { await home.close(); });
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  vi.resetModules();
  const { createResourceDataKey, requireOwnAccountSealRecipient } = await import('@/api/encryption/resourceDataKey');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { resolveSessionTransportContext } = await import('./resolveSessionTransportContext');

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const appStarted = await createResourceDataKey({ credentials: original, mode: 'e2ee', suite: 'self', purpose: 'session' });
  const machineStarted = await createResourceDataKey({ credentials: original, mode: 'e2ee', purpose: 'session',
    accountRecipient: await requireOwnAccountSealRecipient({ credentials: original, homeId, accountId,
      signedXWingRecipient: account.originalCurrentness.signedXWingRecipient }) });
  if (appStarted.mode !== 'e2ee' || machineStarted.mode !== 'e2ee') throw new Error('Expected encrypted Session producers');

  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const credentials = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
  expect(credentials.encryption?.type).toBe('rotatedContent');
  const current = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (current.mode !== 'e2ee') throw new Error('Expected an encrypted current Session producer');

  const session = (id: string, dataEncryptionKey: string) =>
    createSessionRecordFixture({ id, encryptionMode: 'e2ee', dataEncryptionKey });
  const resolve = (id: string, dataEncryptionKey: string, usage?: 'read', signIn: Partial<typeof credentials> = {},
    row: Partial<ReturnType<typeof session>> = {}) =>
    resolveSessionTransportContext({
      reason: 'session-content', credentials: { ...credentials, ...signIn }, idOrPrefix: id,
      session: { ...session(id, dataEncryptionKey), ...row },
      ...(usage ? { usage } : {}),
    });
  /** The Home requests one resolution makes; a thrown refusal is kept as its typed code. */
  const counted = async (run: () => Promise<unknown>) => {
    const currentness = home.state.currentnessReads;
    const history = home.state.historyReads;
    const result = await run().catch((error: unknown) => ({ thrown: (error as { code?: unknown }).code }));
    return { result, currentnessReads: home.state.currentnessReads - currentness, historyReads: home.state.historyReads - history };
  };
  const { openSessionDataEncryptionKeyForReseal } = await import('@/api/client/openSessionDataEncryptionKey');
  const openForReseal = (row: Parameters<typeof openSessionDataEncryptionKeyForReseal>[0]['session']) =>
    openSessionDataEncryptionKeyForReseal({ credential: credentials, session: row });
  const { encodeBase64, encrypt } = await import('@/api/encryption');
  /** A served row whose key-bound metadata proves the key, as the share paths require. */
  const sharedRow = (id: string, key: typeof appStarted, content: object = { v: 1 }) => ({ id, dataEncryptionKey: key.dataEncryptionKey!,
    metadataLayoutVersion: 1, metadata: encodeBase64(encrypt(key.dataKey!, 'dataKey', content)) });
  const storeRetainedMessage = (id: string, content: Record<string, unknown>) => {
    const owner = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'computer', machineId: 'machine-1' } });
    if (!owner.ok) throw new Error('Expected owner metadata');
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: owner.ownerMetadata, randomBytes: getRandomBytes,
      material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(account.original) },
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
    home.state.sessions.set(id, createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(id),
      ...sharedRow(id, appStarted), ownerMetadata, encryptionMode: 'e2ee', seq: 1 }));
    home.state.messages.set(id, [{ seq: 1, createdAt: 1, messageRole: 'user', content: { t: 'encrypted',
      c: encodeBase64(encrypt(appStarted.dataKey!, 'dataKey', { role: 'user', ...content })) } }]);
  };
  return { account, credentials, home, appStarted, machineStarted, current, resolve, counted, openForReseal, sharedRow, storeRetainedMessage };
}

function storeRetainedOwnerRow(
  f: Awaited<ReturnType<typeof pairedTerminal>>,
  row: ReturnType<Awaited<ReturnType<typeof pairedTerminal>>['sharedRow']>,
  owner: Parameters<typeof SessionOwnerMetadataV1Schema.parse>[0],
  fields: Readonly<{ tag?: string; archivedAt?: number }> = {},
) {
  const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
    ownerMetadata: SessionOwnerMetadataV1Schema.parse(owner),
    randomBytes: getRandomBytes,
    material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(f.account.original) },
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
  });
  const retained = { ...createCurrentSessionProjectionRecordFixture({
    ...createSessionNotificationContextFixture(row.id), ...row, ownerMetadata, encryptionMode: 'e2ee', share: null,
  }), ...fields };
  f.home.state.sessions.set(row.id, retained);
  return retained;
}

describe('a re-paired terminal reading Sessions written before two recovery-key replacements', () => {
  it.each(['encrypted', 'plain'] as const)('projects retained Session status for a %s Account without writing its key', async accountMode => {
    await withTempDir('retained-status-', async dir => {
      const f = await pairedTerminal(dir);
      const { getSessionStatus } = await import('./getSessionStatus');
      const id = 'retained-status';
      const row = storeRetainedOwnerRow(f, f.sharedRow(id, f.appStarted, {
        v: 1, summary: { text: 'Retained title', updatedAt: 1 },
      }), { v: 1, workspace: { path: '/retained', host: 'computer' } });
      let credentials = f.credentials;
      if (accountMode === 'plain') {
        const { writeAccountE2eeCustodyForServerId, readStoredCredentialsForServerId } = await import('@/persistence');
        const { configuration } = await import('@/configuration');
        expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, token, 'historical')).toBe(true);
        f.home.state.mode = 'plain';
        credentials = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
        f.home.state.sessions.set(id, { ...row, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1,
          workspace: { path: '/retained', host: 'computer' } }) });
      }
      const ownerMetadata = f.home.state.sessions.get(id)?.ownerMetadata;
      await expect(getSessionStatus({ credentials, idOrPrefix: id, live: false }))
        .resolves.toMatchObject({ ok: true, session: { title: 'Retained title', path: '/retained' } });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
      expect(f.home.state.sessions.get(id)?.ownerMetadata).toEqual(ownerMetadata);
    });
  });

  it.each(['list', 'read'] as const)('opens a retained plugin record for %s without refreshing the stored Session key', async operation => {
    await withTempDir('retained-plugin-record-', async dir => {
      const f = await pairedTerminal(dir, undefined, app => {
        app.addHook('onSend', async (request, _reply, payload) => {
          if (request.url !== '/v1/features' || typeof payload !== 'string') return payload;
          const response = JSON.parse(payload);
          const session = { ...response.capabilities.session, systemRecords: { protocolVersions: [1] } };
          return JSON.stringify({ ...response, capabilities: { ...response.capabilities, session } });
        });
        app.get('/v2/sessions/:sessionId/system-records', async () => ({ records: [record], nextCursor: null, hasNext: false }));
      });
      const { createPluginSessionSystemRecordsService } = await import('@/session/systemRecords/pluginSessionSystemRecordsService');
      const id = 'retained-plugin';
      storeRetainedOwnerRow(f, f.sharedRow(id, f.appStarted), { v: 1 });
      const address = { owner: 'plugin' as const, namespace: 'acme.notes', kind: 'memo', localId: 'earlier' };
      const content = { text: 'Retained note' };
      const record = { id: 'record', address, revision: 'ssr1.AAAAAWkAAAAB',
        content: { t: 'encrypted', c: encodeBase64(encrypt(f.appStarted.dataKey!, 'dataKey', content)) },
        createdAt: '2026-10-28T00:00:00.000Z', updatedAt: '2026-10-28T00:00:00.000Z' };
      f.home.state.sessionRecords.set(id, new Map([[address.localId, record]]));
      const service = createPluginSessionSystemRecordsService({ credentials: f.credentials, pluginId: 'acme.notes',
        sessionId: id, signal: new AbortController().signal, isCurrent: () => true });
      const result = operation === 'list'
        ? (await service.listSystemRecords({ owner: 'plugin', namespace: 'acme.notes' })).records[0]
        : await service.readSystemRecord({ address });
      expect(result).toMatchObject({ content });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('recognizes the indexed link written before recovery-key replacement', async () => {
    await withTempDir('retained-indexed-link-', async dir => {
      const f = await pairedTerminal(dir);
      const { resolveExternalSessionIndexedTagLookup } = await import('@/api/session/external/linking/ensureExternalSessionLink');
      const { resolveExternalSessionTagLookupCandidates } = await import('@/api/session/external/linking/externalSessionTagLookupCandidates');
      const { resolveExternalSessionsSourceKey, resolveExternalSessionsSourceKeysForPersistedTagLookup } =
        await import('@happier-dev/protocol');
      const source = { kind: 'codexHome', home: 'user' } as const;
      const link = { v: 1, agentId: 'codex', machineId: 'machine', remoteSessionId: 'native-linked', source, linkedAtMs: 10 } as const;
      const tagCandidates = resolveExternalSessionTagLookupCandidates({
        ...link, releasedPersistedSource: source, sourceKey: resolveExternalSessionsSourceKey(source),
        releasedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup(source),
      });
      const { tag } = tagCandidates[0];
      storeRetainedOwnerRow(f, f.sharedRow('linked', f.machineStarted), {
        v: 1, workspace: { machineId: link.machineId }, nativeSession: { externalSessionV1: link },
      }, { tag });
      expect(await f.counted(() => resolveExternalSessionIndexedTagLookup({
        ...link, credentials: f.credentials, accountEncryptionMode: 'e2ee', tagCandidates,
        resolveSourceKey: resolveExternalSessionsSourceKey,
      }))).toMatchObject({
        result: { state: 'available', existing: { sessionId: 'linked', persistedTag: tag, kind: 'external_link' } },
        historyReads: 1,
      });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it.each(['synopsis', 'worker_update'] as const)('reads the retained Session recap from its %s', async source => {
    await withTempDir('retained-recap-', async dir => {
      let synopsisRecord: unknown;
      const f = await pairedTerminal(dir, undefined, app => {
        app.get('/v2/sessions/:sessionId/system-records', async () => ({ records: [synopsisRecord], nextCursor: null, hasNext: false }));
      });
      const { createCliActionExecutor } = await import('@/session/actions/createCliActionExecutor');
      const sessionId = 'c933e5c4-e80b-4faf-80be-692ebf5310bd';
      const { buildSessionMetadataEnvelopeFields } = await import('@/session/metadata/buildSessionMetadataEnvelopeCreateFields');
      const original = { token, encryption: { type: 'legacy' as const, secret: f.account.original } };
      const fields = buildSessionMetadataEnvelopeFields({ credentials: original, accountEncryptionMode: 'e2ee',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        storedContentMode: 'e2ee', encryptionKey: f.appStarted.dataKey!, encryptionVariant: 'dataKey',
        metadata: { work: { memoryEnabled: source === 'synopsis' } }, agentState: {} });
      f.home.state.sessions.set(sessionId, createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture(sessionId), ...f.sharedRow(sessionId, f.appStarted),
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
        agentState: fields.agentState, encryptionMode: 'e2ee', share: null,
      }));
      const { sealMemorySystemRecordPayload, buildMemorySynopsisSystemRecordLocalId, MEMORY_SYSTEM_RECORD_KINDS } =
        await import('@/session/systemRecords/memory/memorySystemRecords');
      const synopsis = { v: 1 as const, seqTo: 10, updatedAtMs: 20, synopsis: 'Retained synopsis' };
      synopsisRecord = { id: 'synopsis', revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
        address: { owner: 'host', namespace: 'memory', kind: MEMORY_SYSTEM_RECORD_KINDS.synopsis,
          localId: buildMemorySynopsisSystemRecordLocalId(synopsis) },
        content: sealMemorySystemRecordPayload({ mode: 'e2ee', ctx: { encryptionKey: f.appStarted.dataKey!, encryptionVariant: 'dataKey' },
          kind: MEMORY_SYSTEM_RECORD_KINDS.synopsis, payload: synopsis }),
        createdAt: '2026-10-28T00:00:00.000Z', updatedAt: '2026-10-28T00:00:00.000Z' };
      const update = { v: 1, workerKind: 'session', workerId: sessionId, ownerState: 'settled', wake: 'finished',
        headline: 'Worker finished', result: 'Retained result', canInspect: true };
      const raw = { role: 'agent', content: { type: 'event', id: 'worker-update', data: { type: 'worker-update', update } } };
      f.home.state.messages.set(sessionId, [{ seq: 1, createdAt: 30, messageRole: 'event',
        content: { t: 'encrypted', c: encodeBase64(encrypt(f.appStarted.dataKey!, 'dataKey', raw)) } }]);
      const executor = createCliActionExecutor({ token, credentials: f.credentials, sessionId: 'cli-global', mode: 'plain', ctx: null });
      expect(await f.counted(() => executor.execute('session.activity.get', { sessionId, view: 'recap' },
        { surface: 'cli', bypassApprovals: true }))).toMatchObject({
        result: { ok: true, result: { status: 'ready', recap: source === 'synopsis' ? { source, text: 'Retained synopsis' } : { source, body: 'Retained result' } } },
        historyReads: 1,
      });
    });
  });

  it('resumes observation on unarchive for a link written before recovery-key replacement', async () => {
    await withTempDir('retained-passive-link-', async dir => {
      const f = await pairedTerminal(dir);
      const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
      const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
      const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
      const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
      const { resolveBuiltInContributions } = await import('@/plugins/projection/registry/resolveBuiltInContributions');
      const { resolveBackendEngineAdapterResolution } = await import('@/agent/runtime/registry/engineRegistry');
      const { startExternalSessionPassiveObservation } = await import('@/api/session/external/leases/startExternalSessionPassiveObservation');
      const pluginId = 'happier.agent.copilot';
      const agentId = 'copilot';
      const machineId = 'machine';
      const remoteSessionId = 'native';
      const requestedSource = { kind: 'copilotHome', homeDir: join(dir, '.copilot') } as const;
      const transcriptDir = join(requestedSource.homeDir, 'session-state', remoteSessionId);
      await mkdir(transcriptDir, { recursive: true });
      await writeFile(join(transcriptDir, 'events.jsonl'), await readFile(new URL(
        '../../../../../packages/plugins/copilot/src/agent/externalSessions/__fixtures__/copilot-v1-events.jsonl', import.meta.url,
      )));
      const runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController, happyHomeDir: dir,
        runtimeOptions: {
          contributes: createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds: [pluginId] })),
          pluginIds: [pluginId],
          scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
        },
      });
      onTestFinished(async () => { await runtime.dispose(); });
      const resolution = await resolveBackendEngineAdapterResolution(agentId, { runtimeRegistry: runtime.registry });
      const providerOps = resolution?.executionSurfaces.externalSession;
      if (!providerOps?.resolveLinkIdentity || !providerOps.listCandidates) throw new Error('Expected the Copilot reader');
      const listed = await providerOps.listCandidates({ source: requestedSource, includeTitles: false, limit: 10 });
      const candidate = listed.candidates.find(item => item.remoteSessionId === remoteSessionId);
      if (!candidate) throw new Error('Expected the recorded Copilot conversation');
      const { source, externalSessionMetadata } = await providerOps.resolveLinkIdentity({
        source: requestedSource, remoteSessionId, metadata: { linkData: candidate.linkData },
      });
      const id = 'archived-link';
      const row = storeRetainedOwnerRow(f, f.sharedRow(id, f.appStarted), {
        v: 1,
        nativeSession: { externalSessionV1: {
          v: 1, agentId, machineId, remoteSessionId, source, linkedAtMs: 1000,
          qualifiedIdentity: buildLinkedExternalSessionQualifiedIdentityV1({ agent: { pluginId, localId: agentId }, sourceKind: source.kind }),
          linkData: externalSessionMetadata?.linkData ?? candidate.linkData,
          followPolicyV1: { v: 1, policy: 'background_follow', updatedAtMs: 1500 },
        } },
      }, { archivedAt: 2000 });
      const reconcileLink = vi.fn(async () => {});
      const lifecycle = startExternalSessionPassiveObservation({
        machineId, startPaused: true, isRestoreEnabled: () => true, listCurrentLinks: async () => [],
        projection: { reconcileLink, clearPassiveDemand: async () => {}, removeLink: async () => {}, releaseLink: async () => {} },
      });
      try {
        await lifecycle.resume();
        await expect(lifecycle.reconcileSession(id)).resolves.toMatchObject({ status: 'settled' });
        expect(reconcileLink).not.toHaveBeenCalled();
        f.home.state.sessions.set(id, { ...row, archivedAt: null });
        await expect(lifecycle.reconcileSession(id)).resolves.toMatchObject({ status: 'settled' });
        expect(reconcileLink).toHaveBeenCalledWith(expect.objectContaining({ link: expect.objectContaining({ sessionId: id }) }));
      } finally {
        await lifecycle.dispose();
      }
    });
  });

  it.each([
    ['appStarted', ENCRYPTED_DATA_KEY_SELF_TAG], ['machineStarted', ENCRYPTED_DATA_KEY_OTHER_TAG],
  ] as const)('records the first direct share after recovery-key replacement (%s)', async (initiator, expectedEnvelopeTag) => {
    await withTempDir('retained-direct-share-', async dir => {
      const f = await pairedTerminal(dir);
      const { materializeSessionAccessGrantEnvelope } = await import('@/api/sessionAccessGrantEnvelopeHost');
      const key = f[initiator];
      const id = 'first-share';
      const recipient = 'first-recipient';
      storeRetainedOwnerRow(f, f.sharedRow(id, key), { v: 1, ...nameSessionInOwnerMetadataV1(id, key.dataKey!) });
      const input = { sessionId: id, subject: { kind: 'account', accountId: recipient }, accessLevel: 'view', canApprovePermissions: false };
      await expect(materializeSessionAccessGrantEnvelope({
        token, credentials: f.credentials, serverHttpBaseUrl: f.home.origin, input,
      })).resolves.toMatchObject({ retainedEnvelopeFallback: false });
      const written = f.home.state.sessions.get(id);
      if (typeof written?.metadata !== 'string') throw new Error('Expected the refreshed Session metadata ciphertext');
      expect(decrypt(key.dataKey!, 'dataKey', decodeBase64(written.metadata))).toMatchObject({
        teamShareStatementV1: { accountIds: [recipient] },
      });
      expect(f.home.state.sessionKeyRefreshes).toHaveLength(1);
      if (typeof written.dataEncryptionKey !== 'string') throw new Error('Expected the refreshed Session key envelope');
      expect(readEncryptedDataKeyEnvelopeV1Base64Tag(written.dataEncryptionKey)).toBe(expectedEnvelopeTag);
    });
  });

  it.each(['settings source', 'provider revision'] as const)('opens the retained Account %s with admitted history', async target => {
    await withTempDir('retained-account-catalog-', async dir => {
      const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
      const { sealProviderConnectionsContentV1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } =
        await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
      let providerRow: unknown;
      const f = await pairedTerminal(dir, undefined, app => {
        app.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async () => providerRow);
      });
      const { createCliProfileStoreForOperation } = await import('@/settings/profiles/profileStore');
      const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
      const { promoteSavedSecretWithProviderConnectionsCatalog } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
      const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
      const { AccountSettingsSchema } = await import('@happier-dev/protocol');
      const old = { material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(f.account.original) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: getRandomBytes };
      const raw = { retainedFixture: 'before replacement' };
      const scopeKey = resolveAccountSettingsScopeKey({ token: token });
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: f.credentials,
        serverHttpBaseUrl: f.home.origin, isCurrent: async () => true, snapshot: { source: 'network',
          settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0, loadedAtMs: 1, scopeKey,
          settingsSecretsReadKeys: [] } });
      if (target === 'settings source') {
        f.home.state.settings = { version: 1, content: { t: 'encrypted',
          c: sealAccountScopedBlobCiphertext({ ...old, kind: 'account_settings', payload: raw }) } };
        const store = createCliProfileStoreForOperation({ operationContext });
        await expect(store.readSourceSnapshot()).resolves.toMatchObject({ raw, version: 1 });
      } else {
        const catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
        providerRow = {
          status: 'present', revision: 2, content: sealProviderConnectionsContentV1({ ...old, mode: 'e2ee', catalog }),
        };
        await expect(promoteSavedSecretWithProviderConnectionsCatalog({ credentials: f.credentials, operationContext,
          preparedSavedSecret: { id: 'fixture', record: { id: 'fixture', name: 'Fixture', encryptedValue: { _isSecretValue: true, value: 'synthetic' }, kind: 'apiKey', createdAt: 1, updatedAt: 1 } },
          providerConnections: { expectedRevision: 1, catalog },
        })).resolves.toEqual({ status: 'conflict' });
      }
    });
  });

  it.each(['remote hosts', 'prompt folders', 'Provider connections'] as const)(
    'reads retained %s from Account Settings after recovery-key replacement', async target => {
      await withTempDir('retained-settings-catalog-', async dir => {
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { REMOTE_HOST_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/remoteHosts/remoteHostRecordV1');
        const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } =
          await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
        let remoteHostRow: unknown = { status: 'absent' };
        const f = await pairedTerminal(dir, undefined, app => {
          app.get(REMOTE_HOST_ROWS_ROUTE_V1, async () => remoteHostRow);
          app.post(REMOTE_HOST_ROWS_ROUTE_V1, async request => {
            const { mutation } = request.body as { mutation: { content: unknown } };
            remoteHostRow = { status: 'present', revision: 1, content: mutation.content };
            return { status: 'updated', revision: 1, cursor: 1 };
          });
          app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [] }));
          app.post(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({
            status: 'updated', rows: [{ key: 'folders', revision: 1, cursor: 1 }],
          }));
          app.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async () => ({ status: 'absent' }));
          app.post(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async () => ({ status: 'updated', revision: 1, cursor: 1 }));
        });
        const host = { id: 'retained-host', name: 'Retained host', createdAt: 1, updatedAt: 1,
          lastUsedAt: null, ssh: { target: 'user@example.test', authMode: 'agent' } };
        const folder = { id: 'retained-folder', name: 'Retained folder' };
        const connection = { v: 1, id: 'pc_retained', source: { kind: 'contribution', contributionKey: 'legacy.provider/source' },
          role: 'named', displayName: 'Retained Provider', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1 };
        const source = {
          'remote hosts': { remoteHostsV1: [host] },
          'prompt folders': { promptFoldersV1: { v: 1, folders: [folder] } },
          'Provider connections': { providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [connection], defaultsByAgentTargetKey: {} } },
        };
        f.home.state.settings = { version: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          kind: 'account_settings', payload: source[target], randomBytes: getRandomBytes,
          material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(f.account.original) },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        }) } };
        const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
        const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
        const { accountSettingsParse } = await import('@happier-dev/protocol/account/settings/accountSettings');
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: f.credentials,
          serverHttpBaseUrl: f.home.origin, isCurrent: async () => true, snapshot: { source: 'network',
            settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 0, loadedAtMs: 1,
            scopeKey: resolveAccountSettingsScopeKey(f.credentials), settingsSecretsReadKeys: [] } });
        if (target === 'remote hosts') {
          const { createCliRemoteHostStoreForOperation } = await import('@/settings/remoteHosts/remoteHostStore');
          await expect(createCliRemoteHostStoreForOperation({ operationContext }).readCatalogForOperation())
            .resolves.toMatchObject({ status: 'ready', hosts: [host] });
        } else if (target === 'prompt folders') {
          const { createCliPromptLibraryStore } = await import('@/settings/prompts/promptLibraryStore');
          const { readPromptLibraryCatalogRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
          const store = createCliPromptLibraryStore({ credentials: f.credentials, operationContext });
          const projection = await store.readCatalog(undefined, 'folders');
          expect(readPromptLibraryCatalogRecordV1({ ...projection, key: 'folders' }))
            .toMatchObject({ status: 'ready', record: { value: { folders: [folder] } } });
        } else {
          const { createCliProviderConnectionsStoreForOperation } = await import('@/providers/settings/catalogStore');
          await expect(createCliProviderConnectionsStoreForOperation({ operationContext }).readCatalog())
            .resolves.toMatchObject({ status: 'ready', catalog: { connections: [connection] } });
        }
      });
    });

  it('reads a retained Session Board without refreshing the stored Session key', async () => {
    await withTempDir('retained-session-board-', async dir => {
      const f = await pairedTerminal(dir, undefined, app => {
        app.addHook('onSend', async (request, _reply, payload) => {
          if (request.url !== '/v1/features' || typeof payload !== 'string') return payload;
          const response = JSON.parse(payload);
          const session = { ...response.capabilities.session, systemRecords: { protocolVersions: [1] } };
          return JSON.stringify({ ...response, capabilities: { ...response.capabilities, session } });
        });
      });
      f.home.state.features = { sessions: { enabled: true, board: { enabled: true } } };
      const { createSessionBoardActionDeps } = await import('@/session/board/sessionBoardActionDeps');
      const id = 'retained-board';
      const retained = storeRetainedOwnerRow(f, f.sharedRow(id, f.appStarted), { v: 1 });
      f.home.state.sessions.set(id, { ...retained, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
      const address = { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' };
      const layout = { v: 1, tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'retained-note', width: 'full' }] }] };
      f.home.state.sessionRecords.set(id, new Map([[address.localId, { id: 'layout-row', address,
        revision: 'ssr1.AAAAAWkAAAAB', createdAt: '2026-10-28T00:00:00.000Z', updatedAt: '2026-10-28T00:00:00.000Z',
        content: { t: 'encrypted', c: encodeBase64(encrypt(f.appStarted.dataKey!, 'dataKey', layout)) },
      }]]));
      const { sessionBoardAction } = createSessionBoardActionDeps({ credentials: f.credentials });
      const readBoard = () => sessionBoardAction!({ actionId: 'session.board.get', input: { sessionId: id, projection: 'count' },
        context: { surface: 'cli', authority: 'present_user' } });
      await expect(f.counted(readBoard)).resolves.toMatchObject({ result: { sessionId: id, count: 1 }, historyReads: 1 });
      f.home.state.sessions.set(id, createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(id),
        ...f.sharedRow(id, f.appStarted), encryptionMode: 'e2ee', share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'share' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) },
      }));
      await expect(f.counted(readBoard)).resolves.toMatchObject({
        result: { errorCode: 'encryption_material_unavailable' }, historyReads: 0,
      });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('checks the retained owner key digest before sharing with a current key envelope', async () => {
    await withTempDir('retained-owner-key-name-', async dir => {
      const f = await pairedTerminal(dir);
      const id = 'retained-owner-digest';
      storeRetainedOwnerRow(f, f.sharedRow(id, f.current), { v: 1, ...nameSessionInOwnerMetadataV1(id, f.appStarted.dataKey!) });
      const rejected = await f.openForReseal(f.home.state.sessions.get(id)!) === null;
      expect(rejected).toBe(true);
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('restores a kept native child for the owner with a refreshed sign-in', async () => {
    await withTempDir('retained-subagent-', async dir => {
      const f = await pairedTerminal(dir);
      f.storeRetainedMessage('retained', { content: { type: 'text', text: 'Original request' } });
      const { createServerPluginSubagentDurableCustody } = await import('@/session/subagents/serverPluginSubagentDurableCustody');
      const identity = { pluginId: 'acme.plugin', contributionId: 'assistant', parentSessionId: 'retained',
        sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'generation-1', installSource: 'npm' as const } };
      const makeCustody = (credentials: typeof f.credentials) =>
        createServerPluginSubagentDurableCustody({ credentials, identity, readCredentials: async () => credentials });
      const subagentId = `plugin-subagent-v1:sha256:${'a'.repeat(64)}`;
      const nativeChild = { vendorSessionId: 'retained-child', sidechainId: 'child-log' };
      await makeCustody({ token, encryption: { type: 'legacy', secret: f.account.original } }).mutate({
        scope: 'host', subagentId, operationId: 'record-child', status: 'running', nativeChild,
      });
      const row = f.home.state.sessions.get('retained')!;
      const { createSessionRuntimeManagedSubtreeRecordFixture } = await import('@/testkit/backends/sessionFixtures');
      const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'different-requester' })).toString('base64url')}.sig`;
      const { ownerMetadata: _ownerMetadata, viewer: _viewer, ...shared } = row;
      f.home.state.sessions.set('retained', { ...shared, ownerAccountId: accountId,
        share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: createSessionRuntimeManagedSubtreeRecordFixture({ id: 'retained' }).effectiveAccess });
      const { get: getForGuest } = makeCustody({ ...f.credentials, token: requesterToken });
      const owner = makeCustody(f.credentials);
      const { get: getForOwner } = owner;
      if (!getForGuest || !getForOwner) throw new Error('Expected custody lookups for the requester and owner');
      expect(await f.counted(() => getForGuest({ scope: 'host', subagentId })))
        .toMatchObject({ result: { thrown: 'encryption_material_unavailable' }, historyReads: 0 });
      expect(f.home.state.bearers.has(requesterToken)).toBe(true);
      f.home.state.sessions.set('retained', row);
      expect.soft(await f.counted(() => getForOwner({ scope: 'host', subagentId })))
        .toMatchObject({ result: { nativeChild }, historyReads: 1 });
      expect(await f.counted(() => owner.list({ scope: 'host', reconstruct: new Map() })))
        .toMatchObject({ result: [{ nativeChild }], historyReads: 1 });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  it('reads an older own Follow source without changing its stored key', async () => {
    await withTempDir('retained-follow-', async dir => {
      const f = await pairedTerminal(dir);
      f.storeRetainedMessage('retained', { content: { type: 'text', text: 'Retained source context' } });
      const { createSessionFollowSourceHydrator } = await import('@/agent/runtime/session/follow/sessionFollowSourceHydrator');
      const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      const read = (credentials: typeof f.credentials) => createSessionFollowSourceHydrator({
        credentials, session: { sessionId: 'destination', runSessionFollowSourceRequest: <T>(request: { request: () => T }) =>
          runWithServerHttpBaseUrl(f.home.origin, request.request) },
      })({
        signal: new AbortController().signal,
        observation: { relation: 'follower', sourceSessionId: 'retained', destinationSessionId: 'destination', policy: { preset: 'quiet' },
          delivered: { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null },
          observed: { transcriptSeq: 1, readyEventSeq: 0, agentStateVersion: 0, turn: null } },
      });
      const row = f.home.state.sessions.get('retained')!;
      const { createSessionRuntimeManagedSubtreeRecordFixture } = await import('@/testkit/backends/sessionFixtures');
      const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'different-requester' })).toString('base64url')}.sig`;
      const { ownerMetadata: _ownerMetadata, viewer: _viewer, ...shared } = row;
      f.home.state.sessions.set('retained', { ...shared, ownerAccountId: accountId,
        share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: createSessionRuntimeManagedSubtreeRecordFixture({ id: 'retained' }).effectiveAccess });
      const before = f.home.state.historyReads;
      expect((await read({ ...f.credentials, token: requesterToken }))?.recentMessages ?? []).toEqual([]);
      expect(f.home.state.historyReads).toBe(before);
      expect(f.home.state.bearers.has(requesterToken)).toBe(true);
      f.home.state.sessions.set('retained', row);
      expect.soft((await read(f.credentials))?.recentMessages).toMatchObject([{ text: 'Retained source context' }]);
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
      expect(f.home.state.sessions.get('retained')).toEqual(row);
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  it('uses the installed sign-in for an owner read and keeps writes and other requesters on current custody', async () => {
    await withTempDir('stored-session-reader-', async dir => {
      const f = await pairedTerminal(dir);
      const { openSessionForRead, openSessionEncryptionContextFromCredentials } = await import('../transport/encryption/sessionEncryptionContext');
      const { decodeStoredCredentials, encodeStoredCredentials } = await import('@/persistence');
      const rawSession = createSessionRecordFixture({ ...f.sharedRow('retained', f.appStarted), encryptionMode: 'e2ee', share: null });
      const read = (credentials = f.credentials, row = rawSession) => openSessionForRead({ credentials, rawSession: row, accountEncryptionMode: 'e2ee' });
      expect(await f.counted(() => read(f.credentials, { ...rawSession, dataEncryptionKey: f.current.dataEncryptionKey! })))
        .toMatchObject({ result: { keyCustody: 'current' }, historyReads: 0 });
      expect(await f.counted(() => openSessionForRead({ credentials: { token, encryption: null }, accountEncryptionMode: 'plain',
        rawSession: createSessionRecordFixture({ id: 'plain', encryptionMode: 'plain' }) })))
        .toMatchObject({ result: { crypto: { mode: 'plain' } }, historyReads: 0 });
      const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'different-requester' })).toString('base64url')}.sig`;
      for (const credentials of [{ ...f.credentials, token: requesterToken }, decodeStoredCredentials(encodeStoredCredentials(f.credentials))!]) {
        expect(await f.counted(() => read(credentials))).toMatchObject({ result: { crypto: null }, historyReads: 0 });
      }
      expect(await f.counted(() => openSessionEncryptionContextFromCredentials(f.credentials, rawSession)))
        .toMatchObject({ result: null, historyReads: 0 });
      expect(await f.counted(() => read())).toMatchObject({ result: { keyCustody: 'predecessor' }, historyReads: 1 });
      f.home.state.historyStatus = 503;
      expect(await f.counted(() => read())).toMatchObject({ result: { thrown: 'account_kv_unavailable' }, historyReads: 1 });
      f.home.state.historyStatus = 200;
      f.home.state.currentnessStatus = 503;
      expect(await f.counted(() => read())).toMatchObject({ result: { thrown: 'account_encryption_currentness_unavailable' }, historyReads: 0 });
      f.home.state.currentnessStatus = 200;
      f.home.state.phase = 'original';
      expect(await f.counted(() => read())).toMatchObject({ result: { crypto: null }, historyReads: 0 });
    });
  });

  it('keeps the installed sign-in on its own Home when an invocation selects another Home', async () => {
    await withTempDir('stored-home-reader-', async dir => {
      const f = await pairedTerminal(dir);
      const otherHomeId = 'srv_12345678901234567890123456789014';
      const account = await createTwiceReplacedRecoveryAccount({ homeId: otherHomeId, accountId, firstKeyByte: 21 });
      const other = await startReplacedRecoveryHome({ homeId: otherHomeId, accountId, account });
      onTestFinished(async () => { await other.close(); });
      const { configuration } = await import('@/configuration');
      const { readStoredCredentialsForServerId } = await import('@/persistence');
      const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      const { withStoredCredentialRecoveryHistory } = await import('@/api/client/storedCredentialRecoveryHistory');
      const { openSessionForRead } = await import('../transport/encryption/sessionEncryptionContext');
      const rawSession = createSessionRecordFixture({ ...f.sharedRow('retained', f.appStarted), encryptionMode: 'e2ee', share: null });
      const read = (credentials: typeof f.credentials) => openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
      const before = other.state.currentnessReads;
      await runWithServerHttpBaseUrl(other.origin, async () => {
        const credentials = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
        expect(await f.counted(() => read(credentials))).toMatchObject({ result: { crypto: null }, historyReads: 0 });
        expect(await f.counted(() => read(f.credentials))).toMatchObject({ result: { crypto: null }, historyReads: 0 });
      });
      expect(other.state.currentnessReads).toBe(before);
      await withStoredCredentialRecoveryHistory(f.credentials, async () => {
        expect(await f.counted(() => read(f.credentials))).toMatchObject({ result: { keyCustody: 'predecessor' }, historyReads: 1 });
        expect(await f.counted(() => runWithServerHttpBaseUrl(other.origin, () => read(f.credentials))))
          .toMatchObject({ result: { crypto: null }, historyReads: 0 });
      });
    });
  });

  it('checkpoints a newer Home legacy page from before recovery-key replacement after a version conflict', async () => {
    await withTempDir('retained-legacy-page-', async dir => {
      const { LEGACY_SESSION_STATE_KV_KEY } = await import('@happier-dev/protocol/account/accountJsonKv');
      const { SESSION_LEGACY_STATE_PATH_V1, SessionLegacyStateBackfillV1Schema } =
        await import('@happier-dev/protocol/sessions/metadata/sessionLegacyStateV1');
      const sessionId = 'retained-follow';
      const machineId = 'machine-1';
      const source = { kind: 'codexHome', home: 'user' } as const;
      const kv = new Map<string, { key: string; version: number; value: string }>();
      const pages: { cursor: string | null; historyReads: number }[] = [];
      const revisions: number[] = [];
      let signInHistoryReads = 0;
      const f = await pairedTerminal(dir, undefined, app => {
        app.get(SESSION_LEGACY_STATE_PATH_V1, request => {
          const cursor = (request.query as { cursor?: string }).cursor ?? null;
          pages.push({ cursor, historyReads: f.home.state.historyReads - signInHistoryReads });
          return cursor === null
            ? { sessionIds: [sessionId], nextCursor: sessionId, zzNewField: true }
            : { sessionIds: [], nextCursor: null, zzNewField: true };
        });
        app.post(`${SESSION_LEGACY_STATE_PATH_V1}/:sessionId`, (request, reply) => {
          const { observedMetadataVersion } = SessionLegacyStateBackfillV1Schema.parse(request.body);
          revisions.push(observedMetadataVersion);
          if (revisions.length === 1) {
            const row = f.home.state.sessions.get(sessionId)!;
            row.metadataVersion = observedMetadataVersion + 1;
            return reply.code(409).send();
          }
          return reply.code(204).send();
        });
        app.get('/v1/kv/' + LEGACY_SESSION_STATE_KV_KEY, (_request, reply) =>
          kv.get(LEGACY_SESSION_STATE_KV_KEY) ?? reply.code(404).send());
        app.get('/v1/kv', request => ({
          items: [...kv.values()].filter(row => row.key.startsWith((request.query as { prefix: string }).prefix)),
        }));
        app.post('/v1/kv', request => {
          const { mutations } = request.body as { mutations: { key: string; value: string; version: number }[] };
          return { success: true, results: mutations.map(({ key, value, version }) => {
            const next = { key, value, version: version + 1 };
            kv.set(key, next);
            return { key, version: next.version };
          }) };
        });
      });
      const { resolveExternalSessionsSourceKey, resolveExternalSessionsSourceKeysForPersistedTagLookup } =
        await import('@happier-dev/protocol');
      const { runExternalSessionIdentityBackfill } = await import('@/api/session/external/linking/externalSessionIdentityBackfill');
      const { createExternalSessionFollowInventory } = await import('@/api/session/external/backgroundFollow/externalSessionFollowInventory');
      const owner = createSessionOwnerMetadataV1({ metadata: {
        machineId, lastNotifiedManagerSessionId: 'old-manager',
        externalSessionV1: { v: 1, agentId: 'codex', machineId, remoteSessionId: 'native-follow', source,
          followPolicyV1: { v: 1, policy: 'background_follow', updatedAtMs: 10 } },
      } });
      if (!owner.ok) throw new Error('Expected owner metadata');
      const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: owner.ownerMetadata, randomBytes: getRandomBytes,
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(f.account.original) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
      f.home.state.sessions.set(sessionId, createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture(sessionId), ...f.sharedRow(sessionId, f.appStarted),
        ownerMetadata, encryptionMode: 'e2ee', metadataVersion: 4, share: null,
      }));
      const deps = {
        resolveSourceKeyOwner: async () => ({
          sourceKey: resolveExternalSessionsSourceKey(source),
          resolveSourceKey: resolveExternalSessionsSourceKey,
          resolvePersistedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup,
        }),
        resolveHostedIdentityTag: async () => null,
      };
      const run = (name: string) => {
        const followInventory = createExternalSessionFollowInventory(`${dir}/${name}.json`);
        return {
          result: runExternalSessionIdentityBackfill({ credentials: f.credentials, machineId, followInventory }, deps),
          followInventory,
        };
      };
      signInHistoryReads = f.home.state.historyReads;
      const first = run('initial');
      await expect(first.result).resolves.toMatchObject({ status: 'completed', rows: 1, claimed: 1 });
      expect(first.followInventory.capture().sessionIds).toEqual([sessionId]);
      expect(revisions).toEqual([4, 5]);
      expect(pages).toEqual([{ cursor: null, historyReads: 0 }, { cursor: sessionId, historyReads: 1 }]);
      expect(kv.get(LEGACY_SESSION_STATE_KV_KEY)?.version).toBe(1);

      const restarted = run('restarted');
      await expect(restarted.result).resolves.toMatchObject({ status: 'completed', rows: 0 });
      expect(restarted.followInventory.capture().sessionIds).toEqual([sessionId]);
      expect(pages.map(page => page.cursor)).toEqual([null, sessionId]);
      expect(revisions).toEqual([4, 5]);
    });
  });

  it('reads an excerpt of an older Session', async () => {
    await withTempDir('stored-memory-window-', async dir => {
      const f = await pairedTerminal(dir);
      f.storeRetainedMessage('retained', { content: { type: 'text', text: 'Recorded orchard notes' } });
      const { getMemoryWindow } = await import('@/daemon/memory/getMemoryWindow');
      expect(await getMemoryWindow({ credentials: f.credentials, sessionId: 'retained', seqFrom: 1, seqTo: 1, paddingMessages: 0 }))
        .toMatchObject({ snippets: [{ text: 'User: Recorded orchard notes' }] });
    });
  });

  it('prepares an import into an existing linked Session with the refreshed owner copy', async () => {
    await withTempDir('stored-historical-import-', async dir => {
      const f = await pairedTerminal(dir);
      const sessionId = 'import-target';
      f.storeRetainedMessage(sessionId, { content: { type: 'text', text: 'Original Session item' } });
      const rawSession = createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture(sessionId), ...f.sharedRow(sessionId, f.appStarted), encryptionMode: 'e2ee',
      });
      const { prepareExternalSessionHistoricalImportItem } = await import('@/api/session/external/import/importExternalSessionTranscript');
      const { openSessionEncryptionContextFromCredentials, openSessionMessageContent } = await import('../transport/encryption/sessionEncryptionContext');
      const text = 'A newly imported message';
      const result = await prepareExternalSessionHistoricalImportItem({
        item: { id: 'existing-native-turn', localId: 'native-turn', createdAtMs: 21, messageRole: 'user',
          raw: { role: 'user', content: { type: 'text', text } } },
        linked: { rawSession, metadata: { path: dir }, sessionPath: dir, agentId: 'opencode', machineId: 'machine-1',
          remoteSessionId: 'existing-native-session', linkGeneration: '1',
          source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096', directory: dir } },
        credentials: f.credentials, sessionId, workingDirectory: null, sourceReadRoots: [],
      });
      expect(f.home.state.sessionKeyRefreshes).toHaveLength(1);
      const dataEncryptionKey = f.home.state.sessions.get(sessionId)?.dataEncryptionKey;
      if (typeof dataEncryptionKey !== 'string') throw new Error('Expected the refreshed owner copy');
      const ctx = await openSessionEncryptionContextFromCredentials(f.credentials, { ...rawSession, dataEncryptionKey });
      if (!ctx || result.content.t !== 'encrypted') throw new Error('Expected the refreshed Session to open the imported item');
      expect(openSessionMessageContent({ mode: 'e2ee', ctx, content: result.content })).toMatchObject({ content: { text } });
    });
  });

  it('finds an older Session after the Memory worker indexes its transcript', async () => {
    await withTempDir('stored-memory-search-', async dir => {
      const f = await pairedTerminal(dir);
      f.storeRetainedMessage('retained', { content: { type: 'text', text: 'Recorded orchard notes' } });
      const { writeMemorySettingsToDisk } = await import('@/settings/memorySettings');
      const { startMemoryWorker } = await import('@/daemon/memory/memoryWorker');
      const { connectInProcessMemoryIndexer } = await import('@/daemon/memory/testkit/inProcessMemoryIndexer');
      const { searchTier2Memory } = await import('@/daemon/memory/searchMemory');
      const { decodeStoredCredentials, encodeStoredCredentials } = await import('@/persistence');
      await writeMemorySettingsToDisk({ v: 1, enabled: true, indexMode: 'deep', backfillPolicy: 'all_history',
        coveragePolicy: { type: 'full' }, deep: { minChunkMessages: 1 }, embeddings: { mode: 'disabled' } });
      const worker = await startMemoryWorker({ credentials: f.credentials, machineId: 'machine-1', deps: {
        connectIndexer: host => connectInProcessMemoryIndexer({ host, machineId: 'machine-1',
          credentials: decodeStoredCredentials(encodeStoredCredentials(f.credentials))! }),
      } });
      try {
        await worker.ensureUpToDate('retained');
        expect(await searchTier2Memory({ dbPath: worker.getDeepDbPath()!, previewChars: 240,
          query: { v: 1, query: 'orchard', scope: { type: 'global' }, mode: 'deep' } }))
          .toMatchObject({ ok: true, hits: [expect.objectContaining({ sessionId: 'retained' })] });
      } finally {
        await worker.stop();
      }
    });
  });

  it('replays a voice turn from an older Session', async () => {
    await withTempDir('stored-voice-replay-', async dir => {
      const f = await pairedTerminal(dir);
      f.storeRetainedMessage('retained', { content: { type: 'text', text: 'Recorded orchard notes' },
        meta: { happier: { kind: 'voice_agent_turn.v1', payload: { v: 1, epoch: 7, role: 'user', voiceAgentId: 'voice-1', ts: 1 } } } });
      const { hydrateVoiceReplayDialogFromTranscript } = await import('@/session/replay/hydrateVoiceReplayDialogFromTranscript');
      expect(await hydrateVoiceReplayDialogFromTranscript({ credentials: f.credentials, previousSessionId: 'retained', transcriptEpoch: 7, limit: 10, wantSynopsisText: false }))
        .toMatchObject({ historyIncomplete: false, dialog: [expect.objectContaining({ text: 'Recorded orchard notes' })] });
    });
  });

  it('prepares an older saved secret for a newly admitted Team member', async () => {
    await withTempDir('stored-secret-recipient-', async dir => {
      const f = await pairedTerminal(dir);
      const { default: axios } = await import('axios');
      const { createResourceDataKey, requireOwnAccountSealRecipient } = await import('@/api/encryption/resourceDataKey');
      const { createArtifactOwnerRecipientFixture } = await import('@/api/artifacts/accountArtifactStore.testkit');
      const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
      const { SavedSecretResourceEnvelopeRepairInputV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
      const { buildItemSharesKvKeyV1, createItemShareStoreV1 } = await import('@happier-dev/protocol/teams/itemShareRecordV1');
      const { createCliAccountKvJsonTransport } = await import('@/api/client/accountKvJsonTransport');
      const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
      const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
      const { repairSavedSecretResourceEnvelopesForOperation } = await import('@/settings/secrets/repairSavedSecretResourceEnvelopes');
      const { AccountSettingsSchema } = await import('@happier-dev/protocol/account/settings/accountSettings');
      const { computeContentPublicKeyFingerprint } = await import('@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint');
      const { default: nacl } = await import('tweetnacl');
      const resourceId = 'older-secret';
      const recipientId = 'new-team-member';
      const teamId = 'secret-team';
      const original = { token, encryption: { type: 'legacy' as const, secret: f.account.original } };
      const key = await createResourceDataKey({ credentials: original, mode: 'e2ee', purpose: 'saved-secret',
        accountRecipient: await requireOwnAccountSealRecipient({ credentials: original, homeId, accountId,
          signedXWingRecipient: f.account.originalCurrentness.signedXWingRecipient }) });
      if (key.mode !== 'e2ee') throw new Error('Expected an encrypted saved secret');
      const publicKey = nacl.box.keyPair().publicKey;
      const recipient = { account: { kind: 'account', accountId: recipientId, firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey), contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
        envelopeStatus: 'missing', ...await createArtifactOwnerRecipientFixture({ homeId, accountId: recipientId, accountSecret: new Uint8Array(32).fill(17) }) };
      const resource = { resourceId, encryptionMode: 'e2ee', recipientEnvelope: { encryptedDataKey: key.dataEncryptionKey,
        recipientContentPublicKeyFingerprint: key.recipientFingerprint! },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: key.dataKey,
          content: { v: 1, name: 'Key', kind: 'token', value: 'fixture-value' }, randomBytes: getRandomBytes }),
        entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
          name: 'Key', kind: 'token', revision: 4, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
      const keyName = buildItemSharesKvKeyV1('saved_secret');
      let share: unknown;
      const delivered: string[] = [];
      const get = axios.get.bind(axios);
      const post = axios.post.bind(axios);
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [resource] } };
        if (path === '/v1/account/saved-secrets/resources/envelope-census') return { status: 200, data: { resourceId, revision: 4, nextCursor: null, recipients: [recipient] } };
        if (path === `/v1/kv/${encodeURIComponent(keyName)}` && share) return { status: 200, data: share };
        return await get(url, config);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, data, config) => {
        const path = new URL(url).pathname;
        if (path === '/v1/kv') {
          const { key, value } = (data as { mutations: [{ key: string; value: string }] }).mutations[0];
          share = { key, value, version: 1 };
          return { status: 200, data: { success: true, results: [{ key, version: 1 }] } };
        }
        if (path === '/v1/account/saved-secrets/resources/envelopes/repair') {
          delivered.push(...SavedSecretResourceEnvelopeRepairInputV1Schema.parse(data).keyEnvelopes.map(envelope => envelope.recipientAccountId));
          return { status: 200, data: { resourceId, revision: 4 } };
        }
        return await post(url, data, config);
      });
      const credentials = f.credentials;
      const serverBaseUrl = f.home.origin;
      await createItemShareStoreV1('saved_secret', createCliAccountKvJsonTransport({ credentials, key: keyName, serverBaseUrl,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) }))
        .set([{ id: resourceId, audience: { accountIds: [], teamIds: [teamId], groupIds: [] } }]);
      const expectedScopeKey = resolveAccountSettingsScopeKey({ token: token });
      const readContext = (serverHttpBaseUrl: string) => createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
        isCurrent: async () => true, snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
          loadedAtMs: 1, scopeKey: expectedScopeKey, settingsSecretsReadKeys: [], savedSecretResources: [] } });
      const { hydrateSavedSecretCatalog } = await import('@/settings/secrets/savedSecretCatalogRead');
      const otherHome = await f.counted(() => hydrateSavedSecretCatalog({ token, operationContext: readContext('http://127.0.0.1:1') }));
      expect(otherHome).toMatchObject({ result: { resources: [{ resourceId }] }, historyReads: 0 });
      expect(otherHome).not.toHaveProperty(['result', 'resources', '0', 'resourceDataKey']);
      expect(await repairSavedSecretResourceEnvelopesForOperation({ credentials, expectedScopeKey, resourceId, expectedRevision: 4,
        assertCurrent: async () => {}, operationContext: readContext(serverBaseUrl) })).toEqual({});
      expect(delivered).toEqual([recipientId]);
    });
  });

  it('reopens the indexed native conversation from before recovery-key replacement without listing Sessions', async () => {
    await withTempDir('retained-native-reopen-', async dir => {
      const f = await pairedTerminal(dir);
      const { ensureExternalSessionLink } = await import('@/api/session/external/linking/ensureExternalSessionLink');
      const { resolveExternalSessionTagLookupCandidates } = await import('@/api/session/external/linking/externalSessionTagLookupCandidates');
      const { resolveExternalSessionsSourceKey, resolveExternalSessionsSourceKeysForPersistedTagLookup } =
        await import('@happier-dev/protocol');
      const source = { kind: 'codexHome', home: 'user' } as const;
      const link = { v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'native-linked', source, linkedAtMs: 10 } as const;
      const params = { ...link, credentials: f.credentials };
      const sourceKey = resolveExternalSessionsSourceKey(source);
      const { tag } = resolveExternalSessionTagLookupCandidates({
        ...link, sourceKey, releasedPersistedSource: source, releasedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup(source),
      })[0];
      const put = (id: string, tags: { tag: string; externalIdentityTag?: string }) => {
        const owner = createSessionOwnerMetadataV1({ metadata: { machineId: link.machineId, externalSessionV1: link } });
        if (!owner.ok) throw new Error('Expected owner metadata');
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: owner.ownerMetadata, randomBytes: getRandomBytes,
          material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(f.account.original) },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
        f.home.state.sessions.set(id, { ...createCurrentSessionProjectionRecordFixture({
          ...createSessionNotificationContextFixture(id), ...f.sharedRow(id, f.machineStarted),
          ownerMetadata, encryptionMode: 'e2ee', share: null,
        }), ...tags });
      };
      put('linked-session', { tag: 'original-instance-tag', externalIdentityTag: tag });
      const deps = {
        resolveExternalSessionProviderOps: async () => null,
        resolveCurrentAgent: async () => ({
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceKinds: ['codexHome'],
        } as const),
        resolveSourceKeyOwner: async () => ({
          sourceKey,
          resolveSourceKey: resolveExternalSessionsSourceKey,
          resolvePersistedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup,
        }),
      };
      expect(await f.counted(() => ensureExternalSessionLink(params, deps)))
        .toMatchObject({ result: { sessionId: 'linked-session', created: false, tag }, historyReads: 1 });
      const { historyReads } = f.home.state;

      put('conflicting-session', { tag });
      await expect(ensureExternalSessionLink(params, deps)).rejects.toMatchObject({ code: 'conflict' });
      expect(f.home.state.historyReads).toBe(historyReads);
      expect(f.home.state.sessionListReads).toBe(0);
      expect(f.home.state.createdSessions).toEqual([]);
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it.each(['installed sign-in', 'sealed App sign-in'] as const)(
    'replays a Workflow attached to a Session from before recovery-key replacement with the %s', async signIn => {
    await withTempDir('rotated-workflow-replay-', async dir => {
      const { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } =
        await import('@happier-dev/protocol/actions/externalActionApi');
      const { WORKFLOW_RUN_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
      const f = await pairedTerminal(dir, undefined, app => {
        app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(WORKFLOW_RUN_START_ACTION_ID_V1), async () => ({ ok: true }));
      });
      const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
      const channel = await createRequesterCurrentnessSocketHarness();
      onTestFinished(() => channel.close());
      const { configuration } = await import('@/configuration');
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const { readOwnInstallationRecipient } = await import('@/daemon/externalActions/openInstalledControllerCodec');
      const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
      const { sealExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
      const installation = await readOrCreateInstallationIdentity();
      const purpose = { kind: 'external_action' as const };
      const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'browser',
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.sig`;
      const { prepareRequesterAccountActionContext, readRequesterAccountActionContext } =
        await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
      const { createWorkflowMaterializationHostV1 } = await import('@/session/actions/workflowMaterializationHost');
      const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol');
      const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');
      const { prepareDaemonBootstrapContext } = await import('@/daemon/startup/prepareDaemonBootstrapContext');
      const daemonLockHandle = await acquireDaemonLock();
      if (!daemonLockHandle) throw new Error('Missing fixture daemon lock');
      onTestFinished(() => releaseDaemonLock(daemonLockHandle));
      const bootstrap = await prepareDaemonBootstrapContext({
        daemonLockHandle, persistedCredentials: f.credentials,
        initialMachineMetadata: { host: 'fixture', platform: 'linux', happyCliVersion: '0.0.0',
          homeDir: dir, happyHomeDir: dir, happyLibDir: dir },
      });
      await bootstrap.approvalRecovery;
      const sessionId = 'c123456789012345678901234';
      const { machineId } = bootstrap;
      storeRetainedOwnerRow(f, f.sharedRow(sessionId, f.machineStarted), { v: 1, workspace: { machineId, path: '/work' } });
      const host = (credentials: typeof f.credentials) => createWorkflowMaterializationHostV1({
        credentials, serverId: homeId, serverHttpBaseUrl: f.home.origin,
        readWorkflowDefinition: async () => null, readLaunchProfile: async () => null,
        readRoleSelection: async () => ({}), callMachineAction: async () => null,
      });
      const target = { machineId, directory: '/work' };
      const request = {
        definition: { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'reply',
          document: { text: 'Reply', references: [], attachments: [] }, execution: { conversation: { kind: 'origin_session' } } }] },
        context: { source: { kind: 'inline' as const }, inputs: {}, machineId, executionTarget: { kind: 'session' as const },
          workspaceTarget: { project: { ...target, checkoutRootPath: target.directory } },
          origin: { kind: 'direct' as const, originSessionId: sessionId }, authorization: { principal: { kind: 'host' as const } } },
        admission: { kind: 'user' as const },
      };
      f.home.state.phase = 'original';
      const original = await materializeWorkflowAcceptedSnapshotV1({
        ...request, ...await host({ token, encryption: { type: 'legacy', secret: f.account.original } })(target),
      });
      if (!original.ok) throw new Error(JSON.stringify(original.error));
      f.home.state.phase = 'replaced';
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'workflow-replay-root', binding: {
        accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'e2ee', serverIdentityId: homeId, machineId, installationId: installation.installationId,
        actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'workflow-replay', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId },
      } });
      const sealed = signIn === 'sealed App sign-in';
      const carried = sealed ? sealExternalActionRequesterAccountContextV1({ authorization, purpose,
        credentials: { token: requesterToken }, accountProofKeys: resolveAccountProofKeys(bootstrap.credentials),
        ...await readOwnInstallationRecipient(installation), randomBytes: getRandomBytes,
      }) : authorization;
      const prepared = await prepareRequesterAccountActionContext({
        authorization: carried, purpose, machineId, installationId: installation.installationId,
        installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: f.home.origin,
        ownCredentials: bootstrap.credentials, resolveAuthenticatedOwnAccountId: async () => accountId,
        isCurrent: async () => true, isCustodyCurrent: async () => true,
        createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
      });
      if (!prepared) throw new Error('Requester admission failed before replay');
      try {
        const requester = readRequesterAccountActionContext(prepared.authorization);
        if (!requester) throw new Error('Requester credentials unavailable before replay');
        expect(requester.credentials.token).toBe(sealed ? requesterToken : token);
        const reopened = await host(requester.credentials)(target);
        expect(await f.counted(() => materializeWorkflowAcceptedSnapshotV1({
          ...request, ...reopened, replay: { snapshot: original.snapshot },
        }))).toMatchObject({ result: { ok: true }, historyReads: 1 });
      } finally {
        await prepared.dispose();
      }
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('reads retained App and Machine Sessions through the recovery history without changing them', async () => {
    await withTempDir('rotated-session-read-', async dir => {
      const f = await pairedTerminal(dir);

      // A current Session opens on current custody: one currentness read and no history read.
      expect(await f.counted(() => f.resolve('current', f.current.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.current.dataKey } }, currentnessReads: 1, historyReads: 0 });

      // A reader opens both retained Sessions from the signed history, on the currentness it already admitted.
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.appStarted.dataKey } }, currentnessReads: 1, historyReads: 1 });
      expect(await f.counted(() => f.resolve('machine-started', f.machineStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.machineStarted.dataKey } }, currentnessReads: 1, historyReads: 1 });

      // A sign-in the history owner lends no history (an API token) reads none and keeps the typed refusal.
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read',
        { credentialProvenance: 'api_token' }))).toMatchObject({
        result: { ok: false, code: 'encryption_material_unavailable' }, currentnessReads: 1, historyReads: 0 });

      // A history read the Home fails is reported as an unreachable Home and opens nothing.
      f.home.state.historyStatus = 503;
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { thrown: 'server_unreachable' }, currentnessReads: 1, historyReads: 1 });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('shows the parent of a fork made on this computer, whose owner details are from before the replacements', async () => {
    await withTempDir('rotated-session-fork-', async dir => {
      const f = await pairedTerminal(dir);
      const { getSessionTranscript } = await import('./getSessionTranscript');
      const { writeAccountE2eeCustodyForServerId, readStoredCredentialsForServerId } = await import('@/persistence');
      const { configuration } = await import('@/configuration');
      const ownerDetails = (metadata: Parameters<typeof createSessionOwnerMetadataV1>[0]['metadata']) => {
        const created = createSessionOwnerMetadataV1({ metadata });
        if (!created.ok) throw new Error('Expected owner metadata');
        return created.ownerMetadata;
      };
      const sealOwner = (metadata: Parameters<typeof ownerDetails>[0], contentRoot = deriveAccountContentRootV2(f.account.original)) => {
        return sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: ownerDetails(metadata), randomBytes: getRandomBytes,
          material: { type: 'contentRoot', contentRoot },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
      };
      const place = { path: '/work', host: 'computer', machineId: 'machine-1' };
      const forked = { ...place, forkV1: { v: 1 as const, parentSessionId: 'parent', parentCutoffSeqInclusive: 1, createdAtMs: 1,
        strategy: 'transcript_replay' as const } };
      const message = (text: string) => ({ role: 'user', content: { type: 'text', text } });
      f.home.state.sessions.set('parent', createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('parent'), ...f.sharedRow('parent', f.appStarted), encryptionMode: 'e2ee',
        ownerMetadata: sealOwner(place) }));
      f.home.state.messages.set('parent', [{ seq: 1, createdAt: 1, messageRole: 'user', content: { t: 'encrypted',
        c: encodeBase64(encrypt(f.appStarted.dataKey!, 'dataKey', message('in the parent'))) } }]);
      f.home.state.sessions.set('fork', createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('fork'), encryptionMode: 'plain', metadataLayoutVersion: 1,
        metadata: JSON.stringify({ v: 1 }), ownerMetadata: sealOwner(forked) }));
      f.home.state.messages.set('fork', [{ seq: 1, createdAt: 2, messageRole: 'user', content: { t: 'plain', v: message('in the fork') } }]);
      const read = async (credentials: typeof f.credentials) => {
        const { result, historyReads } = await f.counted(() => getSessionTranscript({ credentials, idOrPrefix: 'fork',
          includeInheritedHistory: true, includeRaw: true }));
        if (!(result as { ok?: boolean }).ok) throw new Error(`Expected a transcript: ${JSON.stringify(result)}`);
        const { ok, items, diagnostics } = result as Extract<Awaited<ReturnType<typeof getSessionTranscript>>, { ok: true; diagnostics: unknown }>;
        return { ok, texts: (items as readonly { raw?: { content?: { text?: string } } }[]).map(item => item.raw?.content?.text),
          incomplete: diagnostics.inheritedHistoryIncomplete, historyReads };
      };
      const whole = { ok: true, texts: ['in the parent', 'in the fork'], incomplete: undefined };
      const encrypted = await read(f.credentials);
      expect(encrypted).toMatchObject(whole);
      expect.soft(encrypted.historyReads).toBe(1);

      const { handleSessionCommand } = await import('@/cli/commands/session');
      const readCredentialsFn = async () => ({ token: f.credentials.token, encryption: null });
      const plainOutput = captureConsoleText();
      try {
        await handleSessionCommand(['history', 'fork'], { readCredentialsFn });
        expect(plainOutput.text()).toContain('in the fork');
        expect.soft(plainOutput.text()).toMatch(/earlier messages.*could not be read/i);
      } finally {
        plainOutput.restore();
      }

      f.home.state.sessions.set('ordinary', createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture('ordinary'), encryptionMode: 'plain',
        metadata: JSON.stringify(place),
      }));
      f.home.state.messages.set('ordinary', [{ seq: 1, createdAt: 2, messageRole: 'user',
        content: { t: 'plain', v: message('ordinary message') } }]);
      for (const [id, text, incomplete] of [['fork', 'in the fork', true], ['ordinary', 'ordinary message', undefined]] as const) {
        const output = captureConsoleJsonOutput<{ ok: boolean; error?: { code: string }; data: { messages: { text: string }[]; inheritedHistoryIncomplete?: boolean } }>();
        try {
          const { historyReads } = await f.counted(() => handleSessionCommand(['history', id, '--json'], { readCredentialsFn }));
          expect(historyReads).toBe(0);
          const result = output.json();
          expect(result.ok, `history for ${id}: ${result.error?.code ?? ''}`).toBe(true);
          expect(result.data.messages.map(message => message.text)).toEqual([text]);
          expect.soft(result.data.inheritedHistoryIncomplete).toBe(incomplete);
        } finally {
          output.restore();
        }
      }

      // The Account then moved to unencrypted, which rewrites its owner details but no Session key. It kept its keys here:
      // older content still opens, for reading only.
      for (const [id, metadata] of [['parent', place], ['fork', forked]] as const) {
        f.home.state.sessions.set(id, { ...f.home.state.sessions.get(id)!, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerDetails(metadata)) });
      }
      expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, token, 'historical')).toBe(true);
      f.home.state.mode = 'plain';
      const kept = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
      expect(await read(kept)).toMatchObject({ ...whole, historyReads: 1 });

      f.home.state.mode = 'e2ee';
      f.home.state.sessions.set('fork', { ...f.home.state.sessions.get('fork')!, ownerMetadata: sealOwner(forked, f.account.contentRoot) });
      f.home.state.sessions.set('parent', { ...f.home.state.sessions.get('parent')!, ...f.sharedRow('parent', f.current),
        ownerMetadata: sealOwner(place, f.account.contentRoot) });
      f.home.state.messages.set('parent', [{ seq: 1, createdAt: 1, messageRole: 'user', content: { t: 'encrypted',
        c: encodeBase64(encrypt(f.current.dataKey!, 'dataKey', message('in the parent'))) } }]);
      expect(await read(f.credentials)).toMatchObject({ ...whole, historyReads: 0 });
      f.home.state.mode = 'plain';
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read', kept))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.appStarted.dataKey } }, historyReads: 1 });
      expect(await f.counted(() => f.resolve('current', f.current.dataEncryptionKey!, 'read', kept))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.current.dataKey } }, historyReads: 0 });
    });
  });

  it('resolves and reads a shared Session in the signed-in terminal after recovery-key replacement', async () => {
    await withTempDir('rotated-shared-transcript-', async dir => {
      const f = await pairedTerminal(dir);
      const { configuration } = await import('@/configuration');
      const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
      const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
      const { accountSettingsParse } = await import('@happier-dev/protocol/account/settings/accountSettings');
      const sessionId = '98bda4ef-7021-44b1-81d4-c5e042fd26c4';
      const message = { role: 'user', content: { type: 'text', text: 'Before replacement' } };
      f.home.state.sessions.set(sessionId, createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture(sessionId), ...f.sharedRow(sessionId, f.machineStarted),
        encryptionMode: 'e2ee', share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: { v: 1, level: 'view', sources: [],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) },
      }));
      f.home.state.messages.set(sessionId, [{ seq: 1, createdAt: 1, messageRole: 'user', content: { t: 'encrypted',
        c: encodeBase64(encrypt(f.machineStarted.dataKey!, 'dataKey', message)) } }]);
      const executor = createCliActionExecutorFromCredentials({
        credentials: f.credentials, serverId: configuration.activeServerId, serverApiUrl: f.home.origin,
        externalActionClient: true, serverIdentityId: homeId,
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      });

      expect(await executor.resolveSessionTarget(sessionId)).toEqual({ ok: true, sessionId });
      await expect(executor.execute('session.transcript.get', { sessionId, includeRaw: true },
        { surface: 'cli', authority: 'present_user', defaultSessionId: sessionId,
          presentUserConfirmation: { actionId: 'session.transcript.get' } })).resolves.toMatchObject({
        ok: true, result: { items: [{ raw: message }] },
      });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('opens the admitted editor key when sending to a shared Session after recovery-key replacement', async () => {
    await withTempDir('rotated-shared-send-', async dir => {
      const sessionId = '98bda4ef-7021-44b1-81d4-c5e042fd26c4';
      const stored: string[] = [];
      const f = await pairedTerminal(dir, undefined, app => {
        app.post(`/v2/sessions/${sessionId}/pending`, async request => {
          stored.push((request.body as { ciphertext: string }).ciphertext);
          return { didWrite: true, terminal: false, suppressed: false };
        });
      });
      const { sendSessionMessage } = await import('./sendSessionMessage');
      const { buildTrustedHostSessionInputAdmissionV1 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features');
      const { decryptSessionPayload } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const send = async (accessLevel: 'edit' | 'view') => {
        f.home.state.sessions.set(sessionId, createCurrentSessionProjectionRecordFixture({
          ...createSessionNotificationContextFixture(sessionId), ...f.sharedRow(sessionId, f.machineStarted),
          active: true, encryptionMode: 'e2ee', share: { accessLevel, canApprovePermissions: false },
          effectiveAccess: { v: 1, level: accessLevel, sources: [],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel, canApprovePermissions: false }] }) },
        }));
        return sendSessionMessage({
          credentials: f.credentials, idOrPrefix: sessionId, message: 'A new message',
          localId: 'rotated-shared-input', explicitMessageSend: true, executionAuthority: 'present_user',
          wait: false, timeoutMs: 1000, inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
          serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: homeId } } }) },
        });
      };
      expect(await send('view')).toMatchObject({ ok: false });
      expect(stored).toEqual([]);
      expect(await send('edit')).toMatchObject({ ok: true, admissionResult: { status: 'accepted' } });
      expect(stored).toHaveLength(1);
      expect(decryptSessionPayload({ ctx: { encryptionKey: f.machineStarted.dataKey!, encryptionVariant: 'dataKey' },
        ciphertextBase64: stored[0]! })).toMatchObject({ content: { type: 'text', text: 'A new message' } });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('opens an earlier Automation of an encrypted Session for review, once the Account stopped encrypting', async () => {
    await withTempDir('rotated-session-automation-', async dir => {
      // The 0.2 writer sealed this template to a recovery key of 32 times 7.
      const f = await pairedTerminal(dir, 7);
      const { writeAccountE2eeCustodyForServerId, readStoredCredentialsForServerId } = await import('@/persistence');
      const { configuration } = await import('@/configuration');
      expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, token, 'historical')).toBe(true);
      f.home.state.mode = 'plain';
      const credentials = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
      const { resolveAutomationTemplateRetainedSession } = await import('@/daemon/automation/automationRetainedSession');
      const review = async (key: typeof f.appStarted, signIn = credentials) => {
        f.home.state.sessions.set('session-old', createCurrentSessionProjectionRecordFixture({
          ...createSessionNotificationContextFixture('session-old'), ...f.sharedRow('session-old', key), encryptionMode: 'e2ee' }));
        const row = { id: 'earlier', name: 'Release review', description: null, enabled: false, targetType: 'existingSession' as const,
          existingSessionId: null, templateVersion: 1, templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
          workflowDefinitionId: null, scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1,
          assignments: [{ machineId: 'machine-1', enabled: true, priority: 0, updatedAt: 1 }],
          triggers: [{ id: AutomationTriggerIdSchema.parse('schedule'), kind: 'schedule' as const, enabled: true, revision: 1,
            schedule: { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null },
            createdAt: 1, updatedAt: 1, nextRunAt: 2, triggerDefinitionEnvelope: null }] };
        const unused = async () => { throw new Error('A review only reads'); };
        const host = createAccountWorkflowTriggerActions({ randomBytes: getRandomBytes, newId: () => 'unused', resolveWorkflow: unused,
          resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
          resolveRetainedSession: sessionId => resolveAutomationTemplateRetainedSession({ credentials: signIn, sessionId }),
          resolveSession: async () => ({ project: { machineId: 'machine-1', directory: '/repo' }, nativeGoalOwner: null,
            executionSelection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }),
          automations: { get: async () => row, list: async () => ({ automations: [row], nextCursor: null }),
            listDetails: async () => ({ automations: [row], nextCursor: null }), create: unused, delete: unused, reconcile: unused } });
        const { result, historyReads } = await f.counted(() => host.list({ automationId: row.id, review: true },
          { authority: 'present_user', actionCaller: { kind: 'host' } }));
        return { ...(result as { thrown?: unknown }), set: (result as Partial<Awaited<ReturnType<typeof host.list>>>).sets?.[0], historyReads };
      };
      expect(await review(f.appStarted)).toMatchObject({ set: { health: 'available', project: { directory: '/repo' } }, historyReads: 1 });
      expect(await review(f.machineStarted)).toMatchObject({ set: { health: 'available' }, historyReads: 1 });
      // Pairing may finish without the original key; one history request then opens the Session key and the template.
      if (credentials.encryption?.type !== 'rotatedContent') throw new Error('Expected the re-paired credential');
      const { legacyContentKey: _original, ...encryption } = credentials.encryption;
      expect(await review(f.appStarted, { ...credentials, encryption })).toMatchObject({ set: { health: 'available' }, historyReads: 1 });
      expect(f.home.state.sessionKeyRefreshes).toEqual([]);
    });
  });

  it('settles a lost Run in a Session from before recovery-key replacement', async () => {
    await withTempDir('retained-run-requests-', async dir => {
      const f = await pairedTerminal(dir);
      const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
      const { decodeBase64, decrypt } = await import('@/api/encryption');
      const { gcExecutionRunMarkers, reconcileRetainedExecutionRunRecord, retainExecutionRunState } = await import('@/daemon/executionRunRegistry');
      const sessionId = 'c111111111111111111111111';
      const runId = 'lost-run';
      const sibling = 'live-run';
      const requestId = (runId: string, providerRequestId: string) => buildRunScopedExecutionPermissionRequestId({
        runId, controllerOccurrenceId: 'original-controller', providerRequestId,
      });
      const approval = requestId(runId, 'approval');
      const question = requestId(runId, 'question');
      const liveApproval = requestId(sibling, 'approval');
      f.storeRetainedMessage(sessionId, { content: { type: 'text', text: 'Start the Run' } });
      const row = f.home.state.sessions.get(sessionId)!;
      row.agentState = encodeBase64(encrypt(f.appStarted.dataKey!, 'dataKey', { requests: {
        [approval]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 },
        [question]: { tool: 'AskUserQuestion', arguments: { questions: [] }, createdAt: 1 },
        [liveApproval]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 },
      } }));
      row.agentStateVersion = 0;
      const run = {
        runId, callId: 'call', sidechainId: 'side', sessionId, depth: 0,
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Delegate',
        permissionMode: 'default', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        status: 'running', startedAtMs: 1,
      } as const;
      await retainExecutionRunState(run);
      await retainExecutionRunState({ ...run, runId: sibling });
      await reconcileRetainedExecutionRunRecord(runId, { nowMs: 2, isPidAlive: () => false });
      await gcExecutionRunMarkers({
        nowMs: 3, terminalTtlMs: 100, isPidAlive: () => true, isPidSafeHappyProcess: () => true,
        sessionRequestCredentials: f.credentials,
      });
      const stored = f.home.state.sessions.get(sessionId)!;
      const settled = decrypt(f.appStarted.dataKey!, 'dataKey', decodeBase64(String(stored.agentState)));
      expect(settled).toMatchObject({
        completedRequests: { [approval]: { status: 'canceled' }, [question]: { status: 'canceled' } },
      });
      expect(settled.requests).toEqual({ [liveApproval]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 } });
    });
  });

  it('renames an older Session through the signed-in terminal metadata writer', async () => {
    await withTempDir('rotated-session-title-', async dir => {
      const f = await pairedTerminal(dir);
      const { setSessionTitle } = await import('./setSessionTitle');
      const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
      const { openSessionForRead } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const { readSessionTitleInMetadata } = await import('@happier-dev/protocol/sessions/metadata/sessionTitle');
      const currentId = 'c111111111111111111111111';
      const retainedId = 'c222222222222222222222222';
      const signedId = 'c333333333333333333333333';
      const writeTitle = (sessionId: string, title: string) => setSessionTitle({
        credentials: f.credentials, idOrPrefix: sessionId, title,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${f.credentials.token}` }),
      });
      const readTitle = async (sessionId: string) => {
        const rawSession = await fetchSessionById({ reason: 'manual-recovery', token: f.credentials.token, sessionId });
        const opened = await openSessionForRead({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: rawSession! });
        opened.crypto?.ctx?.encryptionKey.fill(0);
        return readSessionTitleInMetadata(opened.metadata);
      };
      for (const [id, key, contentRoot] of [
        [currentId, f.current, f.account.contentRoot],
        [retainedId, f.appStarted, deriveAccountContentRootV2(f.account.original)],
        [signedId, f.appStarted, deriveAccountContentRootV2(f.account.original)],
      ] as const) {
        const metadata = { path: '/work', host: 'computer', machineId: 'machine-1' };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Expected owner metadata');
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: owner.ownerMetadata, randomBytes: getRandomBytes,
          material: { type: 'contentRoot', contentRoot },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
        f.home.state.sessions.set(id, createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(id),
          ...f.sharedRow(id, key, { v: 1, summary: { text: 'Original title', updatedAt: 1 } }), ownerMetadata, encryptionMode: 'e2ee' }));
      }
      expect(await readTitle(currentId)).toBe('Original title');
      const currentWrite = await writeTitle(currentId, 'Current title');
      expect(currentWrite).not.toHaveProperty('code');
      expect(await readTitle(currentId)).toBe('Current title');
      const before = f.home.state.sessions.get(retainedId)!;
      const historyReads = f.home.state.historyReads;
      const retainedWrite = await writeTitle(retainedId, 'Updated title');
      expect(retainedWrite).not.toHaveProperty('code');
      const after = f.home.state.sessions.get(retainedId)!;
      expect(after.dataEncryptionKey).not.toBe(before.dataEncryptionKey);
      expect(f.home.state.historyReads - historyReads).toBe(1);
      expect(await readTitle(retainedId)).toBe('Updated title');
      expect(await writeTitle(retainedId, 'Updated again')).toMatchObject({ ok: true });
      expect(await readTitle(retainedId)).toBe('Updated again');
      expect(f.home.state.historyReads - historyReads).toBe(1);

      const { createCliActionDeps } = await import('@/session/actions/createCliActionDeps');
      const { default: axios } = await import('axios');
      const { installAxiosFastifyAdapter } = await import('@/testkit/http/axiosAdapter');
      onTestFinished(installAxiosFastifyAdapter({ app: f.home.app, origin: f.home.origin, restoreSignedRequests: true }));
      const { default: tweetnacl } = await import('tweetnacl');
      const { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } = await import('@happier-dev/protocol/actions/externalActionApi');
      const { verifyExternalActionMachineRequestV1 } = await import('@happier-dev/protocol/actions/externalActionMachineSignature');
      const keys = installationKeyPairFixture();
      const installationId = 'installation';
      const requestId = 'signed-title-request';
      const authorizationToken = 'terminal-action-proof';
      const target = { kind: 'session' as const, sessionId: signedId };
      const deps = createCliActionDeps({ credentials: f.credentials, token: f.credentials.token, sessionId: signedId,
        mode: 'plain', ctx: null, serverIdentityId: homeId, externalActionMachineInstallationId: installationId,
        externalActionMachineRequestPrivateKey: keys.secretKey });
      const signedTitle = (requesterId: string) => deps.sessionStateFieldSet!({
        sessionId: signedId, actionId: 'session.title.set', fieldId: 'display.title', value: 'Signed title',
        context: { surface: 'cli', authority: 'account_automation', externalActionExecutionAuthorization: {
          v: 1, token: authorizationToken, binding: { serverIdentityId: homeId, accountId: requesterId,
            custodianAccountId: accountId, authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
            machineId: 'machine-1', actionId: 'session.title.set', requestId, requestEnvelopeDigest: 'A'.repeat(43),
            target, installationId },
        } },
      });
      const signedHistoryReads = f.home.state.historyReads;
      expect(await signedTitle('another-requester')).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
      expect(f.home.state.historyReads).toBe(signedHistoryReads);
      expect(f.home.state.sessions.get(signedId)?.dataEncryptionKey).toBe(before.dataEncryptionKey);

      const patches = vi.spyOn(axios, 'patch');
      expect(await signedTitle(accountId)).toMatchObject({ ok: true, sessionId: signedId, title: 'Signed title' });
      expect(f.home.state.historyReads - signedHistoryReads).toBe(1);
      expect(f.home.state.sessionKeyRefreshes.at(-1)?.sessionId).toBe(signedId);
      expect(await readTitle(signedId)).toBe('Signed title');
      const [url, body, config] = patches.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/sessions/' + signedId).at(-1)!;
      expect(config?.headers?.Authorization).toBeUndefined();
      expect(verifyExternalActionMachineRequestV1({ authorizationToken, effectActionId: 'session.title.set', target,
        installationId, requestId, method: 'PATCH', path: new URL(String(url)).pathname, body,
        signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
    });
  });

  it('keeps who made a Session key when it reseals the key', async () => {
    await withTempDir('rotated-session-authorship-', async dir => {
      const f = await pairedTerminal(dir);
      const { openSessionForRead } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const reseal = async (id: string, key: typeof f.appStarted) => {
        const written = await f.resolve(id, key.dataEncryptionKey!, undefined, {}, f.sharedRow(id, key));
        if (!written.ok) throw new Error('Expected the Session key to reseal');
        expect(written.rawSession.dataEncryptionKey).not.toBe(key.dataEncryptionKey);
        return await openSessionForRead({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: written.rawSession });
      };
      expect(await reseal('app-started', f.appStarted)).toMatchObject({ keyCustody: 'current', keyAuthorship: 'account' });
      const sealedToTheAccount = await reseal('machine-started', f.machineStarted);
      expect(sealedToTheAccount.keyCustody).toBe('current');
      expect(sealedToTheAccount.keyAuthorship).toBeUndefined();
    });
  });

  it('reseals its own Session key once before a write, then writes on current custody', async () => {
    await withTempDir('rotated-session-write-', async dir => {
      const f = await pairedTerminal(dir);
      for (const [id, retained] of [['app-started', f.appStarted], ['machine-started', f.machineStarted]] as const) {
        const row = f.sharedRow(id, retained);
        const { result, historyReads } = await f.counted(() => f.resolve(id, retained.dataEncryptionKey!, undefined, {}, row));
        expect(result, id).toMatchObject({ ok: true });
        expect(historyReads, id).toBe(1);
        const refresh = f.home.state.sessionKeyRefreshes.at(-1);
        expect(refresh, id).toMatchObject({ sessionId: id, expectedOwnerDataEncryptionKey: retained.dataEncryptionKey,
          entries: [{ recipientAccountId: accountId, recipientContentPublicKeyFingerprint: expect.any(String) }] });
        const refreshed = refresh!.entries[0]!.encryptedDataKey;
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(refreshed), id)
          .toBe(id === 'app-started' ? ENCRYPTED_DATA_KEY_SELF_TAG : ENCRYPTED_DATA_KEY_OTHER_TAG);
        // The served row carries the new copy on, and the next write needs neither history nor another refresh.
        expect(result, id).toMatchObject({ rawSession: { dataEncryptionKey: refreshed } });
        expect(await f.counted(() => f.resolve(id, refreshed, undefined, {}, { ...row, dataEncryptionKey: refreshed })), id).toMatchObject({
          result: { ok: true, ctx: { encryptionKey: retained.dataKey } }, historyReads: 0 });
      }
      expect(f.home.state.sessionKeyRefreshes).toHaveLength(2);

      // Sharing seals this key to someone else, so it refreshes the owner's copy through the same step.
      const row = storeRetainedOwnerRow(f, f.sharedRow('to-share', f.appStarted), {
        v: 1, ...nameSessionInOwnerMetadataV1('to-share', f.appStarted.dataKey!) });
      await expect(f.openForReseal(row)).resolves.toMatchObject({ dataKey: f.appStarted.dataKey });
      expect(f.home.state.sessionKeyRefreshes.at(-1)).toMatchObject({ sessionId: 'to-share',
        expectedOwnerDataEncryptionKey: f.appStarted.dataEncryptionKey });
      await expect(f.openForReseal({ ...row, effectiveAccess: { level: 'admin' } })).resolves.toBeNull();
      expect(f.home.state.sessionKeyRefreshes).toHaveLength(3);

      // A Session from before layout 1 is proven by the folder and computer its metadata names.
      const released = { ...f.sharedRow('released', f.appStarted, { path: '/work', host: 'computer' }), metadataLayoutVersion: 0 };
      await expect(f.resolve('released', f.appStarted.dataEncryptionKey!, undefined, {}, released)).resolves.toMatchObject({
        ok: true, ctx: { encryptionKey: f.appStarted.dataKey } });
      expect(f.home.state.sessionKeyRefreshes).toHaveLength(4);

    });
  });

  it.each([
    ['recipient', { name: 'AccountEncryptionCurrentnessUnavailableError' }],
    ['copy', { code: 'ECONNABORTED' }],
  ] as const)('gives up on a Home that never answers the reseal of an own Session key (%s)', async (request, refusal) => {
    await withTempDir('rotated-session-unanswered-', async dir => {
      const f = await pairedTerminal(dir);
      env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
      f.home.state.unansweredReseal = request;
      await expect(f.resolve('unanswered', f.appStarted.dataEncryptionKey!, undefined, {}, f.sharedRow('unanswered', f.appStarted)))
        .rejects.toMatchObject(refusal);
    });
  });

  it('seals its own retired owner metadata again before a write, so the Session still names its computer', async () => {
    await withTempDir('rotated-session-owner-', async dir => {
      const f = await pairedTerminal(dir);
      const { hasRetiredSessionOwnerMetadata, tryDecryptSessionOwnerMetadataView } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const readOwner = (rawSession: object) => tryDecryptSessionOwnerMetadataView({ credentials: f.credentials,
        accountEncryptionMode: 'e2ee', rawSession });
      const created = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'computer', machineId: 'machine-1' } });
      if (!created.ok) throw new Error('Expected owner metadata');
      const sealRetired = (ownerMetadata: typeof created.ownerMetadata) => sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata,
        randomBytes: getRandomBytes, material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(f.account.original) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
      const row = (id: string) => ({ ...f.sharedRow(id, f.current), metadataVersion: 3, agentState: null, agentStateVersion: 2,
        ownerMetadata: sealRetired(created.ownerMetadata) });
      const send = (served: ReturnType<typeof row>, signIn: Partial<typeof f.credentials> = {}) => {
        f.home.state.sessions.set(served.id, createSessionRecordFixture({ ...served, encryptionMode: 'e2ee' }));
        return f.counted(() => f.resolve(served.id, served.dataEncryptionKey, undefined, signIn, served));
      };

      const retired = row('own');
      expect(readOwner(retired)).toBeNull();
      const { result, historyReads } = await send(retired);
      expect(historyReads).toBe(1);
      const { rawSession } = result as { rawSession: object };
      expect(readOwner(rawSession)).toMatchObject({ machineId: 'machine-1', path: '/work' });
      const stored = f.home.state.sessions.get('own')!;
      expect(rawSession).toMatchObject({ ownerMetadata: stored.ownerMetadata, metadataVersion: 4, agentStateVersion: 2 });
      expect(hasRetiredSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: stored })).toBe(false);

      // The next write needs no history, and a person's shared-in Session is never sealed by its reader.
      expect(await f.counted(() => f.resolve('own', retired.dataEncryptionKey, undefined, {}, rawSession))).toMatchObject({
        result: { ok: true }, historyReads: 0 });
      const guest = { ...row('guest'), effectiveAccess: { level: 'admin' } };
      expect(await send(guest)).toMatchObject({ result: { ok: true, rawSession: { ownerMetadata: guest.ownerMetadata } }, historyReads: 0 });

      // The App's request to this computer is bound to its Home and does the same; a Session's own process never reads the history.
      const home = { serverId: homeId, serverHttpBaseUrl: f.home.origin };
      const fromApp = await send(row('from-app'), { requesterSessionCredentialScope: home });
      expect(fromApp.historyReads).toBe(1);
      expect(readOwner((fromApp.result as { rawSession: object }).rawSession)).toMatchObject({ machineId: 'machine-1' });
      const fromProcess = row('from-process');
      expect(await send(fromProcess, { requesterSessionCredentialScope: { ...home, requesterSession: { sessionId: 'from-process',
        attribution: { accountId, serverId: homeId, machineId: 'machine-1', installationId: 'installation-1' } } } }))
        .toMatchObject({ result: { ok: true, rawSession: { ownerMetadata: fromProcess.ownerMetadata } }, historyReads: 0 });

      // Another client changed the Session first: its content comes back with its versions, so the next write keeps it.
      const raced = row('raced');
      f.home.state.onHistoryRead = () => {
        f.home.state.onHistoryRead = undefined;
        f.home.state.sessions.set('raced', createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('raced'), ...raced, encryptionMode: 'e2ee', metadataVersion: 5,
          metadata: f.sharedRow('raced', f.current, { v: 1, agentPresentation: { agentId: 'codex' } }).metadata, agentState: null, agentStateVersion: 3 }));
      };
      const { result: afterRace } = await send(raced);
      const theirs = f.home.state.sessions.get('raced')!;
      expect(theirs.metadata).not.toBe(raced.metadata);
      expect(afterRace).toMatchObject({ rawSession: { metadata: theirs.metadata, metadataVersion: 6, agentStateVersion: 3 } });

      // Details that name another Session stay as they are.
      const moved = { ...row('moved'), ownerMetadata: sealRetired({ ...created.ownerMetadata, sessionId: 'somewhere-else' }) };
      expect(await send(moved)).toMatchObject({ result: { ok: true, rawSession: { ownerMetadata: moved.ownerMetadata, metadataVersion: 3 } } });

      // A message waiting for a stopped Session starts it on the computer its details name.
      const { activatePendingInactiveSession } = await import('@/daemon/sessions/activatePendingInactiveSession');
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
      const shared = { v: 1 as const, agentPresentation: { agentId: 'codex' } };
      const ownerView = { v: 1 as const, workspace: { machineId: 'machine-1', path: '/work', flavor: 'codex' }, nativeSession: { codexSessionId: 'vendor-1',
        runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent: { backendMode: 'appServer', providerSessionId: 'vendor-1' } } } };
      const admittedTarget = { homeId, accountId, sessionId: 'waiting', machineId: 'machine-1',
        installationId: (await readOrCreateInstallationIdentity()).installationId };
      // The computer made this Session key, so the message carries the sender's Account proof.
      const message = withPendingSessionWakeProofV1({ role: 'user', content: { type: 'text', text: 'Continue.' }, meta: {} }, buildPendingSessionWakeBindingV1({
        target: admittedTarget, localId: 'message-1',
        launch: projectSessionWakeLaunchFromMetadata(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: ownerView })),
        sessionKey: f.machineStarted.dataKey!,
      }), resolveAccountProofKeys(f.credentials));
      f.home.state.pending.set('waiting', [{ localId: 'message-1', messageRole: 'user', status: 'queued',
        content: { t: 'encrypted', c: encodeBase64(encrypt(f.machineStarted.dataKey!, 'dataKey', message)) } }]);
      f.home.state.sessions.set('waiting', { ...createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('waiting'), ...row('waiting'), ...f.sharedRow('waiting', f.machineStarted, shared),
        ownerMetadata: sealRetired(ownerView), encryptionMode: 'e2ee', pendingCount: 1, pendingVersion: 1 }),
        pendingActivationAuthorization: { requestId: 'message-1', requestedAt: 1, status: 'waiting', admittedTarget } });
      const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
      const spawnSessionForInternalResume = vi.fn(async () => {
        const stored = await fetchSessionById({ reason: 'manual-recovery', token, sessionId: 'waiting' });
        expect(stored?.ownerMetadata).toBeDefined();
        expect(hasRetiredSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: stored! })).toBe(false);
        return { type: 'success' as const, sessionId: 'waiting' };
      });
      await expect(activatePendingInactiveSession({ credentials: f.credentials, machineId: 'machine-1', sessionId: 'waiting',
        requestId: 'message-1', pendingVersion: 1, spawnSessionForInternalResume,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine-1' }) })).resolves.toEqual({ status: 'activated' });
      expect(spawnSessionForInternalResume).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-1', directory: '/work' }), expect.anything());

      const { prepareUnattendedOwnSessionStart } = await import('@/daemon/sessions/ownSessionWakeEvidence');
      const { buildInactiveSessionResumeSpawnOptions } = await import('@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions');
      const unattended = createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('unattended'),
        ...row('unattended'), ...f.sharedRow('unattended', f.appStarted, shared),
        ownerMetadata: sealRetired({ ...ownerView, sessionId: 'unattended' }), encryptionMode: 'e2ee' });
      f.home.state.sessions.set('unattended', unattended);
      await expect(prepareUnattendedOwnSessionStart({ credentials: f.credentials, sessionId: unattended.id, rawSession: unattended,
        accountEncryptionMode: 'e2ee', buildOptions: source => buildInactiveSessionResumeSpawnOptions({
          sessionId: unattended.id, rawSession: unattended, metadata: source.metadata,
        }) })).resolves.toMatchObject({ admitted: true, options: { directory: '/work' } });
      const storedUnattended = f.home.state.sessions.get('unattended')!;
      expect(storedUnattended.ownerMetadata).toBeDefined();
      expect(hasRetiredSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: storedUnattended })).toBe(false);

      // A Home that can't answer the history doesn't stop a write that only needs the Session key.
      f.home.state.historyStatus = 503;
      expect(await send(row('later'))).toMatchObject({ result: { ok: true, ctx: { encryptionKey: f.current.dataKey } }, historyReads: 1 });
    });
  });

  it('starts a Session with a waiting message after refreshing its older layout-zero key', async () => {
    await withTempDir('rotated-pending-key-', async dir => {
      const f = await pairedTerminal(dir);
      const { activatePendingInactiveSession } = await import('@/daemon/sessions/activatePendingInactiveSession');
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
      const { openSessionEncryptionContextFromCredentials } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
      const sessionId = 'waiting-layout-zero';
      const machineId = 'machine-1';
      const requestId = 'message-1';
      const admittedTarget = { homeId, accountId, sessionId, machineId,
        installationId: (await readOrCreateInstallationIdentity()).installationId };
      const metadata = { machineId, path: '/work', host: 'computer', flavor: 'codex', codexSessionId: 'vendor-1' };
      const message = withPendingSessionWakeProofV1({ role: 'user', content: { type: 'text', text: 'Continue.' }, meta: {} }, buildPendingSessionWakeBindingV1({
        target: admittedTarget, localId: requestId, launch: projectSessionWakeLaunchFromMetadata(metadata),
        sessionKey: f.machineStarted.dataKey!,
      }), resolveAccountProofKeys(f.credentials));
      f.home.state.pending.set(sessionId, [{ localId: requestId, messageRole: 'user', status: 'queued',
        content: { t: 'encrypted', c: encodeBase64(encrypt(f.machineStarted.dataKey!, 'dataKey', message)) } }]);
      f.home.state.sessions.set(sessionId, { ...createSessionNotificationContextFixture(sessionId),
        ...f.sharedRow(sessionId, f.machineStarted, metadata), metadataLayoutVersion: 0, encryptionMode: 'e2ee', pendingCount: 1, pendingVersion: 1,
        pendingActivationAuthorization: { requestId, requestedAt: 1, status: 'waiting', admittedTarget } });

      const readRow = () => fetchSessionById({ reason: 'manual-recovery', token, sessionId });
      expect(await openSessionEncryptionContextFromCredentials(f.credentials, (await readRow())!)).toBeNull();
      const spawnSessionForInternalResume = vi.fn(async () => {
        expect(await openSessionEncryptionContextFromCredentials(f.credentials, (await readRow())!))
          .toMatchObject({ encryptionKey: f.machineStarted.dataKey });
        return { type: 'success' as const, sessionId };
      });
      await expect(activatePendingInactiveSession({ credentials: f.credentials, machineId, sessionId,
        requestId, pendingVersion: 1, spawnSessionForInternalResume,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }) })).resolves.toEqual({ status: 'activated' });
      expect(spawnSessionForInternalResume).toHaveBeenCalledWith(expect.objectContaining({ machineId, directory: '/work' }), expect.anything());
    });
  });
});
