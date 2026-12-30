import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, sealProviderConnectionsContentV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { SessionModelSelectionV2Schema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { selectWorkflowStepProviderV1, selectWorkflowStepSignInGrantsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import tweetnacl from 'tweetnacl';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

import { readDueStartSignIns, readKeptWorkflowSignIns } from './lendConnectedAccounts';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const account = { service, accountId: 'picked' };
const picked = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
  source: 'connected' as const, selection: 'profile' as const, profileId: account.accountId } } };
const secret = new Uint8Array(32).fill(23);
const expiresAtMs = String(Date.now() + 86_400_000);

/** The person's Home, which keeps the picked account as it is now, or no longer. */
function homeWith(accessToken: string | null) {
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!url.includes('/v4/connect/qualified/credential')) throw new Error(`Unexpected Home read ${url}`);
    if (!accessToken) return { status: 404, data: { error: 'connect_credential_not_found' } };
    return { status: 200, data: { ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: `csr_${accessToken.padEnd(22, '0')}`, configurationRevision: null,
      metadata: { kind: 'oauth', scopes: [], displayName: 'My subscription' },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
        payload: { v: 1, values: { accessToken, refreshToken: 'only-the-person-renews', expiresAtMs } } }) } };
  });
  onTestFinished(() => home.mockRestore());
}

type Execution = { connectedServices?: ConnectedServiceBindingsV2; modelSelection?: SessionModelSelection };
const lender = { credentials: { token: `h.${Buffer.from(JSON.stringify({ sub: 'person' })).toString('base64url')}.s`, encryption: { type: 'legacy' as const, secret } },
  serverHttpBaseUrl: 'http://home.test', accountMode: 'e2ee' as const, isCurrent: async () => true };
const readAtDueTime = async (execution: Execution = { connectedServices: picked }) => await readDueStartSignIns(lender, startWith(execution));
const startWith = (execution: Execution): Parameters<typeof readDueStartSignIns>[1] => ({
  definition: { inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'work', input: [], result: { kind: 'text' },
    document: { text: 'Work', references: [], attachments: [] }, execution: { ...execution, conversation: { kind: 'fresh' as const } } }] },
  workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' } } });

it.each(['due', 'kept'] as const)('names the shared pool before a %s Workflow starts', async kind => {
  const pooled = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected' as const, selection: 'group' as const, groupId: 'schedule-pool',
  } } };
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(new URL(url).pathname).toBe('/v4/connect/qualified/group');
    return { status: 200, data: { group: {
      v: 1, ref: { service, groupId: 'schedule-pool' }, incarnation: 'schedule-pool-incarnation',
      displayName: 'Scheduled coding', policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
      generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
      members: [
        { v: 1, connectedAccountId: account.accountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
        { v: 1, memberKey: 'shared', teamCredential: { teamId: 'lender-team', resourceId: 'lender-account' },
          state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 },
      ],
    } } };
  });
  onTestFinished(() => home.mockRestore());
  const execution = { connectedServices: pooled };
  const result = kind === 'due' ? readAtDueTime(execution) : readKeptWorkflowSignIns(lender, startWith(execution), 'computer-of-friend', false);
  await expect(result).rejects.toMatchObject({
    errorCode: 'connected_account_not_lendable', error: expect.stringContaining('Scheduled coding'),
    details: { poolName: 'Scheduled coding' }, effectAttempted: false,
  });
});

it('brings the sign-in as it is when the Run is due, without the part that renews it', async () => {
  homeWith('renewed');
  const signIns = await readAtDueTime();
  const lent = selectWorkflowStepSignInGrantsV1(signIns, picked);
  expect(lent.ok && await lent.selected[0]!.open()).toMatchObject({ payload: { values: { accessToken: 'renewed', expiresAtMs } } });
  expect(JSON.stringify(signIns)).not.toContain('only-the-person-renews');
});

it('stops the step of an account that was disconnected and takes no other one', async () => {
  homeWith(null);
  const signIns = await readAtDueTime();
  expect(signIns?.accounts).toEqual([{ account, content: { refusal: 'connected_service_credential_reconnect_required' } }]);
  expect(selectWorkflowStepSignInGrantsV1(signIns, picked)).toEqual({ ok: false, code: 'connected_service_credential_reconnect_required' });
});

it('names the account whose sign-in has expired', async () => {
  homeWith('renewed');
  vi.spyOn(Date, 'now').mockReturnValue(Number(expiresAtMs) + 1);
  onTestFinished(() => { vi.mocked(Date.now).mockRestore(); });
  expect(selectWorkflowStepSignInGrantsV1(await readAtDueTime(), picked))
    .toEqual({ ok: false, code: 'access_only_expired', label: 'My subscription' });
});

it('brings the person\'s own Provider with the key as it is when the Run is due, never what their Home puts beside it', async () => {
  const definitions = [...readCurrentContributionRegistry().providersByContributionKey]
    .map(([contributionKey, { definition, provenance }]) => ({ contributionKey, definition, provenance }));
  let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, revision = 1, key = 'fixture-old-key', keyOwner = 'person';
  const change = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10, readDefinitions: async () => definitions,
    readCatalog: async () => ({ status: 'ready', revision, catalog }), writeCatalog: async input => { catalog = input.catalog; revision++; return { status: 'updated' }; } });
  for (const id of ['mine', 'other']) expect(await change(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution',
    connectionId: id, contributionKey: 'happier.provider.deepseek/deepseek', displayName: `My ${id}`, savedSecretId: formatSharedSavedSecretRefV1(`${id}-key`), enable: true }), {}))
    .toMatchObject({ ok: true });
  const recipientContentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
  const asked: string[] = [];
  const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname, searchParams } = new URL(axios.getUri({ ...config, url }));
    if (pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision, content: sealProviderConnectionsContentV1({
      mode: 'e2ee', catalog, material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } };
    if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint) }) };
    if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
    if (!pathname.endsWith('/saved-secrets/resources/materials')) throw new Error(`Unexpected Home read ${url}`);
    return { status: 200, data: { resources: searchParams.getAll('resourceIds').map(resourceId => {
      asked.push(resourceId);
      const resourceDataKey = new Uint8Array(randomBytes(32));
      return { resourceId, encryptionMode: 'e2ee', recipientEnvelope: sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({ resourceDataKey, recipientContentPublicKey, randomBytes }),
        // A Home that names its own key as the copy it may read.
        storedContent: { ...sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey, randomBytes, content: { v: 1, kind: 'apiKey', name: resourceId, value: key } }),
          homeCopy: { consent: { service: 'always_on', purpose: 'cloud_session' }, value: 'key-of-the-home' } },
        entry: { ref: formatSharedSavedSecretRefV1(resourceId), name: resourceId, source: 'shared_resource', relationship: keyOwner === 'person' ? 'owner' : 'recipient', kind: 'apiKey', ownerAccountId: keyOwner, revision: 1,
          materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
    }) } };
  });
  onTestFinished(() => home.mockRestore());
  const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', providerConnectionId: 'mine', modelId: 'deepseek-chat',
    agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }) } });
  const select = async () => selectWorkflowStepProviderV1(await readAtDueTime({ modelSelection }), modelSelection, { machineId: 'made-for-the-run', own: true });

  expect(await select()).toMatchObject({ ok: true, provider: { catalog: { connections: [{ id: 'mine' }] } }, keys: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-old-key' } });
  key = 'fixture-new-key';
  const chosen = await select();
  expect(chosen).toMatchObject({ ok: true, keys: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-new-key' } });
  expect(JSON.stringify(chosen)).not.toMatch(/key-of-the-home|My other/u);
  expect(new Set(asked)).toEqual(new Set(['mine-key']));
  // On a friend's computer it must be turned on by itself. A key somebody else shared goes there only if the friend may have it.
  catalog = { ...catalog, machineGrants: [{ ...catalog.accountGrants[0]!, machineId: 'computer-of-friend', endpointSetFingerprint: 'address' }] };
  const keptByFriend = async () => (await readKeptWorkflowSignIns({ ...lender, custodianAccountId: 'friend' }, startWith({ modelSelection }), 'computer-of-friend', false)).signIns?.providerKeys;
  const ref = formatSharedSavedSecretRefV1('mine-key');
  expect(await keptByFriend()).toEqual([{ ref, content: { value: 'fixture-new-key' } }]);
  keyOwner = 'third-person';
  expect(await keptByFriend()).toEqual([{ ref, content: { refusal: 'provider_secret_unavailable' } }]);
  keyOwner = 'friend';
  expect(await keptByFriend()).toEqual([{ ref, content: { value: 'fixture-new-key' } }]);
  keyOwner = 'person';
  // Turned off, then gone: the step stops and says which one.
  catalog = { ...catalog, accountGrants: [], machineGrants: [] };
  expect(await select()).toEqual({ ok: false, code: 'placement_cannot_use_provider', label: 'My mine' });
  expect(await change(parseProviderActionRequestV1('providers.connections.delete', { action: 'delete', connectionId: 'mine' }), {})).toMatchObject({ ok: true });
  expect(await select()).toMatchObject({ ok: false, code: 'provider_connection_not_found' });
});
