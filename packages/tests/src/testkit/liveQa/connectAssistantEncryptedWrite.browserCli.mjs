/**
 * Run a connected assistant's encrypted writes against an approved committed-source App and E2EE Home.
 * Supply --app-url, --app-sha, --home-url and --home-sha.
 * Run with the source runtime loader and TSX_TSCONFIG_PATH=apps/cli/tsconfig.json. The CLI and daemon run from this checkout.
 * --check-config validates arguments without contacting the Home.
 *
 * One bearer writes to an Artifact another Account shared with it: through Inbox approval, again after its rules
 * change, and not at all once the person withdraws encrypted access.
 * --team-operator-cli-home=DIR runs the same journey on an Artifact shared with a whole Team: a teammate reads every
 * outcome, and a person outside the Team can't. DIR is the signed-in CLI home of a person who may create Teams on the Home.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { readConnectCensusConfig, requireTestModule as require, loadTestSource as load } from './connectAssistantCensusConfig.mjs';

const config = readConnectCensusConfig({ 'team-operator-cli-home': { type: 'string' } });
const operatorCliHome = config.values['team-operator-cli-home'];
const app = config.origin('app-url');
const home = config.origin('home-url');
const appRevision = config.revision('app-sha');
const homeRevision = config.revision('home-sha');
if (config.checkOnly) {
    console.info('Connect encrypted write configuration valid. No live operations ran.');
    process.exit(0);
}

const { chromium, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 60_000 });
const { createTestAuth, createTestAccountRecoveryAuth, createTestTerminalAuth, createPqEnrolledTestAccount } = await load('packages/tests/src/testkit/auth.ts');
const { seedCliAuthForTestAccount } = await load('packages/tests/src/testkit/cliAuth.ts');
const { startTestDaemon } = await load('packages/tests/src/testkit/daemon/daemon.ts');
const { addFriend, setUsername } = await load('packages/tests/src/testkit/socialFriends.ts');
const { runCliJson } = await load('packages/tests/src/testkit/uiE2e/cliJson.ts');
const { gotoCommittedWithRetries } = await load('packages/tests/src/testkit/uiE2e/pageNavigation.ts');
const { buildAuthBootstrapStorageSnapshot } = await load('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts');
const { installAuthBootstrapStorageSnapshot } = await load('packages/tests/src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts');
const { readAccountIdFromToken } = await load('apps/cli/src/cloud/decodeJwtPayload.ts');
const { connectRemoteMcpClient, createRemoteMcpOutputRedaction } = await load('apps/cli/src/mcp/bridges/connectRemoteMcpClient.ts');
const { ACTION_EXECUTE_TOOL_NAME } = await load('packages/protocol/src/actions/actionInvokeInput.ts');
const { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, AccountApiTokensListActionOutputV1Schema } = await load('packages/protocol/src/auth/accountApiTokens.ts');
const { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_CONFIRMATION_V1 } = await load('packages/protocol/src/auth/accountErasure.ts');

const log = (step, data = {}) => console.info(JSON.stringify({ step, ...data }));
/** A tool or CLI answer can carry private content, so only a plain code is ever printed. */
const code = value => typeof value === 'string' && /^[a-z][a-z0-9_]+$/u.test(value) ? value : undefined;
const slow = { timeout: 120_000 };
const header = { v: 1, kind: 'prompt_doc.v2', title: 'Shared document' };
const body = markdown => JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 });
const canary = `connect-encrypted-write-${randomUUID()}`;
const texts = { original: 'Original content', approved: `${canary}-approved`, refreshed: `${canary}-refreshed`, withdrawn: `${canary}-withdrawn` };
const testDir = await mkdtemp(join(tmpdir(), 'happier-connect-encrypted-write-'));
const accounts = [];
let phase = 'read Home identity';
let homeId;
let daemon;
let browser;
let remote;
let redaction;

const signed = (token, path, input) => fetch(new URL(path, home), { method: input === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }) });

async function createPerson(role) {
    phase = `enroll the ${role}`;
    const created = await createTestAuth(home);
    const account = { id: readAccountIdFromToken(created.token), token: created.token };
    accounts.push(account);
    log('Account created', { role, accountId: account.id, homeId });
    // An Account whose erasure fails can still be retired after this process ends.
    account.erasureFile = join(testDir, `erase-${account.id}.token`);
    await writeFile(account.erasureFile, account.token, { mode: 0o600 });
    const { auth: enrolled } = await createPqEnrolledTestAccount(home, homeId, created);
    const auth = await createTestAccountRecoveryAuth(home, enrolled, 'ml-dsa-65');
    account.token = auth.token;
    await writeFile(account.erasureFile, account.token, { mode: 0o600 });
    const directory = join(testDir, role);
    const cliHomeDir = join(directory, 'home');
    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
    const { machineId } = await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: home, mode: 'dataKey',
        auth: await createTestTerminalAuth(home, enrolled, 'ml-dsa-65'), expectedHomeServerIdentityId: homeId });
    return { auth, id: account.id, token: auth.token, machineId, directory, cliHomeDir, ...cliActions(directory, cliHomeDir) };
}

function cliActions(directory, cliHomeDir) {
    const invoke = (id, input) => runCliJson({ testDir: directory, cliHomeDir, serverUrl: home, webappUrl: app, env: process.env,
        label: `${id}-${randomUUID()}`, args: ['actions', 'invoke', id, '--server-id', homeId, '--input-json', JSON.stringify(input), '--yes', '--json'],
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1] });
    const action = async (id, input) => {
        const answer = await invoke(id, input);
        if (!answer.ok) log('Action refused', { id, code: code(answer.error?.code), detail: code(answer.error?.details?.code ?? answer.error?.details?.reason) });
        assert(answer.ok, `${id} was refused with ${code(answer.error?.code)}`);
        return answer.data;
    };
    return { invoke, action };
}

/** The owner shares their own Artifact with a friend. */
async function shareBetweenFriends(owner, requester) {
    for (const person of [requester, owner]) await setUsername(home, person.token, `cw${randomBytes(6).toString('hex')}`);
    await addFriend(home, owner.token, requester.id);
    await addFriend(home, requester.token, owner.id);
    const { artifactId } = await owner.action('artifact.create', { header, body: body(texts.original) });
    await owner.action('artifact.access.grants.set', { artifactId, accessLevel: 'edit', principal: { kind: 'account', accountId: requester.id } });
    return artifactId;
}

/** The owner shares their Artifact with the whole Team; the requester edits it as a member. */
async function shareWithTeam(owner, requester) {
    const directory = join(testDir, 'operator');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const { id: teamId } = await cliActions(directory, operatorCliHome).action('teams.create', { v: 1, name: 'Encrypted write Team',
        requestKey: randomUUID(), initialOwnerAccountId: owner.id });
    await owner.action('teams.members.add', { v: 1, teamId, role: 'member', accountId: requester.id, historyAccess: 'all_existing' });
    const { artifactId } = await owner.action('artifact.create', { header, body: body(texts.original) });
    await owner.action('artifact.access.grants.set', { artifactId, accessLevel: 'edit', principal: { kind: 'team', teamId } });
    const { artifact } = await requester.action('artifact.get', { artifactId });
    assert(artifact.body === body(texts.original), 'A Team member reads the shared Artifact');
    log('A Team member reads the encrypted Artifact shared with the Team');
    return artifactId;
}

/** The person joins encrypted content to a Limited connection that follows their own profile. */
async function connectWithProfile(page, profileId) {
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const resource = `${home}/mcp`;
    let authorizationCode;
    const callback = createServer((request, reply) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) return reply.writeHead(404).end();
        authorizationCode = url.searchParams.get('code');
        reply.writeHead(200, { 'cache-control': 'no-store' }).end('Connected');
    });
    callback.listen(0, '127.0.0.1');
    await once(callback, 'listening');
    try {
        const redirectUri = `http://127.0.0.1:${callback.address().port}/callback`;
        const registration = await fetch(`${home}/oauth/mcp/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ client_name: 'Encrypted write journey', redirect_uris: [redirectUri] }) });
        assert.equal(registration.status, 201);
        const { client_id: clientId } = await registration.json();
        const authorize = new URL('/oauth/mcp/authorize', home);
        authorize.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, resource, state,
            scope: 'mcp:tools', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
        // A shared Home can name another App. The App under test continues the request the Home issued.
        const issued = await fetch(authorize, { redirect: 'manual' });
        assert.equal(issued.status, 302);
        const landing = new URL(issued.headers.get('location'), home);
        assert.equal(landing.searchParams.get('server'), home);
        await gotoCommittedWithRetries(page, new URL(landing.pathname + landing.search, app).href);
        await page.getByTestId('mcp-oauth-consent-limited').click(slow);
        await page.getByTestId('api-token-grant-actions').click();
        await page.getByTestId(`api-token-grant-actions-choice:profile:${profileId}`).click(slow);
        await page.getByTestId('mcp-oauth-consent-step-done').click();
        const encrypted = page.getByTestId('mcp-oauth-consent-encrypted-content').and(page.getByRole('switch'));
        await expect(encrypted).not.toBeChecked();
        await encrypted.click();
        await expect(encrypted).toBeChecked();
        await page.getByTestId('mcp-oauth-consent-connect').click();
        await page.waitForURL(url => url.href.startsWith(redirectUri));
        assert(authorizationCode, 'Consent returned an authorization code');
        const exchange = await fetch(`${home}/oauth/mcp/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
            client_id: clientId, redirect_uri: redirectUri, code: authorizationCode, code_verifier: verifier, resource }) });
        assert.equal(exchange.status, 200);
        return await exchange.json();
    } finally {
        callback.closeAllConnections();
        await new Promise(resolve => callback.close(resolve));
    }
}

async function encryptedWrites() {
    const requester = await createPerson('requester');
    const owner = await createPerson('owner');
    const outsider = operatorCliHome ? await createPerson('outsider') : undefined;
    phase = operatorCliHome ? 'share an encrypted Artifact with a Team' : 'share an encrypted Artifact between friends';
    const artifactId = await (operatorCliHome ? shareWithTeam : shareBetweenFriends)(owner, requester);
    const stored = async (person, id) => {
        const response = await signed(person.token, `/v1/artifacts/${encodeURIComponent(id)}`);
        assert.equal(response.status, 200);
        const artifact = await response.json();
        assert.equal(artifact.encryptionMode, 'e2ee');
        return artifact;
    };
    await stored(owner, artifactId);
    /** The owner's own CLI opens the document, so every outcome is read outside the assistant's connection. */
    const read = async () => (await owner.action('artifact.get', { artifactId })).artifact;

    phase = 'start the requester’s Machine and save a profile that asks first';
    daemon = await startTestDaemon({ testDir: requester.directory, happyHomeDir: requester.cliHomeDir, requireMachineControlReady: true, env: {
        ...process.env, CI: '1', HAPPIER_HOME_DIR: requester.cliHomeDir, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: app,
        HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' } });
    const { profileChange } = await requester.action('actions.policy.set', { profileChange: { kind: 'create', profile: {
        name: 'Encrypted write journey', unlistedDefault: 'off',
        actions: { 'artifact.update': { enabled: true, approvalRequiredSurfaces: ['mcp'] } } } } });
    const profileId = profileChange.id;
    // The Account itself allows the Action, so only the profile can ask.
    await requester.action('actions.policy.set', { actionId: 'artifact.update', audience: 'mcp', mode: 'allowed' });

    phase = 'connect with encrypted content';
    browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(60_000);
    page.setDefaultNavigationTimeout(180_000);
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ serverUrl: home, serverIdentityId: homeId,
        auth: requester.auth, mode: 'dataKey', storageScope: '' }));
    const open = async path => {
        const url = new URL(path, app);
        url.searchParams.set('serverId', homeId);
        url.searchParams.set('happier_hmr', '0');
        await gotoCommittedWithRetries(page, url.href);
    };
    const root = await connectWithProfile(page, profileId);
    const readGrant = async () => {
        const response = await signed(requester.token, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, {});
        assert.equal(response.status, 200);
        const { tokens } = AccountApiTokensListActionOutputV1Schema.parse(await response.json());
        return tokens.find(token => token.tokenId === root.token_id)?.grant;
    };
    const connected = await readGrant();
    assert.equal(connected?.oauth?.encryptedContent, 'via_home');
    assert.equal(connected.approvalProfile?.profileId, profileId);

    const remoteConfig = { transport: 'http', url: `${home}/mcp`, headers: { authorization: `Bearer ${root.access_token}` },
        redactionValues: [root.access_token] };
    redaction = createRemoteMcpOutputRedaction(remoteConfig);
    remote = await connectRemoteMcpClient(remoteConfig, redaction);
    const write = async text => {
        const { revision } = await read();
        const answer = await remote.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId: 'artifact.update',
            machineId: requester.machineId, input: { artifactId, expectedRevision: revision, header, body: body(text) } } });
        assert.equal(answer.content?.[0]?.type, 'text');
        const result = JSON.parse(answer.content[0].text);
        return { outcome: answer.isError ? code(result.errorCode) ?? 'untyped refusal' : 'written', details: result.details, before: revision };
    };

    phase = 'hold the encrypted write until Inbox approval';
    const held = await write(texts.approved);
    assert.equal(held.outcome, 'approval_required');
    const approvalId = held.details?.artifactId;
    assert(approvalId, 'The held write names its approval');
    assert.deepEqual((await read()).revision, held.before);
    const pending = await stored(requester, approvalId);
    assert(!JSON.stringify(pending).includes(canary) && !Buffer.from(pending.body, 'base64').includes(canary), 'Home holds the write encrypted');
    await open('/inbox');
    await page.getByTestId(`inbox.approval.${approvalId}`).click(slow);
    await page.getByTestId('approvals.approve').click();
    await expect.poll(async () => (await read()).body === body(texts.approved)).toBe(true);
    log('Inbox approval applied the encrypted write');
    if (outsider) {
        phase = 'keep the write from a person outside the Team';
        assert.equal((await signed(outsider.token, `/v1/artifacts/${encodeURIComponent(artifactId)}`)).status, 404);
        const answer = await outsider.invoke('artifact.get', { artifactId });
        assert(!answer.ok || !answer.data?.artifact, 'The outsider opens nothing');
        log('A person outside the Team can’t read it');
    }

    phase = 'change the connection’s rules';
    await open(`/settings/actions/profiles/${encodeURIComponent(profileId)}/artifact.update`);
    await page.getByTestId('settings-actions:action:artifact.update:target:mcp:mode:allowed').click(slow);
    await page.getByTestId('settings-actions:approval-profile-draft:save').click();
    await page.getByTestId('web-modal-confirm').click();
    await expect.poll(async () => {
        const grant = await readGrant();
        return { asks: grant?.actionPolicy?.['artifact.update']?.approvalRequiredSurfaces?.includes('mcp') === true,
            sameConsent: grant?.oauth?.encryptedContentProof === connected.oauth.encryptedContentProof };
    }).toEqual({ asks: false, sameConsent: true });

    phase = 'write again with the same token after the rules change';
    const refreshed = await write(texts.refreshed);
    assert.equal(refreshed.outcome, 'written');
    assert((await read()).body === body(texts.refreshed), 'The owner reads the second write');
    log('The same token wrote again after its rules changed');

    phase = 'withdraw encrypted access in Manage';
    await open(`/settings/account/api-tokens/${encodeURIComponent(root.token_id)}`);
    const encrypted = page.getByTestId('settings-api-token-detail-encrypted-content').and(page.getByRole('switch'));
    await expect(encrypted).toBeChecked(slow);
    await encrypted.click();
    await expect.poll(async () => (await readGrant())?.oauth?.encryptedContent).toBe(undefined);

    phase = 'refuse the next write and leave the Artifact unchanged';
    const refused = await write(texts.withdrawn);
    assert.equal(refused.outcome, 'e2ee_machine_required');
    const unchanged = await read();
    assert.deepEqual(unchanged.revision, refused.before);
    assert(unchanged.body === body(texts.refreshed), 'The refused write left the Artifact as it was');
    log('Withdrawal refused the next write and left the Artifact unchanged');
}

async function erase(account) {
    const request = () => signed(account.token, ACCOUNT_ERASURE_HTTP_PATH_V1, { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 });
    let erased = await request();
    for (let retry = 0; erased.status === 503 && retry < 4; retry += 1) {
        await delay(15_000);
        erased = await request();
    }
    const former = await signed(account.token, '/v1/account/profile');
    const refusal = erased.ok ? undefined : await erased.json().catch(() => undefined);
    log('retirement', { accountId: account.id, erasure: erased.status, refusal: code(refusal?.error ?? refusal?.code), formerProfile: former.status });
    assert(erased.status === 200 && former.status === 401);
}

try {
    const features = (await (await fetch(`${home}/v1/features`)).json()).capabilities;
    homeId = features.serverIdentity.serverIdentityId;
    assert(homeId);
    assert.equal(features.encryption.defaultAccountMode, 'e2ee');
    log('runtime', { app, appRevision, home, homeRevision, homeId });
    await encryptedWrites();
} catch (error) {
    // Playwright and CLI messages can include the bearer, the OAuth callback or the document.
    log('journey failed', { phase, error: error?.name, actual: code(error?.actual), expected: code(error?.expected),
        line: /EncryptedWrite\.browserCli\.mjs:(\d+)/u.exec(error?.stack ?? '')?.[1] });
    process.exitCode = 1;
} finally {
    for (const [name, close] of [['assistant connection', () => remote?.close()], ['output redaction', () => redaction?.close()],
        ['browser', () => browser?.close()], ['daemon', () => daemon?.stop()], ...accounts.map(account => ['Account', () => erase(account)])]) {
        try { await close(); } catch (error) {
            log(`${name} cleanup failed`, { error: error?.name });
            process.exitCode = 1;
            if (name === 'Account') phase = 'retained';
        }
    }
    if (phase === 'retained') log('Erasure sign-ins kept for cleanup', { testDir });
    else await rm(testDir, { recursive: true, force: true });
}
