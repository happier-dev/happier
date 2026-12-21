import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '../../../../protocol/src/auth/accountSignIns.ts';
import { USAGE_QUERY_ACTION_ID_V1 } from '../../../../protocol/src/usage/usageActionIdsV1.ts';

// Each fixture entry supplies a completed Session, its observed period and its
// receipt totals. The native Agent and Home must produce the accounting.
const { values } = parseArgs({ options: {
    app: { type: 'string' },
    home: { type: 'string' },
    'browser-endpoint': { type: 'string' },
    'app-revision': { type: 'string' },
    'cli-home': { type: 'string' },
    fixture: { type: 'string' },
    'check-config': { type: 'boolean' },
    'plans-only': { type: 'boolean' },
} });

const invoke = promisify(execFile);
const cliEntry = resolve('apps/cli/src/index.ts');
const runtime = resolve('packages/cli-common/registerSourceRuntime.mjs');
const approver = fileURLToPath(new URL('./providers-muse-recipient-usage.spec.mjs', import.meta.url));
let stage = 'configuration';

if (values['check-config']) {
    console.log('usage-native-session-readback');
} else {
    try {
        await replay();
    } catch (error) {
        console.error(JSON.stringify({ journey: 'usage-native-session-readback', stage, error: error.name }));
        process.exitCode = 1;
    }
}

async function replay() {
    const app = new URL(values.app);
    const home = new URL(values.home);
    assert.equal(home.protocol, 'https:');
    assert(app.protocol === 'https:' || (app.protocol === 'http:' && app.hostname.endsWith('.localhost')));
    assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);
    const occurrences = JSON.parse(await readFile(values.fixture, 'utf8'));
    assert(Array.isArray(occurrences) && occurrences.length > 0);
    for (const { session, startMs, endMs, tokens, events } of occurrences) {
        assert(typeof session === 'string' && session.length > 0);
        assert(Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs < endMs);
        assert(Number.isSafeInteger(tokens) && tokens > 0 && Number.isSafeInteger(events) && events > 0);
    }

    const env = {
        ...process.env, HAPPIER_HOME_DIR: resolve(values['cli-home']), HAPPIER_NO_BROWSER_OPEN: '1',
        TSX_TSCONFIG_PATH: resolve('apps/cli/tsconfig.runtime.json'),
    };
    const cliArgs = ['--conditions=happier-source', '--import', runtime, cliEntry];
    async function cli(...args) {
        try {
            const { stdout } = await invoke(process.execPath, [...cliArgs, '--server-url', home.origin, ...args, '--json'], { env });
            return JSON.parse(stdout.trim().split('\n').at(-1));
        } catch (error) {
            const result = error.stdout?.trim().split('\n').at(-1);
            let code;
            try { code = JSON.parse(result)?.error?.code; } catch { /* No structured envelope. */ }
            const failure = new Error('Signed CLI command failed');
            failure.cause = typeof code === 'string' && /^[a-z0-9_]+$/i.test(code) ? code : undefined;
            throw failure;
        }
    }

    stage = 'signed-usage';
    const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
    assert.equal(features.status, 200);
    const descriptor = (await features.json()).homeConnectionDescriptor;
    assert.equal(new URL(descriptor.canonicalServerUrl).origin, home.origin);
    const { homeServerIdentityId: serverId } = descriptor;
    const profile = await cli('account', 'profile', 'get', '--server-id', serverId);
    const accountId = profile.data?.profile?.id ?? profile.data?.id;
    assert(profile.ok && accountId);
    const signed = await cli('actions', 'invoke', USAGE_QUERY_ACTION_ID_V1, '--server-id', serverId,
        '--request-id', randomUUID(), '--input-json', JSON.stringify({
            queries: occurrences.map(({ session, startMs, endMs }) => ({
                session, period: { startMs, endMs }, includeQuota: false, includeCoach: false,
                includeTranscriptEvidence: false, includeWorkEvidence: false,
            })),
        }));
    const slices = (signed.data?.execution?.result ?? signed.data?.result ?? signed.data)?.results;
    assert(signed.ok && slices?.length === occurrences.length);
    for (const [index, occurrence] of occurrences.entries()) {
        assert.equal(slices[index].accounting?.totals?.eventCount, occurrence.events);
        assert.equal(slices[index].accounting?.totals?.tokens?.total, occurrence.tokens);
    }

    console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage, exactSessions: slices.length }));
    const { chromium } = createRequire(resolve('packages/tests/package.json'))('playwright');
    const browser = values['browser-endpoint']
        ? await chromium.connect(values['browser-endpoint'])
        : await chromium.launch();
    let page;
    let browserAuthorization;
    let runFailed = false;
    const storageScope = 'native-usage-replay-' + randomUUID();
    const route = (pathname, params = {}) => {
        const url = new URL(pathname, app);
        url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0',
            happier_storage_scope: storageScope, ...params });
        return url.href;
    };
    try {
        stage = 'product-pairing';
        page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home.origin && url.pathname === '/v1/account/profile' && response.status() === 200;
        }, { timeout: 180_000 });
        void signedProfile.catch(() => undefined);
        await page.goto(route('/restore/show-qr'), { waitUntil: 'commit' });
        const more = page.getByTestId('restore-requester-link-details').first();
        const offerInput = page.getByTestId('restore-requester-link-value').first();
        await more.or(offerInput).first().waitFor({ timeout: 120_000 });
        if (!(await offerInput.isVisible())) await more.click();
        const approval = spawn(process.execPath, ['--conditions=happier-source', '--import', runtime, approver,
            '--home', home.origin, '--approve-offer-from-stdin', serverId], { env, stdio: ['pipe', 'pipe', 'ignore'] });
        const termination = once(approval, 'close');
        const output = text(approval.stdout);
        approval.stdin.on('error', () => {});
        approval.stdin.end(await offerInput.inputValue());
        const [[exit], outcome] = await Promise.all([termination, output]);
        assert.equal(exit, 0);
        assert.equal(JSON.parse(outcome.trim().split('\n').at(-1)).success, true);
        const signedResponse = await signedProfile;
        assert.equal((await signedResponse.json()).id, accountId);
        browserAuthorization = await signedResponse.request().headerValue('authorization');
        assert.match(browserAuthorization, /^Bearer /u);
        console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage, sameAccount: true }));

        stage = 'mounted-usage';
        for (const occurrence of occurrences) {
            stage = 'mounted-usage';
            const view = layoutId => route('/settings/usage', { layoutId, metric: 'tokens',
                ...(layoutId === 'plans' && occurrence.plan?.allowance ? { allowance: JSON.stringify(occurrence.plan.allowance) } : {}),
                scope: JSON.stringify({ session: occurrence.session, period: { startMs: occurrence.startMs, endMs: occurrence.endMs } }) });
            const expected = new Set([new Intl.NumberFormat('en-US').format(occurrence.tokens),
                new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(occurrence.tokens)]);
            const board = page.getByTestId('usage-page').filter({ visible: true }).first();
            const waitForTotal = async () => {
                await page.getByTestId('usage-page.header').first().waitFor({ timeout: 120_000 });
                await board.getByText(new RegExp(
                    [...expected].map(label => label.replaceAll('.', '[.]')).join('|'),
                )).filter({ visible: true }).first().waitFor({ timeout: 120_000 });
            };
            if (values['plans-only']) {
                await page.goto(view('plans'), { waitUntil: 'commit' });
                await inspectPlan(page, board, occurrence.plan);
                continue;
            }
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.goto(view('overview'), { waitUntil: 'commit' });
            await waitForTotal();
            await page.setViewportSize({ width: 390, height: 844 });
            await waitForTotal();
            await page.reload({ waitUntil: 'commit' });
            await waitForTotal();
            const scopes = {};
            for (const layoutId of ['sources', 'agents', 'work', 'plans']) {
                stage = layoutId;
                const read = page.waitForResponse(response => {
                    const url = new URL(response.url());
                    const request = response.request();
                    return url.origin === home.origin && url.pathname.startsWith('/v2/usage/')
                        && response.ok() && (request.postData() ?? '').includes(occurrence.session);
                }, { timeout: 90_000 });
                void read.catch(() => undefined);
                await page.goto(view(layoutId), { waitUntil: 'commit' });
                await board.locator('[data-testid^="usage-area.widget.' + layoutId + '"]').first()
                    .waitFor({ timeout: 90_000 });
                await read;
                scopes[layoutId] = true;
            }
            if (occurrence.plan) await inspectPlan(page, board, occurrence.plan);
            console.log(JSON.stringify({ journey: 'usage-native-session-readback', appRevision: values['app-revision'],
                tokens: occurrence.tokens, events: occurrence.events, desktop: true, phoneReopen: true, scopes }));
        }
        stage = 'alert-settings';
        await page.goto(route('/settings/session/provider-limits'), { waitUntil: 'commit' });
        await page.getByTestId('settings-usage-alerts-pace').first().waitFor({ timeout: 90_000 });
        console.log(JSON.stringify({ journey: 'usage-native-session-readback', alerts: true }));
    } catch (error) {
        runFailed = true;
        throw error;
    } finally {
        if (browserAuthorization) {
            try {
                const signedOut = await fetch(new URL(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, home), {
                    method: 'POST', headers: { authorization: browserAuthorization, 'content-type': 'application/json' },
                    body: '{}', redirect: 'error',
                });
                assert.equal(signedOut.status, 200);
                const former = await fetch(new URL('/v1/account/profile', home), {
                    headers: { authorization: browserAuthorization }, redirect: 'error',
                });
                assert.equal(former.status, 401);
                console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'device-retirement', former: 401 }));
            } catch (error) {
                console.error(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'device-retirement', error: error.name }));
                if (!runFailed) process.exitCode = 1;
            }
        }
        await browser.close().catch(error => {
            console.error(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'browser-close', error: error.name }));
            if (!runFailed) process.exitCode = 1;
        });
    }
}

async function inspectPlan(page, board, plan) {
    for (const width of [1440, 390]) {
        stage = 'plan-details';
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        const resets = board.locator('[data-testid$=".resets"]').filter({ visible: true }).first();
        const fit = board.locator('[data-testid$=".planFit"]').filter({ visible: true }).first();
        await board.getByTestId('usage-page.header').first().waitFor({ timeout: 90_000 });
        const capacity = board.locator('[data-testid*=".body.window."][data-testid$=".freshness"]:visible');
        const meter = plan.allowance
            ? board.locator('[data-testid*=' + JSON.stringify('.body.window.' + plan.allowance.profileId + '.') + ']')
            : capacity;
        await resets.waitFor({ timeout: 60_000 });
        const planTitle = board.getByText('Plan fit', { exact: true }).filter({ visible: true }).first();
        if (await planTitle.count() > 0) await planTitle.scrollIntoViewIfNeeded();
        await fit.waitFor({ timeout: 45_000 }).catch(() => undefined);
        const pending = resets.locator('[data-testid$=".waiting"]:visible');
        const resetList = resets.locator('[data-testid$=".next"], [data-testid$=".week"], [data-testid$=".timeline"]');
        const calendar = resets.locator('[data-testid$=".calendarExport"]:visible').first();
        const header = board.locator('[data-testid^="usage-page.header."][data-testid$=".detail"]:visible').first();
        if (await header.isVisible()) await header.click();
        const notice = await board.innerText();
        if (await header.isVisible()) await header.click();
        console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'plan-mounted', width,
            provider: plan.providerLabel, resets: await resets.isVisible(), fit: await fit.isVisible(),
            selectedMeter: await meter.count() > 0, pendingEmpty: await pending.count() === 0,
            resetVisible: await resetList.count() > 0, calendar: await calendar.isVisible(),
            paceWithheld: /reading is old|not enough readings|no pace yet|waiting for a new reading/i.test(notice),
            attributionWithheld: /isn.t tied to these accounts|plan value can.t be worked out/i.test(notice) }));
        if (width === 1440 && plan.calendar && await calendar.isVisible()) {
            const download = page.waitForEvent('download', { timeout: 45_000 });
            void download.catch(() => undefined);
            await calendar.click();
            const file = await download.catch(() => null);
            const calendarFile = file ? await text(await file.createReadStream()) : '';
            const eventTimes = calendarFile.match(/^DTSTART(?:;[^:]*)?:(.+)$/gm) ?? [];
            const matched = (plan.resets ?? []).filter(epoch => {
                const utc = new Date(epoch).toISOString().replaceAll('-', '').replaceAll(':', '').replace(/\.\d+Z$/, 'Z');
                return eventTimes.some(time => time.includes(utc));
            }).length;
            console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'calendar',
                provider: plan.providerLabel, downloaded: calendarFile.startsWith('BEGIN:VCALENDAR'), matched }));
        }
        if (!(await fit.isVisible())) continue;
        const plans = fit.locator('[data-testid$=".plans-header"]:visible').first();
        if (await plans.isVisible() && (await plans.getAttribute('aria-expanded')) !== 'true') await plans.click();
        const details = (plan.allowance
            ? fit.locator('[data-testid$=' + JSON.stringify('.' + plan.allowance.profileId + '.details-header') + ']')
            : fit.locator('[data-testid$=".details-header"]').filter({ hasText: new RegExp(plan.providerLabel, 'i') }))
            .filter({ visible: true }).first();
        await details.waitFor({ timeout: 30_000 }).catch(() => undefined);
        if (!(await details.isVisible())) {
            console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage, width,
                provider: plan.providerLabel, selectedRow: false,
                visibleRows: await fit.locator('[data-testid$=".details-header"]:visible').count() }));
            continue;
        }
        await details.click();
        const attrs = await details.getAttribute('data-testid');
        const prefix = attrs.slice(0, -'.details-header'.length);
        const planRow = fit.getByTestId(prefix);
        const billing = planRow.getByTestId(prefix + '.billing');
        await billing.waitFor({ timeout: 15_000 }).catch(() => undefined);
        const current = await planRow.innerText();
        const headerDetails = board.locator('[data-testid^="usage-page.header."][data-testid$=".detail"]:visible').first();
        if (await headerDetails.isVisible()) await headerDetails.click();
        const pageText = await board.innerText();
        if (await headerDetails.isVisible()) await headerDetails.click();
        const availability = {
            selectedRow: true,
            pendingEmpty: await resets.locator('[data-testid$=".waiting"]:visible').count() === 0,
            resetVisible: await resets.locator('[data-testid$=".next"], [data-testid$=".week"], [data-testid$=".timeline"]').count() > 0,
            calendar: await resets.locator('[data-testid$=".calendarExport"]:visible').count() > 0,
            billingEnabled: await billing.isVisible() && await billing.isEnabled(),
            paceWithheld: /reading is old|not enough readings|no pace yet|waiting for a new reading/i.test(current),
            attributionWithheld: /isn.t tied to these accounts|plan value can.t be worked out/i.test(pageText),
            value: await planRow.getByTestId(prefix + '.value').isVisible(),
            headroom: await planRow.locator('[data-testid*=".modelHeadroom."]:visible').count() > 0,
        };
        console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage, width,
            provider: plan.providerLabel, ...availability }));
        assert.equal(availability.headroom, plan.headroom);
        if (width === 1440 && plan.billingHost && availability.billingEnabled) {
            const popup = page.waitForEvent('popup', { timeout: 30_000 });
            void popup.catch(() => undefined);
            await billing.click();
            const opened = await popup.catch(() => null);
            const qualified = opened !== null && new URL(opened.url()).host === plan.billingHost;
            console.log(JSON.stringify({ journey: 'usage-native-session-readback', stage: 'billing',
                provider: plan.providerLabel, opened: qualified }));
            await opened?.close();
        }
        await details.click();
    }
}
