import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { machinePresetActionEndpointPathV1, MachinePresetWireOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { fetchMachineIdentities } from '../machineIdentity';
import { runCliJson } from '../uiE2e/cliJson';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' }, 'cas-check': { type: 'boolean' }, 'archived-check': { type: 'boolean' },
    } });
    const origin = (value: string | undefined) => {
        const url = new URL(value ?? '');
        assert.equal(url.href, url.origin + '/');
        assert(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)));
        return url.origin;
    };
    const homeId = values['home-id'] ?? '';
    const appSha = values['app-sha'] ?? '';
    assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        checkOnly: values['check-config'] === true, casCheck: values['cas-check'] === true, archivedCheck: values['archived-check'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-setup-only-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'create a disposable Account';
    try {
        const provisioned = await createTestAuth(config.home, { allowPlain: true });
        auth = provisioned;
        const recovery = formatRecoveryKey(provisioned.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const recovered = await createTestAccountRecoveryAuth(config.home, provisioned);
        auth = recovered;
        step = 'sign in the source CLI through Account recovery';
        const login = await runCliJson({
            testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
            label: 'setup-only-auth', args: ['auth', 'login', '--secrets-json-stdin', '--json'],
            stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }),
            timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
        });
        if (!login.ok) {
            console.error(JSON.stringify({ step, code: login.error?.code }));
            assert(login.ok);
        }
        step = 'read the disposable Account Profile';
        const ownProfile = await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        const { id: accountId } = await ownProfile.json();
        assert(typeof accountId === 'string' && accountId);

        async function readPresets(action: 'machines.presets.list', id?: never): Promise<ReturnType<typeof MachinePresetWireOutputSchemasV1['machines.presets.list']['parse']>>;
        async function readPresets(action: 'machines.presets.get', id: string): Promise<ReturnType<typeof MachinePresetWireOutputSchemasV1['machines.presets.get']['parse']>>;
        async function readPresets(action: 'machines.presets.list' | 'machines.presets.get', id?: string) {
            const result = await runCliJson({
                testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
                label: `${action}-${randomUUID()}`, acceptedExitCodes: [1], args: ['actions', 'invoke', action, '--input-json',
                    JSON.stringify({ homeId: config.homeId, ...(id ? { id } : {}) }), '--json'], timeoutMs: null,
                launchOptions: { preferSourceEntrypoint: true },
            }).catch(error => {
                const outcome = readLoggedCommandProcessOutcome(error);
                const missingOwner = error instanceof Error && error.message.includes('Source runtime workspace owner is missing');
                console.error(JSON.stringify({ transition: 'signed-preset-read-failed', action,
                    exitCode: outcome?.exitCode, signal: outcome?.signal, missingOwner }));
                throw error;
            });
            console.log(JSON.stringify({ transition: 'signed-preset-read', action, ok: result.ok,
                code: result.error?.code, id }));
            assert(result.ok, `Signed ${action} refused: ${result.error?.code ?? 'unknown'}`);
            const data = result.data as { execution?: { result: unknown } } | undefined;
            return MachinePresetWireOutputSchemasV1[action].parse(data?.execution?.result ?? data);
        }
        step = 'read the initial signed Account preset list';
        const initialPresets = await readPresets('machines.presets.list');
        assert(initialPresets.kind === 'listed' && initialPresets.presets.length === 0);
        step = 'enroll a disposable Machine for the Software declaration';
        const daemonEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
        delete daemonEnv.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHome, requireMachineControlReady: true, env: daemonEnv });
        const machines = await fetchMachineIdentities({ baseUrl: config.home, token: recovered.token });
        assert.equal(machines.length, 1);

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const page = await context.newPage();
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        step = 'mount the manual recovery field';
        const manual = visible('restore-open-manual');
        const input = visible('restore-manual-secret-input');
        await manual.or(input).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await input.fill(recovery);
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the signed Account in Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        step = 'open Google Chrome from the actual Discover Software shelf';
        await open('/plugins?view=discover');
        await visible('store.discover.directory.chrome.add.add').click();
        step = 'confirm the exact Chrome listing header';
        await visible('store.software.listing.header').getByText('Google Chrome', { exact: true }).waitFor();
        step = 'open Add to a preset on the actual Chrome listing';
        const writes: string[] = [];
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.origin !== config.home || request.method() !== 'POST') return;
            if (['/v1/machines/presets/create', '/v1/actions/machines.presets.create'].includes(url.pathname)) writes.push('preset-create');
            else if (/machines\.(setup\.apply|managed\.acquire)|deployments\.(publish|environments\.create)|secrets\.create/.test(url.pathname)) writes.push(url.pathname);
        });
        await visible('store.software.listing.addToPreset').click();
        step = 'choose New preset from the Chrome listing';
        await visible('store.software.listing.addToPreset.new').click();
        step = 'wait for the return control in the Store preset handoff';
        const cancel = visible('store.preset.new.cancel');
        await cancel.waitFor();
        step = 'read the mounted provider choices inside the preset handoff';
        const picker = visible('managed-picker');
        const providerState = page.getByTestId(/^managed-picker\.provisioners\./).filter({ visible: true })
            .or(visible('managed-picker.empty')).or(visible('managed-picker.unavailable')).first();
        await providerState.waitFor();
        const providerChoices = await picker.getByTestId(/^managed-picker\.provisioners\./).filter({ visible: true }).count();
        const setupOnly = visible('managed-picker.setup-only');
        const setupOnlyAvailable = await setupOnly.isVisible();
        step = 'cancel back to the exact listing and read signed presets again';
        await cancel.click();
        await visible('store.software.listing.addToPreset').waitFor();
        assert.deepEqual(await readPresets('machines.presets.list'), initialPresets);
        assert.deepEqual(writes, []);
        console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
            step: 'provider-picker-observed', providerChoices, setupOnlyAvailable, canCancel: true, writes }));
        step = 'offer a new setup-only preset without choosing a provider';
        assert(setupOnlyAvailable, 'New preset must offer the canonical provider-free setup editor');

        step = 'open the setup-only editor and verify it remains inert before saving';
        await visible('store.software.listing.addToPreset').click();
        await visible('store.software.listing.addToPreset.new').click();
        await setupOnly.click();
        step = 'read the seeded Chrome item from the native setup editor';
        const chromeSetup = visible('managed-config.setup.item.0');
        try {
            await chromeSetup.getByText('Google Chrome', { exact: true }).waitFor();
        } finally {
            console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
                step, path: new URL(page.url()).pathname, chromeItem: await chromeSetup.isVisible(),
                save: await visible('managed-config.create').isVisible(),
                cancel: await visible('managed-config.continuation-cancel').isVisible() }));
        }
        await visible('managed-config.continuation-cancel').waitFor();
        assert.deepEqual(writes, []);

        step = 'save the exact Chrome item through the existing preset writer';
        const name = 'QA Chrome setup';
        await visible('managed-config.receipt:rename').click();
        await visible('web-prompt-input').fill(name);
        await visible('web-prompt-confirm').click();
        step = 'submit the named setup-only preset and return to its listing';
        await visible('managed-config.create').click();
        await visible('store.software.listing.header').getByText('Google Chrome', { exact: true }).waitFor();
        await visible('store.software.listing.addToPreset').waitFor();
        assert.deepEqual(writes, ['preset-create']);

        step = 'read back the exact sealed setup through signed CLI';
        const listed = await readPresets('machines.presets.list');
        assert(listed.kind === 'listed' && listed.presets.length === 1);
        const [row] = listed.presets;
        const found = await readPresets('machines.presets.get', row.id);
        assert(found.kind === 'found');
        assert.equal(found.preset.id, row.id);
        assert.deepEqual(found.preset.owner, { kind: 'account', accountId });
        assert.equal(found.preset.controller, undefined);
        assert.equal(found.preset.controllerPoolId, undefined);
        const content = found.opened?.kind === 'opened' ? found.opened.content
            : found.preset.content.t === 'plain' ? found.preset.content.v : undefined;
        assert(content);
        assert.equal(content.name, name);
        assert.equal(content.launch, undefined);
        assert.deepEqual(content.setup?.items, [{
            kind: 'softwareRecipe',
            selection: { ref: { pluginId: 'happier.machine.recipes', recipeId: 'google-chrome', revision: '1' }, inputs: {} },
        }]);

        if (config.archivedCheck) {
            const app = { type: 'registryItem', kind: 'app', sourceId: 'builtin:compose-catalog', itemId: 'uptime-kuma',
                version: 'c8fcfc5cb405fae365adeaa89f5955916aa64118' };
            const listing = '/plugins/listing?' + new URLSearchParams({ selection: JSON.stringify(app) });
            const native = `/settings/machines/presets/${encodeURIComponent(row.id)}?${new URLSearchParams({ serverId: config.homeId })}`;
            const picker = visible('store.app.listing.addToPreset');
            const exactPreset = visible(`store.app.listing.addToPreset.preset.${row.id}`);
            const header = visible('store.app.listing.header').getByText('Uptime Kuma', { exact: true });
            const approved = visible('actions.confirmation-review.decision-approve');
            const archivedBanner = visible('machine-preset.archived');
            const canRestore = visible('machine-preset.archived.action');

            step = 'confirm the active exact preset appears in the native Store chooser';
            await open(listing);
            await header.waitFor();
            await picker.click();
            await exactPreset.getByText(name, { exact: true }).waitFor();

            step = 'archive the exact preset in its native detail user flow';
            await open(native);
            await visible('machine-preset.detail.archive').click();
            await approved.or(archivedBanner).first().waitFor();
            if (await approved.isVisible()) await approved.click();
            await archivedBanner.waitFor();
            await canRestore.waitFor();
            const archived = await readPresets('machines.presets.get', row.id);
            assert(archived.kind === 'found' && typeof archived.preset.archivedAt === 'number');
            assert(archived.preset.revision > found.preset.revision);

            step = 'wait for Store to read its collection and retire the archived target';
            await open(listing);
            await header.waitFor();
            const collectionPath = machinePresetActionEndpointPathV1('machines.presets.list');
            const listResponse = page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === config.home && url.pathname === collectionPath && response.status() === 200;
            });
            void listResponse.catch(() => {});
            await picker.click();
            const result = MachinePresetWireOutputSchemasV1['machines.presets.list'].parse(await (await listResponse).json());
            assert(result.kind === 'listed');
            assert(result.presets.every(preset => preset.id !== row.id || typeof preset.archivedAt === 'number'));
            const newPreset = visible('store.app.listing.addToPreset.new');
            await newPreset.waitFor();
            await exactPreset.waitFor({ state: 'hidden' });
            await newPreset.click();
            await visible('store.preset.new.cancel').click();
            await header.waitFor();
            assert.deepEqual(await readPresets('machines.presets.get', row.id), archived);

            step = 'use native Restore and reopen the same exact Store choice';
            await open(native);
            await canRestore.click();
            await approved.or(visible('machine-preset.detail.archive')).first().waitFor();
            if (await approved.isVisible()) await approved.click();
            await visible('machine-preset.detail.archive').waitFor();
            const restored = await readPresets('machines.presets.get', row.id);
            assert(restored.kind === 'found');
            assert.equal(restored.preset.archivedAt, undefined);
            assert(restored.preset.revision > archived.preset.revision);
            const restoredContent = restored.opened?.kind === 'opened' ? restored.opened.content
                : restored.preset.content.t === 'plain' ? restored.preset.content.v : undefined;
            assert.deepEqual(restoredContent, content);
            await open(listing);
            await header.waitFor();
            await picker.click();
            await exactPreset.getByText(name, { exact: true }).waitFor();
            assert.deepEqual(writes, ['preset-create']);
            console.log(JSON.stringify({ journey: 'store-archived-preset', appSha: config.appSha, presetId: row.id,
                archivedRevision: archived.preset.revision, restoredRevision: restored.preset.revision,
                hiddenAfterArchive: true, cancelReturned: true, originalContentRetained: true, returnedAfterRestore: true, result: 'passed' }));
            return;
        }

        if (config.casCheck) {
            const presetPath = `/settings/machines/presets/${encodeURIComponent(row.id)}?${new URLSearchParams({ serverId: config.homeId })}`;
            const peer = await context.newPage();
            peer.setDefaultTimeout(65_000);
            const peerVisible = (id: string) => peer.getByTestId(id).filter({ visible: true }).first();
            const updatedPath = machinePresetActionEndpointPathV1('machines.presets.update');
            const isUpdate = (request: { url(): string; method(): string }) => {
                const url = new URL(request.url());
                return url.origin === config.home && url.pathname === updatedPath && request.method() === 'POST';
            };
            const parseUpdate = (raw: unknown) => {
                const parsed = MachinePresetWireOutputSchemasV1['machines.presets.update'].safeParse(raw);
                if (parsed.success) return parsed.data;
                const wrapped = raw as { result?: unknown; data?: unknown };
                return MachinePresetWireOutputSchemasV1['machines.presets.update'].parse(wrapped.result ?? wrapped.data);
            };

            step = 'draft the exact Uptime Kuma item on the saved Chrome preset';
            const selectedApp = { type: 'registryItem', kind: 'app', sourceId: 'builtin:compose-catalog', itemId: 'uptime-kuma',
                version: 'c8fcfc5cb405fae365adeaa89f5955916aa64118' };
            await open('/plugins/listing?' + new URLSearchParams({ selection: JSON.stringify(selectedApp) }));
            await visible('store.app.listing.header').getByText('Uptime Kuma', { exact: true }).waitFor();
            await visible('store.app.listing.addToPreset').click();
            await visible(`store.app.listing.addToPreset.preset.${row.id}`).click();
            const draftApp = visible('managed-config.setup.item.1').getByText('Uptime Kuma', { exact: true });
            await draftApp.waitFor();
            await visible('managed-config.setup.item.0').getByText('Google Chrome', { exact: true }).waitFor();
            const beforeRace = await readPresets('machines.presets.get', row.id);
            assert(beforeRace.kind === 'found');
            assert.equal(beforeRace.preset.revision, found.preset.revision);

            step = 'prepare a rename of the same preset in a second tab';
            const peerUrl = new URL(presetPath, config.app);
            peerUrl.searchParams.set('happier_hmr', '0');
            await peer.goto(peerUrl.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
            await peerVisible('machine-preset.edit').click();
            await peerVisible('managed-config.receipt:rename').click();
            const newName = 'QA preset saved by second tab';
            await peerVisible('web-prompt-input').fill(newName);
            await peerVisible('web-prompt-confirm').click();

            step = 'hold the first tab native update at transport with the original revision';
            let releaseUpdate: (proceed: boolean) => void = () => {};
            const updateAllowed = new Promise<boolean>(resolve => { releaseUpdate = resolve; });
            let appSaves = 0;
            await page.route(url => url.origin === config.home && url.pathname === updatedPath, async route => {
                if (!isUpdate(route.request())) return route.continue();
                appSaves++;
                if (await updateAllowed) await route.continue();
                else await route.abort();
            });
            try {
                const outgoing = page.waitForRequest(isUpdate);
                void outgoing.catch(() => {});
                await visible('managed-config.create').click();
                const originalRequest = (await outgoing).postDataJSON();
                assert.equal(originalRequest.id, row.id);
                assert.equal(originalRequest.expectedRevision, found.preset.revision);
                step = 'commit the newer revision through the second native editor';
                const [peerWrite] = await Promise.all([
                    peer.waitForResponse(response => isUpdate(response.request())),
                    peerVisible('managed-config.create').click(),
                ]);
                const advanced = parseUpdate(await peerWrite.json());
                assert(advanced.kind === 'saved');
                assert(advanced.preset.revision > found.preset.revision);
                const latest = await readPresets('machines.presets.get', row.id);
                assert(latest.kind === 'found');
                assert.equal(latest.preset.revision, advanced.preset.revision);

                step = 'complete the held save and observe the owner conflict with the draft and Review';
                const refused = page.waitForResponse(response => isUpdate(response.request()));
                void refused.catch(() => {});
                releaseUpdate(true);
                assert.deepEqual(parseUpdate(await (await refused).json()),
                    { kind: 'conflict', currentRevision: advanced.preset.revision });
                const errorNotice = visible('managed-config.error');
                await errorNotice.getByText('Review', { exact: true }).waitFor();
                await draftApp.waitFor();
                const cancel = visible('managed-config.continuation-cancel');
                await cancel.waitFor();
                await cancel.click();
                await visible('store.app.listing.addToPreset').waitFor();
                const retained = await readPresets('machines.presets.get', row.id);
                assert(retained.kind === 'found');
                assert.equal(retained.preset.revision, advanced.preset.revision);
                const saved = retained.opened?.kind === 'opened' ? retained.opened.content
                    : retained.preset.content.t === 'plain' ? retained.preset.content.v : undefined;
                assert(saved);
                assert.equal(saved.name, newName);
                assert.deepEqual(saved.setup, content.setup);
                assert.equal(appSaves, 1);
                console.log(JSON.stringify({ journey: 'store-preset-cas', appSha: config.appSha, accountId,
                    presetId: row.id, draftRevision: found.preset.revision, currentRevision: retained.preset.revision,
                    uiReview: true, draftRetained: true, noRetry: true, returnedToListing: true, result: 'passed' }));
            } finally {
                releaseUpdate(false);
                await peer.close();
            }
            return;
        }

        step = 'reopen the saved native preset with its Edit action';
        await open(`/settings/machines/presets/${encodeURIComponent(row.id)}?${new URLSearchParams({ serverId: config.homeId })}`);
        await visible('machine-preset.detail').getByText(name, { exact: true }).first().waitFor();
        await visible('machine-preset.edit').waitFor();
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await visible('store.software.listing.addToPreset').or(visible('store.discover.directory.chrome.add.add')).first().waitFor();
        assert.deepEqual(writes, ['preset-create']);
        console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
            presetId: row.id, result: 'passed' }));
    } catch (error) {
        const failure = error instanceof Error ? error.stack?.split('\n').find(line =>
            line.trimStart().startsWith('at ') && line.includes('storeSetupOnlyPreset.browserCli.ts:'))?.match(/storeSetupOnlyPreset\.browserCli\.ts:(\d+):(\d+)/) : undefined;
        console.error(JSON.stringify({ journey: 'store-preset-cas', step, result: 'failed',
            errorName: error instanceof Error ? error.name : undefined, line: failure?.[1], column: failure?.[2] }));
        process.exitCode = 1;
    } finally {
        await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        await daemon?.stop().catch(() => { console.error('Disposable daemon stop failed.'); process.exitCode = 1; });
        try {
            if (auth) {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                const erase = () => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                let response = await erase();
                if (response.status === 401 || response.status === 403) {
                    await response.body?.cancel();
                    const recovered = await createTestAccountRecoveryAuth(config.home, auth, 'ml-dsa-65');
                    headers.Authorization = `Bearer ${recovered.token}`;
                    response = await erase();
                }
                assert.equal(response.status, 200);
                assert.equal((await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' })).status, 401);
                const retired = AccountErasureResponseV1Schema.parse(await response.json());
                console.log(JSON.stringify({ transition: 'account-retirement', status: retired.status, formerCredential: 401 }));
                assert.equal(retired.status, 'deleted', 'Terminal Account erasure still owed');
            }
            await rm(testDir, { recursive: true, force: true });
        } catch {
            console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
            process.exitCode = 1;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store setup-only preset configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
