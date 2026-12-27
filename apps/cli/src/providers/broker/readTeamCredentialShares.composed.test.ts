import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_HTTP_BODY_HEADER_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createActionExecutor, FeaturesResponseSchema, type ActionExecutorDeps } from '@happier-dev/protocol';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { AddressInfo } from 'node:net';
import { expect, it, onTestFinished } from 'vitest';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createTeamCredentialShareStoreV1, projectTeamCredentialShareSourceV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1,
  type TeamCredentialShareEntryV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { createAccountKvHttpFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountKvHttpFixture';
import { teamCredentialSourceResourceFixture } from '../../../../ui/sources/dev/testkit/fixtures/teamFixtures';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { createCliAccountKvJsonTransport } from '@/api/client/accountKvJsonTransport';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import type { StoredCredentials } from '@/persistence';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { readTeamCredentialShares } from './readTeamCredentialShares';
import { createTeamCredentialShareAdmission, subscribeTeamCredentialShareChanges } from './teamCredentialShareAdmission';

const service = { pluginId: 'happier.jira', localId: 'jira' };
const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account',
  target: { kind: 'account', account: { service, accountId: 'jira-account' } }, credentialIncarnation: 'sign-in' });
const request = { teamId: 'team', resourceId: 'share', source, route: 'brokered' as const };
const share: TeamCredentialShareEntryV1 = { statement: { v: 1, teamIds: ['team'] }, resourceId: 'share',
  source: projectTeamCredentialShareSourceV1(source), routes: ['brokered'], unencryptedRecipients: false };
const record = { v: 1, kind: 'team_credential_shares', shares: [share] };

const homeId = 'srv_share_record_home';

/** A Home that stores opaque rows; each test sets what it returns. */
async function openHome(replaced?: Readonly<{ history: unknown; currentness: Readonly<Record<string, unknown>> }>,
  handle?: (incoming: IncomingMessage, response: ServerResponse) => boolean) {
  const secret = new Uint8Array(32).fill(7);
  const rows = new Map<string, { key: string; value: string; version: number }>();
  const storage = createAccountKvHttpFixture({ rows });
  let mode: 'e2ee' | 'plain' = 'e2ee';
  let currentness = replaced?.currentness;
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
  const server = createServer(async (incoming, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (handle?.(incoming, response)) return;
    if (incoming.url === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify(currentness ?? { mode, version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint, updatedAt: 1 }));
    } else if (replaced && incoming.url === '/v1/features/authenticated') {
      response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    } else if (replaced && incoming.url === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
      response.end(JSON.stringify(replaced.history));
    } else {
      // An admitted read carries its proof in the body; the Home answers it as the read it is.
      if (incoming.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] && incoming.url?.startsWith('/v1/kv/')) incoming.method = 'GET';
      if (await storage.handle(incoming, response)) return;
      response.statusCode = 404; response.end('{}');
    }
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const serverBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'sharer' })).toString('base64url')}.signature`;
  const encrypted: StoredCredentials = { token, encryption: { type: 'legacy', secret } };
  const store = (key: string, credentials = encrypted) => createCliAccountKvJsonTransport({ credentials, key, serverBaseUrl,
    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
  return { rows, store, token, encrypted, serverBaseUrl, setMode: (next: typeof mode) => { mode = next; },
    setCurrentness: (next: NonNullable<typeof currentness>) => { currentness = next; },
    rowReads: () => storage.readRequests().filter(read => read.method === 'GET').length,
    admission: (credentials: StoredCredentials = encrypted) => createTeamCredentialShareAdmission({
      read: () => readTeamCredentialShares({ credentials, serverBaseUrl }) }) };
}

it.each([
  ['admits the new account after an owner CLI add', 'owner', { kind: 'host' }],
  ['admits the new account after an owner CLI add without a running daemon', 'owner', undefined],
  ['keeps the successful owner CLI add without a key', 'no-key', undefined],
  ['keeps the successful owner CLI add after a failed renewal', 'renewal-failed', undefined],
  ['keeps the successful Agent add scoped to the requester', 'agent', undefined],
] as const)('%s', async (_title, kind, actionCaller) => {
  const group = { service, groupId: 'work' };
  const actionId = 'connectedServices.pools.members.add';
  const pool = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool',
    target: { kind: 'group', ...group }, poolIncarnation: 'pool-life' });
  const first = { service, accountId: 'first' };
  const second = { service, accountId: 'second' };
  let sourceReads = 0;
  let added = false;
  const home = await openHome(undefined, (incoming, response) => {
    if (incoming.url === '/v1/teams/credential-resources/source-resources/list') {
      sourceReads++;
      incoming.resume();
      response.statusCode = kind === 'renewal-failed' ? 503 : 200;
      response.end(JSON.stringify({ resources: [teamCredentialSourceResourceFixture({ id: share.resourceId })] }));
      return true;
    }
    if (incoming.method !== 'POST' || incoming.url !== '/v4/connect/qualified/group/members') return false;
    added = true;
    incoming.resume();
    response.end(JSON.stringify({ group: { v: 1, ref: group, incarnation: 'pool-life', displayName: null,
      policy: { strategy: 'manual' }, activeConnectedAccountId: 'first', generation: 2, runtimeStateRevision: 0,
      state: {}, createdAt: 0, updatedAt: 0, members: ['first', 'second'].map(connectedAccountId => ({
        v: 1, connectedAccountId, priority: 100, enabled: true, state: {}, createdAt: 0, updatedAt: 0,
      })),
    } }));
    return true;
  });
  await createTeamCredentialShareStoreV1(home.store(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)).put({
    ...share, source: projectTeamCredentialShareSourceV1(pool, [first.accountId]),
  });
  const sharedPool = { ...request, source: pool };
  expect((await home.admission().admit(sharedPool)).names(first)).toBe(true);
  expect((await home.admission().admit(sharedPool)).names(second)).toBe(false);

  const before = home.rows.get(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)?.version;
  const credentials = kind === 'no-key' ? { token: home.token, encryption: null } : home.encrypted;
  const params = { token: home.token, credentials, sessionId: 'cli-global', serverId: homeId,
    serverIdentityId: homeId, serverHttpBaseUrl: home.serverBaseUrl, mode: 'plain' as const, ctx: null,
    isCredentialCurrent: () => true,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready' as const, provenance: 'authenticated' as const,
      features: FeaturesResponseSchema.parse({ features: { teams: { enabled: true, credentialResources: { enabled: true } } }, capabilities: {} }) }),
  };
  const accountDeps = createAccountServerActionDeps(params);
  const readEffectiveDeps = (): ActionExecutorDeps => deps;
  const deps = { ...accountDeps, ...createCliActionDeps(params, readEffectiveDeps) };
  const executor = createActionExecutor(deps);
  const input = { group, connectedAccountId: second.accountId, expectedGeneration: 1, expectedIncarnation: 'pool-life' };
  const raw = kind === 'agent'
    // The host boundary receives the admitted Agent call, with its original requester.
    ? await deps.connectedServiceAction!({ actionId, input, context: {
      surface: 'agent', authority: 'account_automation', runtimeAccountId: 'another-person', serverId: homeId,
      actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
    } })
    : await executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', ...(actionCaller ? { actionCaller } : {}),
      presentUserConfirmation: { actionId }, runtimeAccountId: 'sharer', serverId: homeId })
      .then(result => {
        if (!result.ok) throw new Error(JSON.stringify(result));
        return result.result;
      });
  const result = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(raw);
  expect(added).toBe(true);
  expect(result.group.members).toEqual(expect.arrayContaining([expect.objectContaining({ connectedAccountId: second.accountId })]));
  if (kind === 'owner') {
    expect(result.shareRenewalWarning).toBeUndefined();
  } else {
    expect(result.shareRenewalWarning).toMatch(/isn't part of that share yet.*Share this again/);
    expect(home.rows.get(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)?.version).toBe(before);
  }
  expect(sourceReads).toBe(kind === 'owner' || kind === 'renewal-failed' ? 1 : 0);
  expect((await home.admission().admit(sharedPool)).names(second)).toBe(kind === 'owner');
});

it('admits a share its owner wrote and reads the stored record once', async () => {
  const home = await openHome();
  await createTeamCredentialShareStoreV1(home.store(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)).put(share);
  const before = home.rowReads();
  const admission = home.admission();
  await admission.admit(request);
  await admission.admit(request);
  expect(home.rowReads()).toBe(before + 1);
  await expect(admission.admit({ ...request, teamId: 'other-team' })).rejects.toMatchObject({ code: 'share_again_required' });
});

it('refuses a share that was never written', async () => {
  const home = await openHome();
  await expect(home.admission().admit(request)).rejects.toMatchObject({ code: 'share_again_required', resourceId: 'share' });
});

it('opens nothing when the record is not encrypted', async () => {
  const home = await openHome();
  home.rows.set(TEAM_CREDENTIAL_SHARES_KV_KEY_V1, { key: TEAM_CREDENTIAL_SHARES_KV_KEY_V1, version: 0,
    value: Buffer.from(JSON.stringify({ t: 'plain', v: record })).toString('base64') });
  await expect(home.admission().admit(request)).rejects.toMatchObject({ code: 'share_record_unavailable' });
});

it('opens nothing when the row holds something else', async () => {
  const home = await openHome();
  const other = 'workspace:other:v1';
  await home.store(other).compareAndSet({ v: 1, shares: [share] }, -1);
  home.rows.set(TEAM_CREDENTIAL_SHARES_KV_KEY_V1, { ...home.rows.get(other)!, key: TEAM_CREDENTIAL_SHARES_KV_KEY_V1 });
  await expect(home.admission().admit(request)).rejects.toMatchObject({ code: 'share_record_unavailable' });
});

it('opens nothing without the record while this computer holds the Account key', async () => {
  const home = await openHome();
  home.setMode('plain');
  await expect(home.admission().admit(request)).rejects.toMatchObject({ code: 'share_record_unavailable' });
});

it('serves a Plain Account without a record', async () => {
  const home = await openHome();
  home.setMode('plain');
  await expect(home.admission({ token: home.token, encryption: null }).admit(request)).resolves.toMatchObject({ binding: source });
  expect(home.rowReads()).toBe(0);
});

it('stops using the answer of a Plain Account once its mode changes', async () => {
  const home = await openHome();
  home.setMode('plain');
  const admission = home.admission({ token: home.token, encryption: null });
  let changed!: Parameters<Parameters<typeof subscribeTeamCredentialShareChanges>[0]['onManagedProviderRetainedCurrentnessInvalidation']>[0];
  subscribeTeamCredentialShareChanges({ onManagedProviderRetainedCurrentnessInvalidation: listener => { changed = listener; return () => {}; } }, admission);
  await expect(admission.admit(request)).resolves.toMatchObject({ binding: source });
  home.setMode('e2ee');
  await changed({ source: 'changes', facts: ['connected-services'], signal: new AbortController().signal });
  await expect(admission.admit(request)).resolves.toMatchObject({ binding: source });
  await changed({ source: 'changes', facts: ['all'], signal: new AbortController().signal });
  await expect(admission.admit(request)).rejects.toMatchObject({ code: 'share_record_unavailable' });
});

it('opens the record on a computer paired again after the recovery key was replaced', async () => {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId: 'sharer' });
  const home = await openHome({ history: account.history, currentness: account.originalCurrentness });
  await createTeamCredentialShareStoreV1(home.store(TEAM_CREDENTIAL_SHARES_KV_KEY_V1,
    { token: home.token, encryption: { type: 'legacy', secret: account.original } })).put(share);
  const stored = home.rows.get(TEAM_CREDENTIAL_SHARES_KV_KEY_V1);
  home.setCurrentness(account.currentness);
  const admission = home.admission({ token: home.token,
    encryption: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator } });
  await expect(admission.admit(request)).resolves.toMatchObject({ binding: source });
  expect(home.rows.get(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)).toEqual(stored);
});

it('edits the older record for a request sent to a computer paired again after the recovery key was replaced', async () => {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId: 'sharer' });
  const home = await openHome({ history: account.history, currentness: account.originalCurrentness });
  await createTeamCredentialShareStoreV1(home.store(TEAM_CREDENTIAL_SHARES_KV_KEY_V1,
    { token: home.token, encryption: { type: 'legacy', secret: account.original } })).put(share);
  home.setCurrentness(account.currentness);
  const installationId = randomUUID();
  const actionId = 'teams.credentials.create';
  const target = { kind: 'machine' as const, machineId: 'own-computer' };
  const deps = createAccountServerActionDeps({ token: home.token, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: home.serverBaseUrl,
    credentials: { token: home.token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator } },
    externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey, externalActionMachineInstallationId: installationId });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admission', binding: { accountId: 'sharer',
    custodianAccountId: 'sharer', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', serverIdentityId: homeId,
    machineId: target.machineId, installationId, actionId, requestId: 'request', target, requestEnvelopeDigest: 'a'.repeat(43) } });
  const record = await deps.teamCredentialShareRecord!({ actionId }, { surface: 'agent', actionRequestId: 'request',
    externalActionTarget: target, externalActionExecutionAuthorization: authorization });
  if (record.mode !== 'e2ee') throw new Error(`Unexpected record host: ${record.mode}`);
  expect((await record.store.read()).shares).toEqual([share]);
});
