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
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { updateOwnedSavedSecretResourceForOperation } from '@/settings/secrets/personalSavedSecretActionHost';
import { captureSavedSecretReferenceCatalogsForOperation, prepareSavedSecretResourceCreateForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readSavedSecretCatalogForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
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
  return { state, original, replaced, legacyContentKey: account.legacyContentKey };
}

describe('ordinary CLI private Account content after two replacements', () => {
  let app = fastify();
  afterEach(async () => { await app.close(); app = fastify(); });

  it('reopens retained Saved Secret content through the ordinary reference reader', async () => {
    const { state, original, replaced } = await privateContentHome(app);
    const resourceId = 'retained-secret-1';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const name = 'Retained secret';
    const value = 'fixture-value';
    const makeMaterials = (prepared: Awaited<ReturnType<typeof prepareSavedSecretResourceCreateForOperation>>) => {
      const envelope = prepared.keyEnvelopes?.[0];
      if (!envelope) throw new Error('Expected the prepared Saved Secret recipient envelope');
      const { encryptedDataKey, recipientContentPublicKeyFingerprint } = envelope;
      return { resources: [{
        resourceId, encryptionMode: prepared.encryptionMode, storedContent: prepared.storedContent,
        recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint },
        entry: { source: 'shared_resource', ref, name, kind: 'token', relationship: 'owner', ownerAccountId: accountId,
          revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      }] };
    };
    let materials: ReturnType<typeof makeMaterials>;
    app.get('/v1/account/saved-secrets/resources/materials', async () => materials);
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    materials = makeMaterials(await prepareSavedSecretResourceCreateForOperation({ credentials: original, accountId,
      accountMode: 'e2ee', resourceId, displayName: name, kind: 'token', value, serverHttpBaseUrl: endpoint }));
    await withTempDir('private-account-content-history-', async home => {
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
      try {
        env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: endpoint, HAPPIER_API_TOKEN: undefined });
        reloadConfiguration();
        const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
        const createOperation = (credentials: StoredCredentials) => createInvocationSavedSecretOperationContextV1({
          credentials, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          snapshot: { source: 'network', scopeKey, settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [] },
        });
        const read = async (operationContext: ReturnType<typeof createOperation>) => {
          const snapshot = await readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, operationContext, references: [{ ref }] });
          return createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref);
        };
        await expect(read(createOperation(original))).resolves.toMatchObject({ status: 'ready', value });
        expect(state.historyReads).toBe(0);

        state.replaced = true;
        await writeStoredCredentialsForServerId(configuration.activeServerId, replaced);
        const installed = await readStoredCredentials({ serverId: configuration.activeServerId });
        if (!installed) throw new Error('Expected the installed replacement sign-in');
        const operationContext = createOperation(installed);
        await expect(read(operationContext)).resolves.toMatchObject({ status: 'ready', value });
        expect(state.historyReads).toBe(1);
        let writes = 0;
        await expect(updateOwnedSavedSecretResourceForOperation({ credentials: installed, operationContext,
          resourceId, expectedRevision: 1, nextValue: 'new-fixture-value', executeMutation: async () => { writes += 1; },
        })).rejects.toMatchObject({ errorCode: 'secret_unavailable' });
        expect(writes).toBe(0);
        await expect(read(createOperation({ ...installed, credentialProvenance: 'api_token' })))
          .rejects.toMatchObject({ reason: 'reference_unavailable' });
        expect(state.historyReads).toBe(1);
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
        snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKeyForToken(token), settings: accountSettingsParse({}),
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
