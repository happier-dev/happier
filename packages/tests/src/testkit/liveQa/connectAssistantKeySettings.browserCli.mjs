/**
 * Run a signed API key Settings journey against an approved committed-source App and E2EE Home.
 * Supply --app-url, --app-sha, --home-url, --home-sha, --journey=family|manual, and --account-report.
 * Run through hstack-exec with the source runtime loader and TSX_TSCONFIG_PATH=apps/cli/tsconfig.runtime.json.
 * --check-config validates arguments without contacting the Home.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { readConnectCensusConfig, requireTestModule as require, loadTestSource as load } from './connectAssistantCensusConfig.mjs';

const config = readConnectCensusConfig({ journey: { type: 'string' }, 'account-report': { type: 'string' } });
const app = config.origin('app-url');
const home = config.origin('home-url');
const appRevision = config.revision('app-sha');
const homeRevision = config.revision('home-sha');
const journey = config.values.journey;
const report = config.values['account-report'];
assert(journey === 'family' || journey === 'manual', 'Supply --journey=family or --journey=manual');
assert(report, 'Supply --account-report');
if (config.checkOnly) {
    console.info('Connect key Settings configuration valid. No live operations ran.');
    process.exit(0);
}

const { chromium, expect } = require('@playwright/test');
const { createTestAuth, createTestAccountRecoveryAuth, createPqEnrolledTestAccount } = await load('packages/tests/src/testkit/auth.ts');
const { buildAuthBootstrapStorageSnapshot } = await load('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts');
const { readAccountIdFromToken } = await load('apps/cli/src/cloud/decodeJwtPayload.ts');
const { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_CONFIRMATION_V1 } = await load('packages/protocol/src/auth/accountErasure.ts');
const log = (step, data = {}) => console.info(JSON.stringify({ step, ...data }));
const timeout = { timeout: 40_000 };
let phase = 'read Home identity';
let auth;
let accountId;
let homeId;
let browser;
let page;

const byId = id => page.getByTestId(id).filter({ visible: true }).first();
const click = id => byId(id).click(timeout);
const headers = token => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const post = (path, token, body) => fetch(new URL(path, home), { method: 'POST', headers: headers(token), body: JSON.stringify(body) });

async function openKeySettings() {
    const root = new URL('/', app);
    root.searchParams.set('server', home);
    root.searchParams.set('happier_hmr', '0');
    const signedProfile = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === home && url.pathname === '/v1/account/profile' && response.status() === 200;
    }, { timeout: 55_000 });
    void signedProfile.catch(() => {});
    await page.goto(root.href, { waitUntil: 'domcontentloaded' });
    await signedProfile;
    await click('app-rail:settings');
    await byId('settings-sidebar.item.account').or(byId('settings-catalog-page-item.account')).first().click(timeout);
    await expect(byId('settings-account-identity')).toBeVisible(timeout);
    const keys = byId('settings-account-api-tokens');
    if (!await keys.isVisible()) await click('settings-account-more-security');
    await keys.click(timeout);
}

async function familyEdit(enrolled) {
    const tokens = await load('packages/protocol/src/auth/accountApiTokens.ts');
    const { API_TOKEN_FULL_GRANT_V1 } = await load('packages/protocol/src/auth/apiTokenGrantSchemaV1.ts');
    const { ACTION_ID_FAMILIES_V1 } = await load('packages/protocol/src/actions/actionIds.ts');
    const { USAGE_PRICE_ACTION_IDS } = await load('packages/protocol/src/usage/usageActionIdsV1.ts');
    const { deriveAccountContentRootV2 } = await load('packages/protocol/src/crypto/keyDerivation.ts');
    const { prepareCliPrivateLabels } = await load('apps/cli/src/api/privateLabels.ts');
    const { readOwnAccountXWingPublicKey } = await load('apps/cli/src/api/encryption/resourceDataKey.ts');
    const { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } = await load('packages/protocol/src/crypto/privateLabelRecipientCensusV1.ts');
    const { runWithServerHttpBaseUrl } = await load('apps/cli/src/api/client/serverHttpBaseUrl.ts');
    const member = USAGE_PRICE_ACTION_IDS.get;
    const family = Object.entries(ACTION_ID_FAMILIES_V1).find(([, members]) => members.includes(member))?.[0];
    assert(family);
    const tokenId = randomUUID();
    const credentials = { token: auth.token, encryption: { type: 'rotatedContent',
        contentRoot: deriveAccountContentRootV2(enrolled.accountSigningSeed), recoveryLocator: Buffer.from(enrolled.publicKeyBase64, 'base64') } };
    const [label] = await runWithServerHttpBaseUrl(home, () => prepareCliPrivateLabels({
        endpoint: home, homeId, token: auth.token, accountId, owner: { kind: 'account', accountId },
        accountMode: 'e2ee', recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
        readXWingPublicKey: () => readOwnAccountXWingPublicKey(credentials),
        labels: [{ binding: tokens.accountApiTokenLabelBindingV1(tokenId), value: 'Legacy Usage family' }],
    }));
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [family], ids: [] } };
    const issued = await post(tokens.ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, auth.token, { tokenId, label, grant });
    assert.equal(issued.status, 200);
    const created = tokens.AccountApiTokensCreateActionOutputV1Schema.parse(await issued.json());
    assert.deepEqual(created.apiToken.grant.actions, grant.actions);
    const useMember = async () => {
        const result = await post('/v1/actions/' + member, created.token, { v: 1, requestId: randomUUID(), input: {} });
        assert.equal(result.status, 200);
        assert.equal((await result.json()).execution?.ok, true);
    };
    await useMember();
    const openEdit = async () => {
        await openKeySettings();
        await click(`settings-api-tokens-row:${tokenId}`);
        await click('settings-api-token-edit-access');
    };
    phase = 'save Approve without changing the family';
    await openEdit();
    const approve = byId('api-token-grant-approve');
    await expect(approve).not.toBeChecked(timeout);
    await approve.click(timeout);
    await expect(approve).toBeChecked(timeout);
    const updated = page.waitForResponse(response => new URL(response.url()).origin === home
        && new URL(response.url()).pathname === tokens.ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1
        && response.request().method() === 'POST');
    void updated.catch(() => {});
    await click('settings-api-tokens-edit-save');
    const receipt = await updated;
    assert.equal(receipt.status(), 200);
    assert.deepEqual(receipt.request().postDataJSON().grant.actions, grant.actions);
    assert.equal(receipt.request().postDataJSON().grant.approve, true);
    phase = 'reopen saved access and call the member with the original bearer';
    await openEdit();
    await expect(approve).toBeChecked(timeout);
    await useMember();
    log('family preserved on edit and reopen', { family, member });
}

async function manualPicker(enrolled) {
    const { buildTestAccountCliAuthCredentials } = await load('packages/tests/src/testkit/cliAuth.ts');
    const { createEncryptedArtifactViaApi } = await load('packages/tests/src/testkit/artifactApi.ts');
    const { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } = await load('packages/protocol/src/actions/approvalProfileArtifactV1.ts');
    const { deriveArtifactStoredKindV1 } = await load('packages/protocol/src/artifacts/artifactKindV1.ts');
    const action = 'artifact.list';
    const profile = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
        profile: { name: 'Census profile', unlistedDefault: 'off', actions: { [action]: { enabled: true } } } });
    const header = buildApprovalProfileArtifactHeaderV1(profile);
    await createEncryptedArtifactViaApi({ baseUrl: home, token: auth.token, homeId, artifactId: randomUUID(),
        kind: deriveArtifactStoredKindV1(header), headerJson: header, bodyJson: { body: JSON.stringify(profile) },
        cliAccessKey: buildTestAccountCliAuthCredentials({ auth: enrolled, mode: 'dataKey' }) });

    phase = 'enter the manual key Actions picker';
    await openKeySettings();
    await byId('settings-api-tokens-rail-create').or(byId('settings-api-tokens-empty-create')).first().click(timeout);
    await byId('settings-api-tokens-create-label').fill('Census unsaved key', timeout);
    await click('settings-api-tokens-access:limited');
    await click('settings-api-tokens-create-continue');
    const search = byId('api-token-grant-actions-picker.search');
    let requests = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === home) requests.push([request.method(), url.pathname]);
    });
    await click('api-token-grant-actions');
    const open = byId('api-token-grant-actions-choice:open');
    if (await open.isVisible()) await open.click(timeout);
    else await click('api-token-grant-actions-choice:custom');
    await expect(search).toBeVisible(timeout);
    const pickerRows = page.locator('[data-testid^="action-picker.action:"]');
    const mountedOnOpen = await pickerRows.count();
    assert(mountedOnOpen > 0);
    // Use the same post-gesture observation window for open, edits and cancel.
    await delay(750);
    assert(!requests.some(([, path]) => /catalog|plugin/.test(path)), 'Picker open made a catalog request');
    log('manual picker open', { requests: requests.map(([method, path]) => ({ method, resource: /artifacts/.test(path) ? 'artifact' : 'other' })) });

    phase = 'search, filter and toggle without a Home request';
    requests = [];
    await search.fill(action.split('.')[0], timeout);
    const reads = byId('api-token-grant-actions-picker.filter:reads');
    await reads.click(timeout);
    await expect(reads).toBeChecked(timeout);
    const item = byId(`action-picker.action:${action}`);
    await expect(item).toBeVisible(timeout);
    const checked = await item.getAttribute('aria-checked');
    await item.click(timeout);
    await expect(item).toHaveAttribute('aria-checked', String(checked !== 'true'), timeout);
    const mountedAfterFilter = await pickerRows.count();
    await search.fill('', timeout);
    await delay(750);
    assert.equal(requests.length, 0);
    log('manual picker search, filter and toggle', { requestCount: requests.length, mountedOnOpen, mountedAfterFilter });

    phase = 'cancel without writing a key';
    requests = [];
    await click('api-token-grant-picker-done');
    await click('settings-api-tokens-create-back');
    const modal = byId('settings-api-tokens-create-modal');
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click(timeout);
    await expect(modal).toBeHidden(timeout);
    await delay(750);
    assert.equal(requests.length, 0);
    log('manual picker cancel', { requestCount: requests.length });
}

try {
    const features = (await (await fetch(home + '/v1/features')).json()).capabilities;
    homeId = features.serverIdentity.serverIdentityId;
    assert(homeId);
    assert.equal(features.encryption.defaultAccountMode, 'e2ee');
    log('runtime', { app, appRevision, home, homeRevision, homeId, journey });
    phase = 'enroll a disposable Account';
    const created = await createTestAuth(home);
    auth = created;
    accountId = readAccountIdFromToken(created.token);
    await appendFile(report, `- ${journey} Account \`${accountId}\` created on Home \`${homeId}\`.\n`);
    const { auth: enrolled } = await createPqEnrolledTestAccount(home, homeId, created);
    auth = enrolled;
    auth = await createTestAccountRecoveryAuth(home, enrolled, 'ml-dsa-65');
    const storage = buildAuthBootstrapStorageSnapshot({ serverUrl: home, serverIdentityId: homeId, auth, mode: 'dataKey', storageScope: '' });
    browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(({ origin, storage }) => {
        if (location.origin !== origin || sessionStorage.getItem('connect-key-qa-bootstrapped')) return;
        for (const [key, value] of Object.entries(storage.localStorage)) localStorage.setItem(key, value);
        for (const [key, value] of Object.entries(storage.sessionStorage)) sessionStorage.setItem(key, value);
        sessionStorage.setItem('connect-key-qa-bootstrapped', '1');
    }, { origin: app, storage });
    page = await context.newPage();
    page.on('response', async response => {
        const url = new URL(response.url());
        if (url.origin === app && (url.pathname.endsWith('.bundle') || url.pathname.startsWith('/_expo/static/js/web/'))) {
            log('App bundle', { path: url.pathname, status: response.status(), delta: await response.headerValue('x-metro-delta-id') });
        }
    });
    phase = 'prepare signed journey fixture';
    await (journey === 'family' ? familyEdit(enrolled) : manualPicker(enrolled));
} catch (error) {
    log('journey failed', { phase, error: error?.name, pathname: page && new URL(page.url()).pathname });
    process.exitCode = 1;
} finally {
    await browser?.close().catch(() => { log('browser close failed'); process.exitCode = 1; });
    if (auth) {
        try {
            const result = await post(ACCOUNT_ERASURE_HTTP_PATH_V1, auth.token, { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 });
            const former = await fetch(home + '/v1/account/profile', { headers: headers(auth.token) });
            log('retirement', { accountId, erasure: result.status, formerProfile: former.status });
            await appendFile(report, `- ${journey} Account \`${accountId}\` erasure returned ${result.status}, former Profile ${former.status}.\n`);
            if (result.status !== 200 || former.status !== 401) process.exitCode = 1;
        } catch (error) {
            log('retirement failed', { accountId, error: error?.name });
            process.exitCode = 1;
        }
    }
}
