import { afterEach, describe, expect, it } from 'vitest';
import fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import tweetnacl from 'tweetnacl';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1, type PrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { readStoredCredentials, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { configuration, reloadConfiguration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { SavedSecretResourceEnvelopeRepairInputV1Schema, SharedSavedSecretUpdateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowMutationV1Schema, sealProviderConnectionsContentV1,
  splitProviderSettingsV1, type StoredProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowMutationV1Schema,
  ProfileRowReadRequestV1Schema, type ProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { prepareProviderConnectionCreationV1 } from '@happier-dev/protocol/providers/connections/creationV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '@happier-dev/protocol/providers/settings/v1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { createCliAccountProviderActionExecuteV1 } from '@/providers/connections/accountActions';
import { openResourceDataKey, readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { createCliPersonalSavedSecretActionExecute } from '@/settings/secrets/personalSavedSecretActionHost';
import { captureSavedSecretReferenceCatalogsForOperation, prepareSavedSecretResourceCreateForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readSavedSecretCatalogForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliProfileStoreForOperation } from '@/settings/profiles/profileStore';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';

import { prepareCliPrivateLabels } from './privateLabels';

const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'private-content-owner';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'private-history-test',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
})).toString('base64url')}.sig`;

async function privateContentHome(app: FastifyInstance) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const state = { replaced: false, historyReads: 0 };
  const currentness = () => state.replaced ? account.currentness : account.originalCurrentness;
  app.get('/v1/account/encryption/currentness', async () => currentness());
  app.get('/v1/features/authenticated', async () => ({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
  app.post(ACCOUNT_RECOVERY_HISTORY_PATH_V1, async (request: FastifyRequest) => {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    expect(request.body).toMatchObject({ homeId, accountId });
    state.historyReads += 1;
    return account.history;
  });
  app.post(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, async () => ({
    contentEncryptionMode: 'e2ee',
    recipients: [{
      account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
      readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      envelopeStatus: 'missing',
      signedXWingRecipient: currentness().signedXWingRecipient,
      recipientEd25519Pk: currentness().recipientEd25519Pk,
    }],
  }));
  const original: StoredCredentials = { token, encryption: { type: 'legacy', secret: account.original } };
  const replaced: StoredCredentials = { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator } };
  return { state, currentness, original, replaced, legacyContentKey: account.legacyContentKey };
}

describe('ordinary CLI private Account content after two replacements', () => {
  let app = fastify();
  afterEach(async () => { await app.close(); app = fastify(); });

  it.each(['read', 'recipient read', 'rename', 'replace value', 'edit connection', 'recipient', 'limited token', 'requester Session'] as const)(
    'handles a retained Saved Secret after replacement: %s', async operation => {
    const { state, currentness, original, replaced } = await privateContentHome(app);
    const resourceId = 'retained-secret-1';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const name = 'Retained secret';
    const value = 'fixture-value';
    let revision = 1;
    let prepared: Awaited<ReturnType<typeof prepareSavedSecretResourceCreateForOperation>>;
    let currentEnvelope: NonNullable<typeof prepared.keyEnvelopes>[number] | undefined;
    let repairs = 0;
    let writes = 0;
    let sentRetiredMaterialsHeader = false;
    const ordinaryRead = operation === 'read' || operation === 'recipient read';
    const recipient = operation === 'recipient' || operation === 'recipient read';
    const entry = (ready: boolean) => ({
      source: 'shared_resource', ref, name: null, kind: 'token', relationship: recipient ? 'recipient' : 'owner',
      ownerAccountId: recipient ? 'other-account' : accountId, revision,
      materialStatus: ready ? 'ready' : 'preparing_encrypted_access',
      capabilities: { use: ready, reveal: ready, rename: !recipient, rotate: !recipient, manageAccess: !recipient, delete: !recipient },
    });
    app.get('/v1/account/saved-secrets/resources/materials', async request => {
      sentRetiredMaterialsHeader ||= request.headers['x-happier-saved-secret-predecessor'] !== undefined;
      const envelope = currentEnvelope ?? prepared.keyEnvelopes?.[0];
      return { resources: [{
        resourceId, encryptionMode: prepared.encryptionMode, storedContent: prepared.storedContent,
        recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
          recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
        entry: entry(Boolean(envelope)),
      }] };
    });
    app.get('/v1/account/saved-secrets/resources', async () => ({ resources: [entry(Boolean(currentEnvelope))] }));
    const censusRecipient = (recipientAccountId: string, key: ReturnType<typeof currentness>) => ({
      account: { kind: 'account', accountId: recipientAccountId, firstName: null, lastName: null, username: null, avatarUrl: null },
      readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      envelopeStatus: 'missing', signedXWingRecipient: key.signedXWingRecipient, recipientEd25519Pk: key.recipientEd25519Pk,
    });
    const another = await createTwiceReplacedRecoveryAccount({ homeId, accountId: 'other-account' });
    app.get('/v1/account/saved-secrets/resources/envelope-census', async () => ({ resourceId, revision, nextCursor: null,
      recipients: [censusRecipient(accountId, currentness()), censusRecipient('other-account', another.currentness)] }));
    app.post('/v1/account/saved-secrets/resources/envelopes/repair', async request => {
      const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(request.body);
      expect(repair.resourceId).toBe(resourceId);
      expect(repair.expectedRevision).toBe(revision);
      expect(repair.keyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([accountId]);
      const envelope = repair.keyEnvelopes[0]!;
      const { dataKey } = await openResourceDataKey({ credentials: replaced, mode: 'e2ee', purpose: 'saved-secret',
        dataEncryptionKey: envelope.encryptedDataKey });
      if (dataKey === null) throw new Error('Expected the repaired envelope to open');
      try {
        expect(openSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee',
          storedContent: prepared.storedContent, resourceDataKey: dataKey }) !== null).toBe(true);
      } finally { dataKey.fill(0); }
      repairs += 1;
      currentEnvelope = envelope;
      return { resourceId, revision };
    });
    let rowRevision = 0;
    let connectionRow: StoredProviderConnectionsContentV1;
    app.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async () => ({ status: 'present', revision: rowRevision, content: connectionRow }));
    app.post(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async request => {
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(request.body);
      expect(mutation.savedSecretRevisions).toEqual([{ resourceId, expectedRevision: revision }]);
      expect(mutation.expectedRevision).toBe(rowRevision);
      expect(Boolean(currentEnvelope)).toBe(true);
      if (!mutation.content) throw new Error('Expected Provider connection content');
      connectionRow = mutation.content;
      writes += 1;
      rowRevision += 1;
      return { status: 'updated', revision: rowRevision, cursor: rowRevision };
    });
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    prepared = await prepareSavedSecretResourceCreateForOperation({ credentials: original, accountId,
      accountMode: 'e2ee', resourceId, displayName: name, kind: 'token', value, serverHttpBaseUrl: endpoint });
    const connectionId = 'pc_retained';
    if (operation === 'edit connection') {
      const storage = await resolveCliAccountContentStorageContext({ credentials: original, serverBaseUrl: endpoint });
      const { settings } = prepareProviderConnectionCreationV1({
        settings: DEFAULT_PROVIDER_SETTINGS_V1, connectionId, savedSecretId: ref, now: 1,
        source: { kind: 'custom', template: normalizeCustomProviderTemplateV1({ name: 'Retained connection',
          protocol: 'openai-chat', baseUrl: 'https://example.com/v1', credentialStyle: 'bearer', catalog: 'manual' }) },
      });
      connectionRow = sealProviderConnectionsContentV1({ ...storage, writePolicy: storage.admittedWritePolicy,
        catalog: splitProviderSettingsV1(settings).catalog });
    }
    await withTempDir('private-account-content-history-', async home => {
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
      try {
        env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: endpoint, HAPPIER_API_TOKEN: undefined });
        reloadConfiguration();
        const scopeKey = resolveAccountSettingsScopeKey({ token: token });
        const createOperation = (credentials: StoredCredentials) => createInvocationSavedSecretOperationContextV1({
          credentials, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          ...(operation === 'requester Session' ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: 'other-account' } } : {}),
          snapshot: { source: 'network', scopeKey, settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [] },
        });
        const read = async (operationContext: ReturnType<typeof createOperation>) => {
          const snapshot = await readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, operationContext, references: [{ ref }] });
          return createSavedSecretMaterializerFromSnapshotV1(snapshot).resolveContent(ref);
        };
        if (ordinaryRead) await expect(read(createOperation(original))).resolves.toMatchObject({ status: 'ready' });
        state.replaced = true;
        await writeStoredCredentialsForServerId(configuration.activeServerId, replaced);
        const installed = await readStoredCredentials({ serverId: configuration.activeServerId });
        if (!installed) throw new Error('Expected the installed replacement sign-in');
        const credentials: StoredCredentials = operation === 'limited token' ? { ...installed, credentialProvenance: 'api_token' } : installed;
        const operationContext = createOperation(credentials);
        if (ordinaryRead) {
          const reopened = await read(operationContext);
          if (reopened.status !== 'ready' || !('value' in reopened.content)) {
            throw new Error('Expected the reopened scalar Saved Secret');
          }
          expect(reopened.content.value).toBe(value);
          await expect(read(createOperation({ ...installed, credentialProvenance: 'api_token' })))
            .rejects.toMatchObject({ reason: 'reference_unavailable' });
          expect(state.historyReads).toBe(1);
          expect(repairs).toBe(0);
          return;
        }
        if (operation === 'edit connection') {
          const execute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: endpoint,
            readDefinitions: async () => [] });
          await expect(execute(parseProviderActionRequestV1('providers.connections.update', {
            action: 'update', connectionId, expectedRevision: 0, displayName: 'Renamed connection', displayNameMode: 'custom',
          }), { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }))
            .resolves.toMatchObject({ ok: true, result: { status: 'success', connection: { displayName: 'Renamed connection' } } });
        } else {
          const nextValue = operation === 'rename' ? value : 'replacement-fixture-value';
          const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
            home: async ({ input }) => {
              const update = SharedSavedSecretUpdateInputV1Schema.parse(input);
              expect(Boolean(currentEnvelope)).toBe(true);
              expect(update.expectedRevision).toBe(revision);
              writes += 1;
              revision += 1;
              expect(update.displayName).toBeUndefined();
              prepared = { ...prepared, storedContent: update.storedContent };
              return { resourceId, revision };
            },
          });
          const changed = execute({ actionId: 'secrets.update',
            input: { secretId: resourceId, expectedUpdatedAt: 1, ...(operation === 'rename' ? { name: 'Renamed fixture' } : { value: nextValue }) },
            context: { surface: 'cli', authority: 'present_user', actionCaller: operation === 'requester Session'
              ? { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } : { kind: 'host' } },
          });
          if (recipient || operation === 'limited token' || operation === 'requester Session') {
            await expect(changed).resolves.toMatchObject({ ok: false, errorCode: recipient ? 'not_found' : 'secret_unavailable' });
            expect(state.historyReads).toBe(0);
            expect(repairs).toBe(0);
            expect(writes).toBe(0);
            return;
          }
          await expect(changed).resolves.toMatchObject({ secretId: resourceId, updatedAt: 2 });
          const reopened = await read(createOperation(installed));
          expect(reopened).toMatchObject({ status: 'ready',
            content: { name: operation === 'rename' ? 'Renamed fixture' : name, value: nextValue } });
        }
        expect(repairs).toBe(1);
        expect(writes).toBe(1);
        expect(sentRetiredMaterialsHeader).toBe(false);
      } finally {
        env.restore();
        reloadConfiguration();
      }
    });
  });

  it('reads which rows use a Saved Secret while they are still sealed to an earlier key', async () => {
    const { state, original, replaced } = await privateContentHome(app);
    const secretId = formatSharedSavedSecretRefV1('retained-secret-1');
    const rows = new Map<string, unknown>();
    app.get('/v1/account/entity-rows/*', async request => {
      const content = rows.get(request.url);
      return content ? { status: 'present', revision: 0, content } : { status: 'absent' };
    });
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const storage = await resolveCliAccountContentStorageContext({ credentials: original, serverBaseUrl: endpoint });
    const seal = { mode: storage.mode, material: storage.material, writePolicy: storage.admittedWritePolicy };
    rows.set(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, sealMcpServerCatalogContentV1({ ...seal, catalog: { v: 1, bindings: [], servers: [{
      id: 'retained-server', name: 'retained', transport: 'stdio', stdio: { command: 'node', args: [] },
      env: { TOKEN: { t: 'savedSecret', secretId } }, createdAt: 1, updatedAt: 1,
    }] } }));
    rows.set(ACP_CATALOG_ROWS_ROUTE_V1, sealAcpCatalogContentV1({ ...seal, record: { v: 1, definitions: [] } }));
    const capture = (credentials: StoredCredentials) => captureSavedSecretReferenceCatalogsForOperation({ credentials,
      operationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
        snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKey({ token: token }), settings: accountSettingsParse({}),
          settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] } }) });
    const expected = { catalogs: { mcp: { servers: [{ env: { TOKEN: { secretId } } }] }, acp: { definitions: [] } }, census: { mcp: 0, acp: 0 } };
    await expect(capture(original)).resolves.toMatchObject(expected);
    expect(state.historyReads).toBe(0);

    state.replaced = true;
    await expect(capture(replaced)).resolves.toMatchObject(expected);
    // Every retained row shares one authenticated history read.
    expect(state.historyReads).toBe(1);
    await expect(capture({ ...replaced, credentialProvenance: 'api_token' })).rejects.toThrow('saved_secret_reference_catalog_unavailable');
    expect(state.historyReads).toBe(1);
  });

  it('opens a retained and a new Preset through the addressed reader', async () => {
    const { state, original, replaced } = await privateContentHome(app);
    const rows = new Map<string, ProfileRecordContentV1>();
    app.post(PROFILE_RECORDS_ROUTE_V1, async request => {
      const row = ProfileRowMutationV1Schema.parse(request.body);
      if (!row.content) throw new Error('Expected Preset content');
      rows.set(row.id, row.content);
      return { status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: 1 };
    });
    app.post(PROFILE_RECORD_READ_ROUTE_V1, async request => {
      const { id } = ProfileRowReadRequestV1Schema.parse(request.body);
      const content = rows.get(id);
      return { row: content ? { status: 'present', content, revision: 1 } : { status: 'absent' },
        transferControl: { status: 'absent' } };
    });
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const store = (credentials: StoredCredentials) => createCliProfileStoreForOperation({
      operationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
        snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials), settings: accountSettingsParse({}),
          settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] } }),
    });
    const save = async (target: ReturnType<typeof store>, id: string, name: string) => {
      const record = ProfileRecordV1Schema.parse({ v: 1, id, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id, name, createdAt: 1, updatedAt: 1 } } });
      await expect(target.writeRecord({ record, expectedRevision: 'absent', operation: 'create' }))
        .resolves.toMatchObject({ status: 'updated' });
      return record;
    };
    const older = await save(store(original), 'older-preset', 'Retained Preset');
    state.replaced = true;
    const paired = store(replaced);
    const newer = await save(paired, 'newer-preset', 'New Preset');
    await expect(paired.readProfileRecord(newer.id)).resolves.toMatchObject({ status: 'opened', row: { record: newer } });
    expect(state.historyReads).toBe(0);
    await expect(paired.readProfileRecord(older.id)).resolves.toMatchObject({ status: 'opened', row: { record: older } });
    expect(state.historyReads).toBe(1);
  });

  it('reopens both retained personal Pool labels through the ordinary list Action', async () => {
    const { state, original, replaced, legacyContentKey } = await privateContentHome(app);
    const id = '12345678-1234-4234-8234-123456789abc';
    const name = 'Retained Pool';
    const description = 'Retained description';
    let labels: readonly [name: PrivateLabelStoredV1, description: PrivateLabelStoredV1];
    app.post(machinePoolActionEndpointPathV1('machines.pools.list'), async () => ({
      pools: [{
        pool: { id, revision: 1, createdAt: 1, updatedAt: 1, members: [],
          name: { kind: 'available', label: projectPrivateLabelForRecipientV1({ stored: labels[0], recipientAccountId: accountId }) },
          description: { kind: 'available', label: projectPrivateLabelForRecipientV1({ stored: labels[1], recipientAccountId: accountId }) },
        },
        availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
      }],
    }));
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const [sealedName] = await prepareCliPrivateLabels({ endpoint, token, accountId, homeId, owner: { kind: 'account', accountId },
      accountMode: 'e2ee', recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(original),
      labels: [{ binding: { entity: 'machine_pool', field: 'name', id }, value: name }],
    });
    // A row written before the recipient writer cutover still has a BOX envelope.
    const dataKey = tweetnacl.randomBytes(32);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey;
    const encryptedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'private-label',
      recipientPublicKey, dataKey, randomBytes: tweetnacl.randomBytes }), 'base64');
    const sealedDescription = sealPrivateLabelV1({ mode: 'e2ee', binding: { entity: 'machine_pool', field: 'description', id },
      value: description, dataKey, randomBytes: tweetnacl.randomBytes, recipients: [{ accountId,
        envelope: { encryptedDataKey, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) },
      }],
    });
    dataKey.fill(0);
    labels = [sealedName!, sealedDescription];
    const read = (credentials: StoredCredentials) => createAccountServerActionDeps({ credentials, token,
      serverId: homeId, serverHttpBaseUrl: endpoint }).machinePoolAction!({
        actionId: 'machines.pools.list', input: {}, context: { surface: 'cli' },
      });
    await expect(read(original)).resolves.toMatchObject({ pools: [{ pool: { id, name, description } }] });
    expect(state.historyReads).toBe(0);

    state.replaced = true;
    await expect(read(replaced)).resolves.toMatchObject({ pools: [{ pool: { id, name, description } }] });
    expect(state.historyReads).toBe(1);
    await expect(read({ ...replaced, credentialProvenance: 'api_token' })).resolves.toMatchObject({ errorCode: 'private_label_unavailable' });
    expect(state.historyReads).toBe(1);
  });
});
