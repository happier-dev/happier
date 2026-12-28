/**
 * Replay Store setup-only presets with a disposable Home and the observed App SHA.
 * The stale Save witness runs with --stale-save-check. Use --check-config to validate arguments locally.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeSetupOnlyPreset.browserCli.ts --stale-save-check \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_FULL_SHA
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import type { CDPSession, Page, Request } from '@playwright/test';
import type { MachinePresetWireOutputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { TestSigningAuth } from '../auth';
import { fillSecretField } from '../uiE2e/fillSecretField';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' }, 'cas-check': { type: 'boolean' },
        'archived-check': { type: 'boolean' }, 'stale-save-check': { type: 'boolean' },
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
    const staleSaveCheck = values['stale-save-check'] === true;
    assert(!staleSaveCheck || (!values['cas-check'] && !values['archived-check']));
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        checkOnly: values['check-config'] === true, casCheck: values['cas-check'] === true,
        archivedCheck: values['archived-check'] === true, staleSaveCheck };
}

async function replay(config: ReturnType<typeof configuration>) {
    const [{ chromium }, { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureResponseV1Schema },
        { formatRecoveryKey }, { machinePresetActionEndpointPathV1, MachinePresetWireOutputSchemasV1 },
        { createTestAccountRecoveryAuth, createTestAuth }, { startTestDaemon }, { fetchMachineIdentities },
        { runCliJson }, { readLoggedCommandProcessOutcome }] = await Promise.all([
        import('@playwright/test'),
        import('@happier-dev/protocol/auth/accountErasure'),
        import('@happier-dev/protocol/auth/recoveryKey'),
        import('@happier-dev/protocol/machines/managed/machinePresetActionsV1'),
        import('../auth'),
        import('../daemon/daemon'),
        import('../machineIdentity'),
        import('../uiE2e/cliJson'),
        import('../process/spawnProcess'),
    ]);
    const { ManagedMachinePresetContentV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
    function readPresetContent(result: Extract<MachinePresetWireOutputV1<'machines.presets.get'>, { kind: 'found' }>) {
        const content = result.opened?.kind === 'opened' ? result.opened.content
            : result.preset.content.t === 'plain' ? result.preset.content.v : undefined;
        ManagedMachinePresetContentV1Schema.parse(content);
        // Keep the received values for the exact comparisons below.
        return content as ManagedMachinePresetContentV1;
    }

    function errorCode(error: unknown) {
        return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
            ? error.code : undefined;
    }

    // Stack's JavaScript recorder owns redaction and request attribution.
    const census: { createJourneyCensus: (options: {
        cdp: CDPSession;
        serverOrigin: string;
        publicOrigins: Record<string, string>;
        routeTemplates: readonly string[];
    }) => Promise<{
        start(flow: string): Promise<void>;
        setPhase(phase: string): void;
        stop(): Promise<unknown>;
    }> } | undefined = config.staleSaveCheck
        ? await import(new URL('../../../../../apps/stack/scripts/perf/journey-census.mjs', import.meta.url).href)
        : undefined;
    const requestProfiles: { door: string; finish: () => Promise<unknown> }[] = [];
    async function attachCensus(page: Page, door: string) {
        if (!census) return;
        const cdp = await page.context().newCDPSession(page);
        const trace = await census.createJourneyCensus({
            cdp, serverOrigin: config.home, publicOrigins: config.app === config.home ? {} : { app: config.app },
            routeTemplates: [profilePath, ...(['machines.presets.create', 'machines.presets.get',
                'machines.presets.list', 'machines.presets.update'] as const).map(machinePresetActionEndpointPathV1)],
        });
        await trace.start(door);
        requestProfiles.push({ door, finish: async () => {
            try { return await trace.stop(); }
            finally { await cdp.detach(); }
        } });
        return trace;
    }

    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), config.staleSaveCheck ? 'happier-store-stale-save-' : 'happier-store-setup-only-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'create a disposable Account';
    const cliOperations: { action: string; elapsedMs: number }[] = [];
    try {
        if (config.staleSaveCheck) {
            const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
            assert.equal(features.status, 200);
            assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        }
        const provisioned = await createTestAuth(config.home, { allowPlain: true });
        auth = provisioned;
        const recovery = formatRecoveryKey(provisioned.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const recovered = await createTestAccountRecoveryAuth(config.home, provisioned);
        auth = recovered;
        step = 'sign in the source CLI through Account recovery';
        const signInStart = performance.now();
        const login = await runCliJson({
            testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
            label: 'setup-only-auth', args: ['auth', ...(config.staleSaveCheck ? ['recovery-key'] : []), 'login', '--secrets-json-stdin', '--json'],
            stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }),
            timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
        });
        cliOperations.push({ action: 'auth login', elapsedMs: Math.round(performance.now() - signInStart) });
        if (!login.ok) {
            console.error(JSON.stringify({ step, code: errorCode(login.error) }));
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
            const started = performance.now();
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
            }).finally(() => cliOperations.push({ action, elapsedMs: Math.round(performance.now() - started) }));
            const code = errorCode(result.error);
            console.log(JSON.stringify({ transition: 'signed-preset-read', action, ok: result.ok,
                code, id }));
            assert(result.ok, `Signed ${action} refused: ${code ?? 'unknown'}`);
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
        if (config.staleSaveCheck) assert(machines[0].active);

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const page = await context.newPage();
        const draftTrace = await attachCensus(page, 'original-draft');
        draftTrace?.setPhase('recover-account');
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, config.staleSaveCheck
                ? { waitUntil: 'commit', timeout: 180_000 }
                : { waitUntil: 'domcontentloaded', timeout: 90_000 });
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
        await fillSecretField(input, recovery, 'the recovery key');
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the signed Account in Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        draftTrace?.setPhase('native-chrome-setup');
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
        const content = readPresetContent(found);
        assert.equal(content.name, name);
        assert.equal(content.launch, undefined);
        assert.deepEqual(content.setup?.items, [{
            kind: 'softwareRecipe',
            selection: { ref: { pluginId: 'happier.machine.recipes', recipeId: 'google-chrome', revision: '1' }, inputs: {} },
        }]);

        const appListing = (itemId: 'uptime-kuma' | 'dozzle') => '/plugins/listing?' + new URLSearchParams({
            selection: JSON.stringify({ type: 'registryItem', kind: 'app', sourceId: 'builtin:compose-catalog', itemId,
                version: 'c8fcfc5cb405fae365adeaa89f5955916aa64118' }),
        });
        if (config.archivedCheck) {
            const listing = appListing('uptime-kuma');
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
            const restoredContent = readPresetContent(restored);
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

        const updatedPath = machinePresetActionEndpointPathV1('machines.presets.update');
        const matchesPresetAction = (request: Request, path: string) => {
            const url = new URL(request.url());
            return url.origin === config.home && url.pathname === path && request.method() === 'POST';
        };
        const isUpdate = (request: Request) => matchesPresetAction(request, updatedPath);
        const parseUpdate = (raw: unknown) => {
            const parsed = MachinePresetWireOutputSchemasV1['machines.presets.update'].safeParse(raw);
            if (parsed.success) return parsed.data;
            const wrapped = raw as { result?: unknown; data?: unknown };
            return MachinePresetWireOutputSchemasV1['machines.presets.update'].parse(wrapped.result ?? wrapped.data);
        };
        if (config.staleSaveCheck) {
            step = 'prepare a different Store item in the second native editor';
            const peer = await context.newPage();
            const peerTrace = await attachCensus(peer, 'peer-draft');
            peerTrace?.setPhase('prepare-peer-draft');
            peer.setDefaultTimeout(65_000);
            const peerVisible = (id: string) => peer.getByTestId(id).filter({ visible: true }).first();
            const peerUrl = new URL(appListing('dozzle'), config.app);
            peerUrl.searchParams.set('happier_hmr', '0');
            await peer.goto(peerUrl.href, { waitUntil: 'commit', timeout: 180_000 });
            await peerVisible('store.app.listing.header').getByText('Dozzle', { exact: true }).waitFor();
            await peerVisible('store.app.listing.addToPreset').click();
            await peerVisible(`store.app.listing.addToPreset.preset.${row.id}`).click();
            await peerVisible('managed-config.setup.item.1').getByText('Dozzle', { exact: true }).waitFor();
            await peerVisible('managed-config.receipt:rename').click();
            const peerName = 'QA preset saved by second tab';
            await peerVisible('web-prompt-input').fill(peerName);
            await peerVisible('web-prompt-confirm').click();

            step = 'choose the original revision in Store and hold its selected read';
            draftTrace?.setPhase('hold-selected-preset-read');
            await open(appListing('uptime-kuma'));
            const listingHeader = visible('store.app.listing.header').getByText('Uptime Kuma', { exact: true });
            const addToPreset = visible('store.app.listing.addToPreset');
            await listingHeader.waitFor();
            await addToPreset.click();
            const option = visible(`store.app.listing.addToPreset.preset.${row.id}`);
            await option.getByText(name, { exact: true }).waitFor();

            const getPath = machinePresetActionEndpointPathV1('machines.presets.get');
            const matchesGet = (request: Request) => matchesPresetAction(request, getPath)
                && (request.postDataJSON() as { id?: string } | null)?.id === row.id;
            let releaseGet = () => {};
            const getAllowed = new Promise<void>(resolve => { releaseGet = resolve; });
            await page.route(url => url.origin === config.home && url.pathname === getPath, async route => {
                if (matchesGet(route.request())) await getAllowed;
                await route.continue().catch(() => undefined);
            });
            try {
                const opened = page.waitForRequest(matchesGet);
                void opened.catch(() => {});
                await option.click();
                await opened;

                peerTrace?.setPhase('save-peer');
                step = 'save the native peer before the Store editor receives its selected read';
                const [peerWrite] = await Promise.all([
                    peer.waitForResponse(response => isUpdate(response.request())),
                    peerVisible('managed-config.create').click(),
                ]);
                const advanced = parseUpdate(await peerWrite.json());
                assert(advanced.kind === 'saved');
                assert.equal(advanced.preset.id, row.id);
                assert.equal(advanced.preset.revision, found.preset.revision + 1);
                const latest = await readPresets('machines.presets.get', row.id);
                assert(latest.kind === 'found');
                assert.equal(latest.preset.revision, advanced.preset.revision);
                const peerContent = readPresetContent(latest);
                assert.equal(peerContent.name, peerName);
                assert.equal(peerContent.setup?.items?.length, 2);
                assert.deepEqual(peerContent.setup.items[0], content.setup?.items?.[0]);
                const peerApp = peerContent.setup.items[1];
                assert(peerApp.kind === 'app' && peerApp.definition.definition.from === 'catalogApp');
                assert.equal(peerApp.definition.definition.templateRef.itemId, 'dozzle');

                draftTrace?.setPhase('peer-revision-arrives');
                step = 'read the newer preset while retaining the original Chrome and Uptime Kuma draft';
                const selectedRead = page.waitForResponse(response => matchesGet(response.request()));
                void selectedRead.catch(() => {});
                releaseGet();
                const getSchema = MachinePresetWireOutputSchemasV1['machines.presets.get'];
                const openedPreset = getSchema.parse(await (await selectedRead).json());
                assert(openedPreset.kind === 'found');
                assert.equal(openedPreset.preset.id, row.id);
                assert.equal(openedPreset.preset.revision, advanced.preset.revision);
                assert.deepEqual(openedPreset.preset.content, latest.preset.content);
                const draftApp = visible('managed-config.setup.item.1').getByText('Uptime Kuma', { exact: true });
                const draftChrome = visible('managed-config.setup.item.0').getByText('Google Chrome', { exact: true });
                await draftApp.waitFor();
                await draftChrome.waitFor();

                draftTrace?.setPhase('refuse-stale-save');
                step = 'refuse stale Save with Review and Cancel before a preset write';
                const saveReads = page.waitForResponse(response => matchesGet(response.request()));
                void saveReads.catch(() => {});
                const staleWrites: string[] = [];
                const createPath = machinePresetActionEndpointPathV1('machines.presets.create');
                const recordWrite = (request: Request) => {
                    if (matchesPresetAction(request, createPath) || isUpdate(request)) staleWrites.push(new URL(request.url()).pathname);
                };
                page.on('request', recordWrite);
                const cancel = visible('managed-config.continuation-cancel');
                try {
                    await visible('managed-config.create').click();
                    const admission = getSchema.parse(await (await saveReads).json());
                    assert(admission.kind === 'found');
                    assert.equal(admission.preset.revision, advanced.preset.revision);
                    await visible('managed-config.error').getByText('Review', { exact: true }).waitFor();
                    await draftApp.waitFor();
                    await draftChrome.waitFor();
                    await cancel.waitFor();
                    assert.deepEqual(staleWrites, [], 'Save must reject the retained revision before a preset write');

                    step = 'cancel to the exact Store listing and verify the peer through signed Get';
                    draftTrace?.setPhase('cancel-and-signed-peer-readback');
                    await cancel.click();
                    await listingHeader.waitFor();
                    await addToPreset.waitFor();
                    const signed = await readPresets('machines.presets.get', row.id);
                    assert(signed.kind === 'found');
                    const savedContent = readPresetContent(signed);
                    assert.equal(signed.preset.revision, advanced.preset.revision);
                    assert.equal(savedContent.name, peerName);
                    assert.deepEqual(savedContent.setup, peerContent.setup);
                    assert.deepEqual(staleWrites, [], 'Cancel must leave the saved peer alone');
                    console.log(JSON.stringify({ journey: 'store-preset-read-before-save', appSha: config.appSha,
                        presetId: row.id, draftRevision: found.preset.revision, peerRevision: advanced.preset.revision,
                        resultingRevision: signed.preset.revision, reviewVisible: true, draftRetained: true,
                        returnedToListing: true, peerRetained: true, result: 'passed' }));
                } finally {
                    page.off('request', recordWrite);
                    console.log(JSON.stringify({ transition: 'stale-preset-write-count', writes: staleWrites.length }));
                }
            } finally {
                releaseGet();
            }
            return;
        }

        if (config.casCheck) {
            const presetPath = `/settings/machines/presets/${encodeURIComponent(row.id)}?${new URLSearchParams({ serverId: config.homeId })}`;
            const peer = await context.newPage();
            peer.setDefaultTimeout(65_000);
            const peerVisible = (id: string) => peer.getByTestId(id).filter({ visible: true }).first();
            step = 'draft the exact Uptime Kuma item on the saved Chrome preset';
            await open(appListing('uptime-kuma'));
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
                const saved = readPresetContent(retained);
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
        console.error(JSON.stringify({ journey: config.staleSaveCheck ? 'store-preset-read-before-save' : 'store-preset-cas',
            appSha: config.appSha, step, result: 'failed',
            errorName: error instanceof Error ? error.name : undefined, line: failure?.[1], column: failure?.[2] }));
        process.exitCode = 1;
    } finally {
        const browserCleanup = (async () => {
            for (const trace of requestProfiles) {
                try {
                    console.log(JSON.stringify({ journey: 'store-preset-requests', appSha: config.appSha,
                        door: trace.door, requests: await trace.finish(), ...(trace.door === 'original-draft' ? { cliOperations } : {}) }));
                } catch {
                    console.error(JSON.stringify({ cleanup: 'request census', door: trace.door, result: 'failed' }));
                    process.exitCode = 1;
                }
            }
            await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        })();
        if (!config.staleSaveCheck) await browserCleanup;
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
        } finally {
            await browserCleanup;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA. Choose the stale Save check on its own.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store setup-only preset configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
