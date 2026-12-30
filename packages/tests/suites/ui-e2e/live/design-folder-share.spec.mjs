import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, open, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createTestAuth, createTestAccountRecoveryAuth } from '../../../src/testkit/auth.ts';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { createEncryptedArtifactViaApi } from '../../../src/testkit/artifactApi.ts';
import { enrollAccountFromRecoverySecretV1 } from '../../../../../packages/protocol/src/crypto/accountPqEnrollment.ts';
import { formatRecoveryKey } from '../../../../../packages/protocol/src/auth/recoveryKey.ts';
import { deriveArtifactStoredKindV1 } from '../../../../../packages/protocol/src/artifacts/artifactKindV1.ts';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilityHttpHeadersV1 } from '../../../../../packages/protocol/src/clientCompatibility/accountStoredContentCompatibilityV1.ts';
import { browserStep } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser_signin_page.mjs';

import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { readStackEnvObject } from '../../../../../apps/stack/scripts/stack/stack_environment.mjs';
import { runQaBrowserSession } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser_session.mjs';
import { resolveControlledQaBrowserTarget } from '../../../../../apps/stack/scripts/utils/dev_targets/service_placement.mjs';

// Standalone live Playwright spec. Run with hstack-exec from the controller
// that owns the named Stack and place Chromium through the managed browser.
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, stack: { type: 'string' },
    'browser-target': { type: 'string' },
} });
function httpsOrigin(value) {
    const url = new URL(value);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.href, `${url.origin}/`);
    return url.origin;
}
const app = httpsOrigin(values.app);
const home = httpsOrigin(values.home);
const stackName = values.stack;
assert.ok(stackName, 'Pass the named Stack with --stack');
const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
assert.equal(features.status, 200);
const homeId = (await features.json()).capabilities?.serverIdentity?.serverIdentityId;
assert.match(homeId, /^srv_[\w-]+$/u);
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const { env: stackEnv } = await readStackEnvObject(stackName);
const browserEnv = { ...process.env, ...stackEnv };
const { target, authority } = await resolveControlledQaBrowserTarget({ stackName,
    targetName: values['browser-target'], env: browserEnv });
const url = new URL('/', app);
url.searchParams.set('server', home);
const lifecycle = new EventEmitter();
const abort = new AbortController();
const onInterrupt = () => { abort.abort(); lifecycle.emit('SIGINT'); };
const onTerminate = () => { abort.abort(); lifecycle.emit('SIGTERM'); };
let journey;
let result;
let root;
let failure;
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
try {
    await runQaBrowserSession({ target, stackName, stackBaseDir: authority.producerStackBaseDir,
        sessionName: `design-folder-share-${randomUUID()}`, url: url.href, extraUrls: [home], env: browserEnv,
        onReady(seat) {
            journey = mkdtemp(join(tmpdir(), 'design-folder-share-')).then(directory => {
                root = directory;
                return runFolderShare({ cdp: seat.cdpHttpUrl, signal: abort.signal });
            })
                .then(value => { result = value; }, error => { failure = error; })
                .finally(() => lifecycle.emit('SIGINT'));
        },
    }, { signalSource: lifecycle });
    await journey;
    if (failure) throw failure;
    assert.ok(result, 'Managed browser exited before running Folder Share');
    if (result.cleanupPassed) await rm(root, { recursive: true, force: true });
    else console.error(JSON.stringify({ row: 8, cleanupCheckpoint: join(root, 'account-checkpoint.json') }));
} finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
}

async function runFolderShare({ cdp, signal }) {
    const checkpoint = join(root, 'account-checkpoint.json');
    const file = await open(checkpoint, 'wx', 0o600);
    const accounts = [], docs = [], contexts = [];
    let browser, folder, primary, stage = 'own-browser-and-public-home';
    const log = (step, facts = {}) => console.log(JSON.stringify({ row: 8, step, ...facts }));
    const compat = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
    const safeCode = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/u.test(value) ? value : undefined;
    const request = (path, actor, method = 'GET', body) => fetch(new URL(path, home), {
        method,
        headers: { ...compat, ...(actor ? { authorization: `Bearer ${actor.auth.token}` } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    async function json(path, actor, method, data) {
        const response = await request(path, actor, method, data);
        const body = await response.json().catch(() => null);
        if (response.status !== 200) throw Object.assign(new Error('Home fixture request refused'), {
            status: response.status, code: safeCode(body?.error) ?? safeCode(body?.code),
        });
        return body;
    }
    async function save() {
        const bytes = Buffer.from(JSON.stringify({ home, accounts: accounts.map(actor => ({
            role: actor.role, id: actor.id, proofSuite: actor.proofSuite, auth: { ...actor.auth,
                accountSigningSeed: Buffer.from(actor.auth.accountSigningSeed).toString('base64'),
                ...(actor.auth.accountMachineKey ? { accountMachineKey: Buffer.from(actor.auth.accountMachineKey).toString('base64') } : {}) },
        })), artifactIds: docs.map(doc => doc.id), folderId: folder?.id }));
        try {
            await file.truncate(0);
            await file.write(bytes, 0, bytes.length, 0);
            await file.sync();
        } finally { bytes.fill(0); }
    }
    async function createActor(role, suffix) {
        stage = `create-${role}-pq-account`;
        signal?.throwIfAborted();
        const auth = await createTestAuth(home, { allowPlain: true });
        const actor = { role, auth, proofSuite: 'ed25519', username: `qarow8${role}${suffix}` };
        accounts.push(actor);
        await save();
        actor.id = (await json('/v1/account/profile', actor)).id;
        const mode = await json('/v1/account/encryption', actor);
        assert.equal(mode.mode, 'e2ee');
        assert(auth.accountMachineKey);
        const recovered = { auth: await createTestAccountRecoveryAuth(home, auth) };
        await enrollAccountFromRecoverySecretV1({ homeId, accountId: actor.id,
            recoverySecret: auth.accountSigningSeed, randomBytes, credentialIsCurrent: async () => true,
            mutate: body => json('/v1/account/encryption', recovered, 'PATCH', body) });
        actor.proofSuite = 'ml-dsa-65';
        await save();
        actor.auth = await createTestAccountRecoveryAuth(home, auth, actor.proofSuite);
        await json('/v1/account/profile', actor, 'POST', { name: role === 'owner' ? 'Row 8 Owner' : role === 'recipient' ? 'Row 8 Recipient' : 'Row 8 Outsider' });
        await json('/v1/account/username', actor, 'POST', { username: actor.username });
        await save();
        const cliHomeDir = join(root, role);
        const { serverId } = await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: home, auth: actor.auth, mode: 'dataKey' });
        const cli = await runCliJson({ testDir: root, cliHomeDir, serverUrl: home, webappUrl: app,
            env: process.env, label: `${role}-profile`, timeoutMs: null,
            args: ['account', 'profile', 'get', '--server-id', serverId, '--json'],
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true } });
        assert.equal(cli.ok, true, 'Signed CLI Profile should be available on the fixture Home');
        assert.equal(cli.data?.profile?.id ?? cli.data?.id, actor.id, 'CLI and browser must bind the same fixture Account');
        log('signed-pq-fixture-created', { role, mode: mode.mode });
        return actor;
    }

    const visible = (page, id) => page.getByTestId(id).filter({ visible: true }).last();
    const pathFor = doc => `/artifacts/${doc.id}`;
    async function navigate(page, path, query = {}) {
        signal?.throwIfAborted();
        const url = new URL(path, app);
        url.searchParams.set('server', home);
        url.searchParams.set('happier_hmr', '0');
        for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
        assert.equal((await page.goto(url.href, { waitUntil: 'commit', timeout: 45000 }))?.status(), 200);
    }
    async function newBrowserAccount(actor, phase) {
        const signInStage = `${phase}-${actor.role}-fresh-mounted-signin`;
        stage = `${signInStage}-document`;
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        contexts.push(context);
        const page = await context.newPage();
        page.setDefaultTimeout(25000);
        await navigate(page, '/restore/manual', { returnTo: '/' });
        log('mounted-restore-document', { phase, role: actor.role, status: 200 });
        stage = `${signInStage}-form`;
        await visible(page, 'restore-manual-secret-input').waitFor({ state: 'visible', timeout: actor.role === 'owner' ? 180000 : 90000 });
        stage = `${signInStage}-submit`;
        const profileStatuses = [];
        let profileMatches = false;
        const profileReply = page.waitForResponse(async response => {
            const url = new URL(response.url());
            if (url.origin !== home || url.pathname !== '/v1/account/profile' || response.request().method() !== 'GET') return false;
            profileStatuses.push(response.status());
            if (response.status() !== 200) return false;
            const profile = await response.json().catch(() => null);
            profileMatches = profile?.id === actor.id;
            return profileMatches;
        }, { timeout: 85000 }).catch(() => null);
        const driveRestore = new Function(`return args => (${browserStep})(args.step, args.key, args.options);`)();
        const restored = await page.evaluate(driveRestore, { step: 'restore',
            key: formatRecoveryKey(actor.auth.accountSigningSeed), options: { expectedHomeUrl: home, confirmHomeAliasUrl: home } });
        log('mounted-recovery', { phase, role: actor.role, landedOnHome: restored === 'home',
            ...(restored !== 'home' ? { reason: safeCode(typeof restored === 'string' ? restored : restored?.reason) } : {}) });
        assert.equal(restored, 'home');
        stage = `${signInStage}-exact-profile`;
        if (!profileMatches) await navigate(page, '/settings/account');
        const profile = await profileReply;
        log('mounted-exact-account', { phase, role: actor.role, match: profile !== null, statuses: profileStatuses });
        assert(profile);
        return { page, context };
    }
    async function ownerShare(page, doc, { filed = false } = {}) {
        const opening = `owner-${doc.label}-document`;
        stage = `${opening}-navigation`;
        await navigate(page, pathFor(doc));
        stage = `${opening}-mounted-header`;
        const start = Date.now();
        await visible(page, 'artifact:header').getByText(doc.title, { exact: true }).waitFor({ state: 'visible', timeout: 90000 });
        log('owner-mounted-document-ready', { document: doc.label, elapsedMs: Date.now() - start });
        stage = `${opening}-share-button`;
        await visible(page, 'artifact:share').click();
        stage = `${opening}-share-people-tab`;
        await visible(page, 'document-share-tab:people').waitFor({ state: 'visible' });
        stage = `${opening}-share-folder-choice`;
        await visible(page, filed ? 'document-shared-folder.current' : `document-shared-folder.option.${folder.id}`).waitFor({ state: 'visible' });
        log('owner-normal-mounted-share', { document: doc.label, filed });
    }
    async function grantFolderCommentFromShare(page, recipient) {
        const principal = `account:${recipient.id}`;
        const control = key => visible(page, `shared-folder-share:shared-folder-share-${key}`);
        const nextGrant = level => {
            const reply = page.waitForResponse(item => {
                const url = new URL(item.url());
                const request = item.request();
                return url.origin === home && url.pathname === `/v1/artifact-folders/${folder.id}/access/grants`
                    && request.method() === 'PUT' && request.postDataJSON()?.accessLevel === level;
            });
            void reply.catch(() => {});
            return reply;
        };
        const requireGrant = async (reply, level) => {
            const response = await reply;
            assert.equal(response.status(), 200);
            const body = await response.json();
            assert.equal(body.folder?.id, folder.id);
            assert(body.grants.some(grant => grant.principal.kind === 'account' && grant.principal.accountId === recipient.id
                && grant.accessLevel === level));
            assert.equal(body.prepare.length, 0);
            log('mounted-signed-folder-grant-action', { exactRecipient: true, level, status: response.status(), preparedRecipientPairs: 0 });
        };
        stage = 'owner-mounted-folder-grant-view';
        await visible(page, 'document-shared-folder.change-on-folder').click();
        await control('search').fill(recipient.username);
        const view = nextGrant('view');
        await control(`add:${principal}`).click();
        await requireGrant(view, 'view');
        stage = 'owner-mounted-folder-grant-comment';
        await control('search').fill('');
        await control(`level:${principal}`).click();
        const comment = nextGrant('comment');
        await control(`level:${principal}:comment`).click();
        await requireGrant(comment, 'comment');
    }
    async function place(page, doc, { undo = false, first = false } = {}) {
        stage = `owner-mounted-${undo ? 'undo' : 'place'}-${doc.label}`;
        const reply = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && url.pathname === `/v1/artifacts/${doc.id}/folder` && response.request().method() === 'PUT';
        });
        void reply.catch(() => {});
        await visible(page, undo ? 'document-shared-folder.undo' : `document-shared-folder.option.${folder.id}`).click();
        const response = await reply;
        assert.equal(response.status(), 200);
        const placement = await response.json();
        assert.equal(placement.folder?.id ?? null, undo ? null : folder.id);
        if (first && doc.label === 'inheritance-only') {
            assert.deepEqual(placement.prepare, [{ artifactId: doc.id, recipientAccountIds: [accounts[1].id] }]);
        }
        await visible(page, undo ? `document-shared-folder.option.${folder.id}` : 'document-shared-folder.current').waitFor({ state: 'visible' });
        if (!undo) await visible(page, 'document-shared-folder.undo').waitFor({ state: 'visible' });
        assert.equal(await visible(page, 'document-shared-folder.error').count(), 0);
        log('mounted-placement-effect', { document: doc.label, operation: undo ? 'undo' : 'place',
            status: response.status(), expectedFolder: true, preparedRecipientPairs: placement.prepare?.reduce((total, item) => total + item.recipientAccountIds.length, 0) });
    }
    async function checkDoc(page, doc, actor, access, phase) {
        stage = `mounted-${phase}-${actor.role}-${doc.label}`;
        await navigate(page, pathFor(doc));
        if (access) {
            await visible(page, 'artifact:header').getByText(doc.title, { exact: true }).waitFor({ state: 'visible', timeout: 90000 });
            await page.getByText(doc.marker, { exact: true }).filter({ visible: true }).last().waitFor({ state: 'visible' });
            assert.equal(await visible(page, 'artifact:locked').count(), 0);
        } else {
            await visible(page, 'artifact:notFound').waitFor({ state: 'visible', timeout: 90000 });
            assert.equal(await page.getByText(doc.marker, { exact: true }).count(), 0);
        }
        const response = await request(`/v1/artifacts/${doc.id}`, actor);
        const record = await response.json();
        assert.equal(response.status, access ? 200 : 404);
        if (access) {
            assert.equal(record.id, doc.id);
            assert.equal(record.encryptionMode, 'e2ee');
            assert.equal(record.access, access);
            assert.equal(record.headerVersion, doc.headerVersion);
            assert.equal(record.bodyVersion, doc.bodyVersion);
            assert.notEqual(record.body, doc.marker);
        }
        log('mounted-reader-effect', { document: doc.label, phase, role: actor.role, bodyMatched: Boolean(access),
            access: access ?? null, revision: access ? [record.headerVersion, record.bodyVersion] : null, homeStatus: response.status });
    }

    try {
        browser = await chromium.connectOverCDP(cdp, { timeout: 15000 });
        assert(browser.contexts().flatMap(context => context.pages()).every(page => ['about:blank', 'chrome://newtab/', 'chrome://new-tab-page/'].includes(page.url())));
        const features = await json('/v1/features');
        assert.equal(features.capabilities.serverIdentity.serverIdentityId, homeId);
        const suffix = randomUUID().replaceAll('-', '').slice(0, 7);
        const owner = await createActor('owner', suffix);
        const recipient = await createActor('recipient', suffix);
        const outsider = await createActor('outsider', suffix);
        assert.equal(new Set(accounts.map(actor => actor.id)).size, 3);
        stage = 'owner-recipient-relationship';
        await json('/v1/friends/add', owner, 'POST', { uid: recipient.id });
        await json('/v1/friends/add', recipient, 'POST', { uid: owner.id });
        await json('/v1/friends/add', owner, 'POST', { uid: recipient.id });
        await json('/v1/friends/add', recipient, 'POST', { uid: owner.id });

        stage = 'genuine-signed-e2ee-doc-producer';
        for (const label of ['direct-plus-inherited', 'inheritance-only']) {
            const doc = { label, id: randomUUID(), title: `Folder QA ${label} ${suffix}`, marker: `Signed cold ${label} ${suffix}` };
            docs.push(doc);
            await save();
            const header = { kind: 'markdown', title: doc.title };
            const written = await createEncryptedArtifactViaApi({ baseUrl: home, homeId, token: owner.auth.token, artifactId: doc.id,
                headerJson: header, bodyJson: { body: `# Cold read\n\n${doc.marker}` }, kind: deriveArtifactStoredKindV1(header),
                cliAccessKey: buildTestAccountCliAuthCredentials({ auth: owner.auth, mode: 'dataKey' }) });
            assert.equal(written.id, doc.id);
            assert.equal(written.encryptionMode, 'e2ee');
            assert(written.body && !written.body.includes(doc.marker));
            Object.assign(doc, { headerVersion: written.headerVersion, bodyVersion: written.bodyVersion });
            log('genuine-pq-doc-write', { document: label, encrypted: true, revision: [doc.headerVersion, doc.bodyVersion] });
        }
        stage = 'signed-empty-folder-fixture';
        folder = await json('/v1/artifact-folders', owner, 'POST', { name: `Shared QA ${suffix}` });
        await save();

        const [direct, inherited] = docs;
        const ownerUi = await newBrowserAccount(owner, 'initial');
        await ownerShare(ownerUi.page, direct);
        stage = 'owner-mounted-direct-view-grant';
        await visible(ownerUi.page, 'document-share-search').fill(recipient.username);
        await visible(ownerUi.page, `document-share-add:account:${recipient.id}`).click();
        await visible(ownerUi.page, `document-share-grant-account:${recipient.id}`).waitFor({ state: 'visible' });
        await visible(ownerUi.page, 'document-share-search').fill('');
        assert.equal((await json(`/v1/artifacts/${direct.id}`, recipient)).access, 'view');
        const prior = await request(`/v1/artifacts/${inherited.id}`, recipient);
        assert.equal(prior.status, 404);
        await prior.arrayBuffer();
        log('mounted-direct-view-grant', { direct: 'view', inheritanceOnly: 'not_found' });
        await place(ownerUi.page, direct, { first: true });
        const folderPage = await ownerUi.context.newPage();
        folderPage.setDefaultTimeout(25000);
        await ownerShare(folderPage, direct, { filed: true });
        await grantFolderCommentFromShare(folderPage, recipient);
        await folderPage.close();
        const inheritedOwnerPage = await ownerUi.context.newPage();
        inheritedOwnerPage.setDefaultTimeout(25000);
        await ownerShare(inheritedOwnerPage, inherited);
        const ownerPages = [[ownerUi.page, direct], [inheritedOwnerPage, inherited]];
        await place(inheritedOwnerPage, inherited, { first: true });

        const first = await newBrowserAccount(recipient, 'after-place');
        for (const doc of docs) await checkDoc(first.page, doc, recipient, 'comment', 'after-place');
        await first.context.close();
        for (const [page, doc] of ownerPages) await place(page, doc, { undo: true });

        const undone = await newBrowserAccount(recipient, 'after-undo');
        await checkDoc(undone.page, direct, recipient, 'view', 'after-undo');
        await checkDoc(undone.page, inherited, recipient, null, 'after-undo');
        await undone.context.close();
        for (const [page, doc] of ownerPages) await place(page, doc);

        const cold = await newBrowserAccount(recipient, 'after-refile');
        for (const doc of docs) await checkDoc(cold.page, doc, recipient, 'comment', 'after-refile');
        await cold.context.close();
        const other = await newBrowserAccount(outsider, 'after-refile');
        for (const doc of docs) await checkDoc(other.page, doc, outsider, null, 'after-refile');
        await other.context.close();
    } catch (error) {
        primary = { stage, name: error.name, code: safeCode(error.code), status: error.status };
        log('mounted-stopped', primary);
        process.exitCode = 1;
    } finally {
        const cleanup = async (label, run) => {
            try {
                const result = await run();
                log('cleanup', { subject: label, ...result });
                if (!result.ok) process.exitCode = 1;
            } catch (error) {
                log('cleanup', { subject: label, ok: false, name: error.name, code: safeCode(error.code) });
                process.exitCode = 1;
            }
        };
        for (const context of contexts) await cleanup('owned-context', async () => { await context.close(); return { ok: true }; });
        if (browser) await cleanup('owned-cdp-client', async () => { await browser.close(); return { ok: true }; });
        const owner = accounts[0];
        if (owner) for (const doc of docs) await cleanup(doc.label, async () => {
            const removed = await request(`/v1/artifacts/${doc.id}`, owner, 'DELETE');
            const readback = await request(`/v1/artifacts/${doc.id}`, owner);
            await Promise.all([removed.arrayBuffer(), readback.arrayBuffer()]);
            return { ok: [200, 404].includes(removed.status) && readback.status === 404, status: removed.status, readback: readback.status };
        });
        for (const actor of accounts) await cleanup(actor.role, async () => {
            const recovery = { auth: await createTestAccountRecoveryAuth(home, actor.auth, actor.proofSuite) };
            const deleted = await request('/v1/auth/account/delete', recovery, 'POST', { confirmation: 'DELETE' });
            const readback = await request('/v1/account/profile', actor);
            await Promise.all([deleted.arrayBuffer(), readback.arrayBuffer()]);
            actor.erased = deleted.status === 200 && readback.status === 401;
            return { ok: actor.erased, status: deleted.status, readback: readback.status };
        });
        await file.close();
        if (accounts.every(actor => actor.erased)) await unlink(checkpoint);
    }
    const cleanupPassed = accounts.every(actor => actor.erased);
    log('mounted-terminal', { journeyPassed: !primary, cleanupPassed, exit: process.exitCode ?? 0 });
    return { cleanupPassed };
}
