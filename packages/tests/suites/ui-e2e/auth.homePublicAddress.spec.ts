import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { chromium, expect, test, type Page, type Request, type TestInfo } from '@playwright/test';

import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { startLoopbackAuthEmailSmtp } from '../../src/testkit/network/loopbackAuthEmailSmtp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';
import { openAccountSettingsFromHome } from '../../src/testkit/uiE2e/openAccountSettingsFromHome';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const firstHost = 'first.happier-home.example.test';
const secondHost = 'second.happier-home.example.test';
const controlHost = 'control.happier-home.example.test';
const run = createRunDirs({ runLabel: 'ui-e2e' });
const dir = run.testDir('home-public-address');
const uiEnv = {
    ...process.env,
    HAPPIER_E2E_UI_WEB_MODE: 'metro',
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-home-public-address`,
    EXPO_PUBLIC_HAPPY_SERVER_URL: undefined,
    EXPO_PUBLIC_HAPPIER_SERVER_URL: undefined,
    EXPO_PUBLIC_HAPPY_SERVER_CONTEXT: undefined,
};
const viewport = { width: 1440, height: 900 };
const reachId = 'home-reach-public-address';
const prior = process.env.HAPPIER_E2E_HOME_PUBLIC_ADDRESS_PARENT === '1';

test.use(secretBearingBrowserCapturePolicy);

async function timed<T>(label: string, start: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
        return await start();
    } finally {
        console.log(`[journey] ${label} took ${Math.round(performance.now() - started)} ms`);
    }
}

async function features(home: string) {
    const response = await fetch(`${home}/v1/features`);
    expect(response.status).toBe(200);
    return FeaturesResponseSchema.parse(await response.json());
}

function publicAddresses(value: Awaited<ReturnType<typeof features>>, canonical: string) {
    return value.homeConnectionDescriptor?.endpoints.flatMap((endpoint) =>
        endpoint.kind === 'https' && endpoint.url !== canonical ? [endpoint.url] : []) ?? [];
}

function question(page: Page) {
    return page.getByText(/^You (?:reached|opened) this Home at /).filter({ visible: true });
}

function signedIn(page: Page) {
    return page.getByTestId(/^(home-hub|app-rail-account|main-header-account-avatar|session-getting-started-kind-(connect_machine|create_session|select_session))$/)
        .filter({ visible: true }).first();
}

async function open(page: Page, url: string) {
    await gotoCommittedWithRetries(page, url, undefined, { exactOrigin: true });
    await page.locator('#root [data-testid]').first().waitFor({ state: 'attached', timeout: 180_000 });
}

async function capture(page: Page, info: TestInfo, file: string) {
    const evidence = process.env.HAPPIER_E2E_HOME_PUBLIC_ADDRESS_EVIDENCE;
    if (evidence) await mkdir(evidence, { recursive: true });
    await page.screenshot({
        path: evidence ? join(evidence, file) : info.outputPath(file),
        fullPage: true,
        mask: [page.getByTestId(/^(restore-manual-secret-input|email-password-(password|confirm)|settings-account-recovery-key-value)$/)],
    });
}

async function readAccountId(page: Page) {
    await openAccountSettingsFromHome(page);
    const id = page.getByTestId('settings-account-id')
        .getByText(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i).filter({ visible: true });
    await expect(id).toBeVisible({ timeout: 60_000 });
    return (await id.innerText()).trim();
}

async function revealRecoveryKey(page: Page) {
    const reveal = page.getByTestId('settings-account-recovery-key-reveal');
    await expect(reveal).toBeVisible({ timeout: 60_000 });
    await reveal.click();
    await expect(reveal).toHaveAttribute('aria-label', 'Hide recovery key');
    const key = (await page.getByTestId('settings-account-recovery-key-value').innerText()).trim();
    await reveal.click();
    if (!key) throw new Error('The recovery key is empty');
    return key;
}

async function submitKey(page: Page, key: string) {
    await page.getByTestId('welcome-scan-existing-home').click({ timeout: 60_000 });
    const input = page.getByTestId('restore-manual-secret-input');
    const manual = page.getByTestId('restore-open-manual');
    await expect(input.or(manual).first()).toBeVisible();
    if (await manual.isVisible()) await manual.click();
    await input.fill(key);
    await page.getByTestId('restore-manual-submit').click();
}

async function visibleAuthControls(page: Page) {
    return await page.getByTestId(/^(home-[a-z_-]+|welcome-[a-z-]+|restore-[a-z-]+|main-header-[a-z-]+|app-rail-account|web-modal-[a-z-]+|email-password-[a-z-]+|already-use-happier[.a-z-]+)$/)
        .filter({ visible: true }).evaluateAll((matches) => [...new Set(matches.map((node) => node.getAttribute('data-testid')))]);
}

async function openEmailSignIn(page: Page) {
    const password = page.getByTestId('email-password-password').filter({ visible: true });
    const way = page.getByTestId(/^(welcome-(way-)?email-password-login|home-auth-email_password-login-(either|keyed|keyless))$/)
        .filter({ visible: true }).first();
    const existing = page.getByTestId('welcome-scan-existing-home').filter({ visible: true });
    try {
        await expect(password.or(way).or(existing).first()).toBeVisible({ timeout: 60_000 });
        if (!(await password.isVisible()) && !(await way.isVisible())) await existing.click();
        await expect(password.or(way).first()).toBeVisible({ timeout: 60_000 });
        if (!await password.isVisible()) await way.click();
        await expect(password).toBeVisible();
    } catch (error) {
        const { origin, pathname } = new URL(page.url());
        console.log(`[journey] email sign-in at ${origin}${pathname}: ${(await visibleAuthControls(page)).join(', ')}`);
        throw error;
    }
}

async function provisionPasswordAccount(page: Page, smtp: Awaited<ReturnType<typeof startLoopbackAuthEmailSmtp>>,
    appUrl: string, email: string, password: string) {
    await open(page, appUrl);
    await openEmailSignIn(page);
    await page.getByTestId('email-password-open-provision').click();
    await page.getByTestId('email-password-email').fill(email);
    await page.getByTestId('email-password-create').click();
    await expect.poll(() => smtp.findVerificationUrl(email) !== undefined, { timeout: 60_000 }).toBe(true);
    const link = new URL(smtp.findVerificationUrl(email)!);
    expect(link.origin).toBe(new URL(appUrl).origin);
    await open(page, link.href);
    await page.getByTestId('native-auth-verify-create-account').click({ timeout: 60_000 });
    const passwordInput = page.getByTestId('email-password-password');
    const way = page.getByTestId(/^home-auth-email_password-provision-/).filter({ visible: true }).first();
    await expect(passwordInput.or(way).first()).toBeVisible({ timeout: 60_000 });
    if (!await passwordInput.isVisible()) await way.click();
    await page.getByTestId('email-password-email').fill(email);
    await passwordInput.fill(password);
    await page.getByTestId('email-password-confirm').fill(password);
    const encryptionChoice = page.getByTestId('email-password-protection-e2ee');
    const fixedProtection = page.getByTestId('email-password-protection-fixed');
    await expect(encryptionChoice.or(fixedProtection).first()).toBeVisible();
    if (await encryptionChoice.isVisible()) await encryptionChoice.click();
    await page.getByTestId('email-password-create').click();
    const saved = page.getByTestId('recovery-key-saved').filter({ visible: true });
    await expect(saved.or(signedIn(page)).first()).toBeVisible({ timeout: 120_000 });
    if (await saved.isVisible()) await saved.click();
    await expect(signedIn(page)).toBeVisible({ timeout: 120_000 });
    return await readAccountId(page);
}

async function saveAddress(page: Page, reach: string, address: string) {
    await page.bringToFront();
    await open(page, reach);
    await page.getByTestId(`${reachId}-change`).click({ timeout: 60_000 });
    await page.getByTestId(`${reachId}-input`).fill(address);
    await page.getByTestId(`${reachId}-save`).click();
    const value = page.getByTestId(`${reachId}-value`);
    await expect(page.getByTestId(`${reachId}-change`)).toBeVisible();
    if (address) await expect(value).toHaveText(new URL(address).host);
    else await expect(value).toBeHidden();
}

async function readMachineDirectory(page: Page, appUrl: string, machineId: string, step: string) {
    await page.bringToFront();
    const directory = join(dir, 'browse', step);
    const child = join(directory, 'directory-from-daemon');
    await mkdir(child, { recursive: true });
    const query = new URLSearchParams({ machineId, directory, agentType: 'claude' });
    await open(page, `${appUrl}/new?${query}`);
    const folderChip = page.getByTestId('agent-input-path-chip').filter({ visible: true });
    try {
        await expect(folderChip).toBeEnabled({ timeout: 60_000 });
        await folderChip.click();
    } catch (error) {
        const label = await folderChip.getAttribute('aria-label').catch(() => null);
        const reason = await folderChip.getAttribute('aria-description').catch(() => null);
        console.log(`[journey] OLD folder control ${step}: ${label ?? 'absent'}${reason ? ` (${reason})` : ''}`);
        throw error;
    }
    await page.getByTestId('agent-input-content-popover')
        .getByTestId('path-selection-list:open-tree-browser').click();
    const modal = page.getByTestId('path-browser-modal').filter({ visible: true });
    await expect(modal).toBeVisible();
    // This directory was created immediately before the action. Its row is a live daemon response.
    await expect(modal.getByTestId(`path-browser-row:${child}`).filter({ visible: true })).toBeVisible({ timeout: 60_000 });
}

function observeKeyProof(page: Page, origin: string) {
    const events: Array<{ origin: string; path: string; method: string }> = [];
    function isProofPath(path: string) {
        return path === '/v1/auth/challenge' || path === '/v1/auth';
    }
    const observe = (request: Request) => {
        const url = new URL(request.url());
        if (isProofPath(url.pathname)) {
            events.push({ origin: url.origin, path: url.pathname, method: request.method() });
            console.log(`[journey] auth request ${request.method()} ${url.origin}${url.pathname}`);
        }
    };
    page.on('request', observe);
    page.on('response', (response) => {
        const url = new URL(response.url());
        if (isProofPath(url.pathname) || url.pathname === '/v1/features' ||
            url.pathname.startsWith('/v1/auth/')) {
            console.log(`[journey] auth response ${response.status()} ${url.origin}${url.pathname}`);
        }
    });
    return {
        challenges: () => events.filter((event) => event.origin === origin && event.path.endsWith('/challenge')).length,
        redemptions: () => events.filter((event) => event.path === '/v1/auth' && event.method === 'POST'),
    };
}

function authError(page: Page) {
    return page.getByTestId(/^(restore-manual-secret-error|email-password-(form|password)-error)$/).filter({ visible: true }).first();
}

async function finishPublicSignIn(page: Page, accountId: string, info: TestInfo, file: string) {
    const outcome = question(page).or(signedIn(page)).or(authError(page)).first();
    try {
        await expect(outcome).toBeVisible({ timeout: 120_000 });
    } catch (error) {
        const current = new URL(page.url());
        const visible = await visibleAuthControls(page);
        console.log(`[journey] ${file}: stalled at ${current.origin}${current.pathname} with ${visible.join(', ')}`);
        if (!prior) throw error;
        expect.soft(false, `Historical ${file} must show the address question`).toBe(true);
        return false;
    }
    if (await authError(page).isVisible()) {
        const knownMessage = /^(Choose or add a Home to sign in with your recovery key\.|Invalid recovery key\. Please check and try again\.|Can’t reach Home)$/;
        const text = await authError(page).innerText();
        console.log(`[journey] ${file}: ${knownMessage.test(text) ? text : 'Auth form returned an error'}`);
    }
    if (prior) {
        const asked = await question(page).isVisible();
        expect.soft(asked, `Historical ${file} must show the address question`).toBe(true);
        if (asked) {
            console.log(`[journey] ${file}: ${await question(page).innerText()}`);
            await capture(page, info, file);
            await page.getByTestId('web-modal-cancel').click();
        }
        return asked;
    }
    await expect(question(page)).toBeHidden();
    await expect(signedIn(page)).toBeVisible();
    await page.reload({ waitUntil: 'commit' });
    await expect(signedIn(page)).toBeVisible({ timeout: 120_000 });
    await expect(question(page)).toBeHidden();
    await capture(page, info, file);
    expect(await readAccountId(page)).toBe(accountId);
    return true;
}

test('an existing Home gains, changes and loses its public address', async ({}, info) => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv) + 540_000);
    const cleanup: Array<() => Promise<unknown>> = [];
    let completed = false;
    try {
        const smtp = await timed('SMTP start', startLoopbackAuthEmailSmtp);
        cleanup.push(() => smtp.stop());
        const appPort = await reserveAvailablePort();
        const homePort = await reserveAvailablePort();
        const appUrl = `http://127.0.0.1:${appPort}`;
        const homeUrl = `http://127.0.0.1:${homePort}`;
        const loopbackApp = `${appUrl}/?server=${encodeURIComponent(homeUrl)}`;
        const homeEnv = {
            HAPPIER_SERVER_HOST: '127.0.0.1',
            HAPPIER_CANONICAL_SERVER_URL: homeUrl,
            HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_WEBAPP_URL: appUrl,
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: '1',
            HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
            HAPPIER_AUTH_EMAIL_SMTP_PORT: String(smtp.port),
            HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'home@example.test',
            // Match the personal Home's addressing. Keyed password sign-in needs E2EE.
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        };
        const home = await timed('Home start', () => startServerLight({
            dbProvider: 'sqlite', port: homePort, testDir: join(dir, 'home'), extraEnv: homeEnv,
        }));
        cleanup.push(() => home.stop());

        const serverId = await test.step('0. Home advertises loopback only', async () => {
            const initial = await features(home.baseUrl);
            expect(initial.capabilities.server.canonicalServerUrl).toBe(homeUrl);
            expect(publicAddresses(initial, homeUrl)).toEqual([]);
            console.log('[journey] 0: canonical loopback, no advertised HTTPS endpoint');
            const id = initial.capabilities.serverIdentity.serverIdentityId;
            expect(id).toBeTruthy();
            return id!;
        });

        const app = await timed('App start', () => startUiWeb({ testDir: join(dir, 'app'), port: appPort, env: uiEnv }));
        cleanup.push(() => app.stop());
        const gateway = await timed('TLS gateway start', () => createStrictHomeGatewayFixture({
            host: firstHost, homeUrl, ordinaryHomeUrl: homeUrl, webUrl: appUrl, ordinaryWebUrl: appUrl,
        }));
        cleanup.push(() => gateway.stop());
        const first = gateway.origins.ordinary;
        const port = new URL(first).port;
        const second = `https://${secondHost}:${port}`;
        const control = `https://${controlHost}:${port}`;
        const leaf = new X509Certificate(await readFile(join(dirname(gateway.serverCaPath), 'gateway', 'server.pem')));
        const pin = createHash('sha256').update(leaf.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
        const browser = await timed('Chromium start', () => chromium.launch({
            chromiumSandbox: true,
            args: [
                `--host-resolver-rules=${[firstHost, secondHost, controlHost].map((host) => `MAP ${host} 127.0.0.1`).join(',')}`,
                `--ignore-certificate-errors-spki-list=${pin}`,
            ],
        }));
        cleanup.push(() => browser.close());
        const old = await browser.newPage({ viewport, locale: 'en-US' });

        const { accountId, key, machineId } = await test.step('1. OLD creates Account X and approves the loopback daemon', async () => {
            const daemon = await timed('Loopback pairing and daemon start', () => authenticateAndStartDaemon({
                page: old, testDir: join(dir, 'pair'), cliHomeDir: join(dir, 'cli'),
                serverUrl: homeUrl, uiBaseUrl: appUrl, initialUiUrl: loopbackApp,
                requireMachineControlReady: true,
                waitForSignedAccount: async () => {
                    const saved = old.getByTestId('recovery-key-saved').filter({ visible: true });
                    await expect(saved.or(signedIn(old)).first()).toBeVisible({ timeout: 120_000 });
                    if (await saved.isVisible()) await saved.click();
                },
            }));
            cleanup.push(() => daemon.stop());
            await open(old, appUrl);
            const id = await readAccountId(old);
            const recoveryKey = await revealRecoveryKey(old);
            const claim = await claimTestHomeOwner({ server: home, accountId: id, dbProvider: 'sqlite', env: homeEnv });
            expect(claim).toMatchObject({ homeServerIdentityId: serverId, result: { status: 'claimed', ownerAccountId: id } });
            console.log('[journey] 1: Account X created and daemon paired through loopback');
            return { accountId: id, key: recoveryKey, machineId: await waitForDaemonMachineId({ cliHomeDir: daemon.happyHomeDir }) };
        });

        const reach = `${appUrl}/settings/home/${encodeURIComponent(serverId)}/reach`;
        await test.step('2. Owner saves the first HTTPS name in Reach', async () => {
            await open(old, reach);
            await expect(old.getByTestId(`${reachId}-change`)).toBeEnabled({ timeout: 60_000 });
            await expect(old.getByTestId(`${reachId}-value`)).toBeHidden();
            await saveAddress(old, reach, first);
            await expect.poll(async () => publicAddresses(await features(homeUrl), homeUrl)).toContain(first);
            await capture(old, info, '02-public-address.png');
        });

        if (!prior) await test.step('3. OLD reloads and can still use the online Machine', async () => {
            await open(old, appUrl);
            await old.reload({ waitUntil: 'commit' });
            await expect(signedIn(old)).toBeVisible({ timeout: 120_000 });
            await expect(question(old)).toBeHidden();
            await enableEnhancedSessionWizard({ page: old, baseUrl: appUrl });
            try {
                await readMachineDirectory(old, appUrl, machineId, 'after-reload');
                await capture(old, info, '03-old-online.png');
            } catch (error) {
                expect.soft(false, `OLD could not read a fresh daemon directory: ${error}`).toBe(true);
            }
        });

        const fresh = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
        await test.step('4. NEW signs in to X with its recovery key over HTTPS and reloads', async () => {
            const proof = observeKeyProof(fresh, first);
            await open(fresh, first);
            await submitKey(fresh, key);
            if (!await finishPublicSignIn(fresh, accountId, info, '04-new-key-phone.png')) return;
            expect(proof.challenges()).toBeGreaterThan(0);
            expect(proof.redemptions().map((event) => event.origin)).toEqual(prior ? [] : [first]);
        });

        await test.step('5. NEW2 signs in to a second Account with email and password over HTTPS and reloads', async () => {
            try {
                const signup = await browser.newPage({ viewport, locale: 'en-US' });
                const email = 'public-address@example.test';
                const password = `Test Account password ${randomBytes(12).toString('hex')}`;
                const passwordId = await provisionPasswordAccount(signup, smtp, loopbackApp, email, password);
                expect(passwordId === accountId).toBe(false);
                console.log('[journey] 5: provisioned the second Account through email on loopback');
                await signup.context().close();

                const freshEmail = await browser.newPage({ viewport, locale: 'en-US' });
                const proof = observeKeyProof(freshEmail, first);
                await open(freshEmail, first);
                await openEmailSignIn(freshEmail);
                await freshEmail.getByTestId('email-password-email').fill(email);
                await freshEmail.getByTestId('email-password-password').fill(password);
                await freshEmail.getByTestId('email-password-submit').click();
                if (!await finishPublicSignIn(freshEmail, passwordId, info, '05-new-email.png')) return;
                expect(proof.redemptions().map((event) => event.origin)).toEqual(prior ? [] : [first]);
            } catch (error) {
                if (prior) throw error;
                expect.soft(false, `NEW2's email/password journey did not finish: ${error}`).toBe(true);
            }
        });

        if (!prior) {
            await test.step('6. Owner renames and clears the address while OLD and NEW remain usable', async () => {
                for (const [address, change] of [[second, 'first-to-second'], [first, 'second-to-first'], ['', 'removal']] as const) {
                    await saveAddress(old, reach, address);
                    await expect.poll(async () => publicAddresses(await features(homeUrl), homeUrl)).toEqual(address ? [address] : []);
                    console.log(`[journey] Home routes confirm public address ${change}`);
                    try {
                        await readMachineDirectory(old, appUrl, machineId, `after-${change}`);
                        expect(new URL(old.url()).origin).toBe(appUrl);
                        console.log(`[journey] OLD read a fresh daemon directory after ${change}`);
                    } catch (error) {
                        expect.soft(false, `OLD could not read a fresh daemon directory after ${change}: ${error}`).toBe(true);
                    }
                    try {
                        await fresh.bringToFront();
                        await open(fresh, first);
                        await expect(question(fresh).or(signedIn(fresh)).or(authError(fresh)).first()).toBeVisible({ timeout: 120_000 });
                        const asked = await question(fresh).isVisible();
                        if (!address) await capture(fresh, info, '06-new-after-clear.png');
                        if (asked) {
                            console.log(`[journey] NEW after ${change}: ${await question(fresh).innerText()}`);
                            await fresh.getByTestId('web-modal-confirm').click();
                            console.log('[journey] NEW continued from the original HTTPS name');
                        }
                        await expect(signedIn(fresh)).toBeVisible();
                        const accountControl = fresh.getByTestId('main-header-account-avatar').filter({ visible: true });
                        if (await accountControl.isVisible()) {
                            console.log(`[journey] NEW after ${change} shows "${await accountControl.getAttribute('aria-label')}"`);
                        }
                        expect(await readAccountId(fresh)).toBe(accountId);
                        console.log(`[journey] NEW after ${change} retained Account X${asked ? ' after Continue' : ' without recovery'}`);
                    } catch (error) {
                        const visible = await visibleAuthControls(fresh);
                        console.log(`[journey] NEW after ${change} is at ${visible.join(', ')}`);
                        expect.soft(false, `NEW could not reopen Account X after ${change}: ${error}`).toBe(true);
                    }
                }
            });

            await test.step('7. CONTROL asks about the unadvertised HTTPS name before key proof redemption', async () => {
                const page = await browser.newPage({ viewport, locale: 'en-US' });
                const proof = observeKeyProof(page, control);
                await open(page, control);
                await submitKey(page, key);
                await expect(question(page).or(signedIn(page)).or(authError(page)).first()).toBeVisible({ timeout: 120_000 });
                expect(await question(page).isVisible(), 'CONTROL showed the signed-in App without the address question').toBe(true);
                await expect(question(page)).toContainText(control);
                expect(proof.challenges()).toBeGreaterThan(0);
                expect(proof.redemptions()).toEqual([]);
                console.log(`[journey] CONTROL: ${await question(page).innerText()}`);
                await capture(page, info, '07-control-question.png');
                await page.getByTestId('web-modal-cancel').click();
                await expect(question(page)).toBeHidden();
                expect(proof.redemptions()).toEqual([]);
            });
        }
        completed = true;
    } finally {
        const failures: unknown[] = [];
        for (const stop of cleanup.reverse()) {
            try {
                await stop();
            } catch (error) {
                failures.push(error);
            }
        }
        if (failures.length) {
            if (completed) throw new AggregateError(failures, 'Home public-address fixture cleanup failed');
            console.error(`[journey] ${failures.length} cleanup operation(s) failed after the journey failed`);
        }
    }
});
