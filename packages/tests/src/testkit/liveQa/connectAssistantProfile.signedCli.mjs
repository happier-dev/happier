/**
 * Replay a saved encrypted Approval Profile edit and existing credential use.
 * Run with the source loader from the claimed revision against an isolated QA Home.
 * Arguments: HOME_ORIGIN HOME_ID SOURCE_REVISION [--check-config].
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [homeValue, expectedHomeId, sourceRevision, checkMode, ...extra] = process.argv.slice(2);
const homeUrl = new URL(homeValue);
assert.equal(homeUrl.href, homeUrl.origin + '/');
assert(homeUrl.protocol === 'https:' || (homeUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(homeUrl.hostname)));
assert(expectedHomeId?.startsWith('srv_'));
assert(/^[a-f0-9]{40}$/u.test(sourceRevision));
assert(checkMode === undefined || checkMode === '--check-config');
assert.deepEqual(extra, []);

const home = homeUrl.origin;
const basis = fileURLToPath(new URL('../../../../../', import.meta.url));
if (checkMode) {
  console.log(JSON.stringify({step: 'configuration', home, expectedHomeId, sourceRevision}));
  process.exit(0);
}
const source = path => import(pathToFileURL(resolve(basis, path)).href);
const [
  {createTestAuth, createPqEnrolledTestAccount, createTestAccountRecoveryAuth},
  {readAccountIdFromToken},
  {deriveAccountContentRootV2},
  {createCredentialedAccountArtifactStore},
  {runWithServerHttpBaseUrl},
  {ApprovalProfileArtifactChangeV1Schema, executeApprovalProfileArtifactChangeV1, readApprovalProfileArtifactV1},
  {prepareCliPrivateLabels},
  {readOwnAccountXWingPublicKey},
  {PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH},
  {materializeApiTokenApprovalProfileGrantV1},
  {API_TOKEN_FULL_GRANT_V1},
  {USAGE_PRICE_ACTION_IDS},
  tokens,
] = await Promise.all([
  source('packages/tests/src/testkit/auth.ts'),
  source('apps/cli/src/cloud/decodeJwtPayload.ts'),
  source('packages/protocol/src/crypto/keyDerivation.ts'),
  source('apps/cli/src/api/artifacts/accountArtifactStore.ts'),
  source('apps/cli/src/api/client/serverHttpBaseUrl.ts'),
  source('packages/protocol/src/actions/approvalProfileArtifactV1.ts'),
  source('apps/cli/src/api/privateLabels.ts'),
  source('apps/cli/src/api/encryption/resourceDataKey.ts'),
  source('packages/protocol/src/crypto/privateLabelRecipientCensusV1.ts'),
  source('packages/protocol/src/auth/apiTokenGrant.ts'),
  source('packages/protocol/src/auth/apiTokenGrantSchemaV1.ts'),
  source('packages/protocol/src/usage/usageActionIdsV1.ts'),
  source('packages/protocol/src/auth/accountApiTokens.ts'),
]);

const log = (step, facts = {}) => console.log(JSON.stringify({step, ...facts}));
const knownCode = value => typeof value === 'string' && /^[a-z][a-z0-9_-]+$/u.test(value) ? value : null;
let stage = 'Home preflight';
let auth;
let rootId;
let childId;
let createdRoot = false;
let accountId;
let credentials;

async function request(path, token, body) {
  const response = await fetch(new URL(path, home), {
    redirect: 'error',
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? {authorization: 'Bearer ' + token} : {}),
      ...(body === undefined ? {} : {'content-type': 'application/json'}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, data: await response.json().catch(() => null)};
}

function requireStatus(receipt, status) {
  assert.equal(receipt.status, status, knownCode(receipt.data?.error));
}

try {
  const features = await request('/v1/features');
  requireStatus(features, 200);
  const homeId = features.data.capabilities.serverIdentity.serverIdentityId;
  assert.equal(features.data.capabilities.encryption.defaultAccountMode, 'e2ee');
  assert.equal(homeId, expectedHomeId);
  log(stage, {homeId, sourceRevision});

  stage = 'create disposable encrypted Account';
  auth = await createTestAuth(home);
  accountId = readAccountIdFromToken(auth.token);
  assert(accountId);
  log(stage, {accountId, homeId});
  await createPqEnrolledTestAccount(home, homeId, auth);
  auth = await createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65');
  credentials = {token: auth.token, encryption: {
    type: 'rotatedContent',
    contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
    recoveryLocator: Buffer.from(auth.publicKeyBase64, 'base64'),
  }};
  const store = createCredentialedAccountArtifactStore(credentials, {serverIdentityId: homeId});
  const run = work => runWithServerHttpBaseUrl(home, work);
  const save = async change => {
    const saved = await run(() => executeApprovalProfileArtifactChangeV1(store, ApprovalProfileArtifactChangeV1Schema.parse(change)));
    assert(saved.ok, knownCode(saved.errorCode));
    assert(saved.profile);
    return saved.profile;
  };
  const liveAction = USAGE_PRICE_ACTION_IDS.get;
  const original = {
    name: 'C14 lifecycle profile',
    unlistedDefault: 'off',
    actions: {[liveAction]: {enabled: true}},
  };
  stage = 'save approval profile';
  const first = await save({kind: 'create', profile: original});
  log(stage, {profileId: first.id, revision: first.revision});

  stage = 'issue root and mint child';
  rootId = randomUUID();
  childId = randomUUID();
  const [rootLabel, childLabel] = await run(() => prepareCliPrivateLabels({
    endpoint: home, homeId, token: auth.token, accountId, owner: {kind: 'account', accountId},
    accountMode: 'e2ee', recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    readXWingPublicKey: () => readOwnAccountXWingPublicKey(credentials),
    labels: [
      {binding: tokens.accountApiTokenLabelBindingV1(rootId), value: 'C14 root'},
      {binding: tokens.accountApiTokenLabelBindingV1(childId), value: 'C14 embed'},
    ],
  }));
  const grant = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, first);
  const issued = await request(tokens.ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, auth.token, {
    tokenId: rootId, label: rootLabel, grant,
  });
  requireStatus(issued, 200);
  createdRoot = true;
  const root = tokens.AccountApiTokensCreateActionOutputV1Schema.parse(issued.data);
  const childInput = tokens.AccountApiTokenChildCreateRequestV1Schema.parse({
    tokenId: childId, label: childLabel, grant,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
  const minted = await request(tokens.ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, root.token, childInput);
  requireStatus(minted, 200);
  const child = tokens.AccountApiTokensCreateActionOutputV1Schema.parse(minted.data);
  assert.equal(child.apiToken.parentTokenId, rootId);
  log(stage, {rootIssued: root.apiToken.tokenId === rootId, childMinted: child.apiToken.tokenId === childId});

  const call = token => request('/v1/actions/' + liveAction, token, {v: 1, requestId: randomUUID(), input: {}});
  const working = async () => {
    const receipts = await Promise.all([call(root.token), call(child.token)]);
    for (const receipt of receipts) {
      requireStatus(receipt, 200);
      assert.equal(receipt.data?.execution?.ok, true, knownCode(receipt.data?.execution?.errorCode));
    }
    return {root: 'executed', child: 'executed'};
  };
  stage = 'original credential controls';
  log(stage, await working());

  let latest = first;
  let profile = original;
  for (const [label, patch, shouldWrite] of [
    ['encrypted rename', {name: 'C14 renamed profile'}, true],
    ['encrypted no-op before description', {}, false],
    ['encrypted description edit', {description: 'C14 revised description'}, true],
    ['encrypted no-op', {}, false],
  ]) {
    stage = label;
    profile = {...profile, ...patch};
    const saved = await save({kind: 'update', id: first.id, expectedRevision: latest.revision, profile});
    if (shouldWrite) assert.notDeepEqual(saved.revision, latest.revision);
    else assert.deepEqual(saved.revision, latest.revision);
    const reopened = await run(() => store.read(first.id));
    assert.deepEqual(readApprovalProfileArtifactV1(reopened)?.profile, profile);
    assert.deepEqual(reopened.revision, saved.revision);
    log(stage, {revision: saved.revision, revisionChanged: shouldWrite, reopened: true, ...await working()});
    latest = saved;
  }

} catch (error) {
  const code = knownCode(error?.code);
  log(stage, {failure: error?.name, code, http: error?.response?.status,
    actual: typeof error?.actual === 'number' ? error.actual : knownCode(error?.actual),
    expected: typeof error?.expected === 'number' ? error.expected : knownCode(error?.expected),
    issue: error?.issues?.map(issue => ({code: issue.code, path: issue.path}))});
  process.exitCode = 1;
} finally {
  if (createdRoot) {
    const revoked = await request(tokens.ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, auth.token, {tokenId: rootId}).catch(() => null);
    log('revoke disposable root', {status: revoked?.status, code: knownCode(revoked?.data?.error)});
  }
  if (auth) {
    const erased = await request('/v1/auth/account/delete', auth.token, {confirmation: 'DELETE'}).catch(() => null);
    log('erase disposable Account', {accountId, status: erased?.status, code: knownCode(erased?.data?.error)});
    if (erased?.status !== 200) {
      process.exitCode = 1;
    } else {
      const formerProfile = await request('/v1/account/profile', auth.token).catch(() => null);
      log('read former Profile', {accountId, status: formerProfile?.status});
      if (formerProfile?.status !== 401) process.exitCode = 1;
    }
    auth.accountSigningSeed.fill(0);
    auth.accountMachineKey.fill(0);
    credentials?.encryption.contentRoot.fill(0);
  }
}
