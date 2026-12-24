import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { repoRootDir } from '../paths.ts';
import { buildAuthBootstrapStorageSnapshot } from '../uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const stack = 'agent-qa-usage-insights';
const readyPrefix = 'HSTACK_QA_BROWSER=';
const cancellationLine = /^\[dev-targets\] QA browser admission cancelled .* reason=(control-eof|controller-close|SIG[A-Z0-9]+)$/u;

export const stackCommand = (args, stdio) => spawn(process.execPath,
    ['apps/stack/scripts/repo_local.mjs', 'dev-targets', ...args], { stdio });

function observeBrowserChild(child) {
    const done = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
    });
    void done.catch(() => {});

    let reason = null;
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => {
        const cancellation = cancellationLine.exec(line);
        if (cancellation) reason = cancellation[1];
        process.stderr.write(line + '\n');
    });

    return {
        done,
        async waitForEndpoint(session, parseEndpoint, missingEndpoint) {
            const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
            try {
                for await (const line of lines) {
                    const endpoint = parseEndpoint(line);
                    if (endpoint) return endpoint;
                }
                const { code, signal } = await done;
                console.error(JSON.stringify({ step: 'worker_browser_exited_before_endpoint', session, code, signal, reason }));
                throw new Error(missingEndpoint);
            } finally { lines.close(); }
        },
    };
}

async function stopAfterFailure(stop) {
    try { await stop(); }
    catch (error) { console.error('Managed Chromium cleanup failed', error.message); }
}

/** Borrow a managed Chromium from the Stack controller for one live browser step. */
export async function startWorkerBrowser(session, address, target) {
    const url = new URL(address);
    const child = stackCommand(['browser', 'start', session, '--stack=' + stack, '--url=' + url.href,
        ...(target ? ['--target=' + target] : [])], ['ignore', 'pipe', 'pipe']);
    const { done, waitForEndpoint } = observeBrowserChild(child);
    const interrupt = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    };
    const close = async () => {
        interrupt();
        try { return await done; }
        finally {
            process.off('SIGINT', interrupt);
            process.off('SIGTERM', interrupt);
        }
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);

    try {
        const endpoint = await waitForEndpoint(session, line => {
            let frame;
            try { frame = JSON.parse(line); } catch { return; }
            if (!frame?.cdpHttpUrl) return;
            assert.equal(frame.stackName, stack);
            assert.equal(frame.sessionName, session);
            assert.equal(frame.localFallback, false);
            assert.match(frame.target, /^[a-z0-9-]+$/u);
            if (target) assert.equal(frame.target, target);
            assert.match(frame.cdpHttpUrl, /^http:\/\/127\.0\.0\.1:\d+$/u);
            assert.equal(new URL(frame.url).origin, url.origin);
            return frame;
        }, 'worker_browser_missing_endpoint');
        return { endpoint, close };
    } catch (error) {
        await stopAfterFailure(close);
        throw error;
    }
}

/** Use the current worker's managed Chromium for exactly one live browser step. */
export async function openManagedUsageBrowser(label) {
    const { chromium } = await import('@playwright/test');
    const repo = repoRootDir();
    const child = spawn(process.execPath, ['--conditions=happier-source',
        '--import', join(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
        join(repo, 'apps/stack/scripts/utils/dev_targets/qa_browser.mjs'), '--worker', label, 'direct'],
    { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });
    const { done, waitForEndpoint } = observeBrowserChild(child);
    child.stdin.on('error', () => {});
    const stop = async () => {
        child.stdin.end('close\n');
        const { code, signal } = await done;
        assert.equal(code, 0, 'Managed Chromium retirement failed (' + (signal ?? code) + ')');
    };
    try {
        const port = await waitForEndpoint(label, line => {
            if (!line.startsWith(readyPrefix)) return;
            const { port } = JSON.parse(line.slice(readyPrefix.length));
            assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid Chromium endpoint');
            return port;
        }, 'Managed Chromium exited before reporting its endpoint');
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        return { browser, stop };
    } catch (error) {
        await stopAfterFailure(stop);
        throw error;
    }
}

export async function withManagedUsageBrowser(label, emit, run) {
    const { browser, stop } = await openManagedUsageBrowser(label);
    let failure;
    try { await run(browser); }
    catch (error) { failure = error; }
    finally {
        for (const [owner, retire] of [['browser_connection', () => browser.close()], ['worker_browser', stop]]) {
            try { await retire(); }
            catch (error) { emit('fixture_retirement_failed', { owner }); failure ??= error; }
        }
    }
    if (failure) throw failure;
}

/**
 * Mount the live App for one disposable Account in either Account mode. Pass `prepareAccount`
 * to `withLiveUsageAccount`: Plain Accounts take the App's own mode switch before their
 * Machine enrolls. `cdpUrl` borrows a browser its owner closes, `workerBrowser`
 * uses the admitted worker this spec runs on, and neither leases one.
 */
export async function openLiveUsageApp({ app, home, label, accountMode, emit, cdpUrl, workerBrowser = false, captureDir }) {
    assert(accountMode === 'e2ee' || accountMode === 'plain');
    const { chromium } = await import('@playwright/test');
    const { convertLiveUsageAccountToPlain } = await import('./usageLivePlainAccount.mjs');
    const managed = workerBrowser ? await openManagedUsageBrowser(label) : undefined;
    const lease = cdpUrl || managed ? undefined : await startWorkerBrowser(label, app);
    emit('worker_browser_ready', { target: lease?.endpoint.target ?? (managed ? 'this-worker' : 'borrowed') });
    let browser = managed?.browser;
    let context;
    let snapshot;
    const close = async () => {
        const closed = await Promise.allSettled([context?.close().finally(() => browser?.close()), lease?.close(), managed?.stop()]);
        if (closed.some(result => result.status === 'rejected')) throw new Error('worker_browser_retirement_failed');
    };
    try {
        browser ??= await chromium.connectOverCDP(cdpUrl ?? lease.endpoint.cdpHttpUrl);
        context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    } catch (error) {
        await stopAfterFailure(close);
        throw error;
    }

    function appUrl(pathname, params = {}) {
        const url = new URL(pathname, app);
        url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: label, ...params });
        return url.href;
    }
    /** Open a route in a fresh signed page, or navigate `page` to it. `observe` runs before the load. */
    async function openMounted(pathname, params, requiredTestIds, { page: mountedPage, observe } = {}) {
        const page = mountedPage ?? await context.newPage();
        if (!mountedPage) await installAuthBootstrapStorageSnapshot(page, snapshot);
        observe?.(page);
        const target = appUrl(pathname, params);
        // The borrowed shared App follows origin; its Metro answers an error while it rebuilds.
        let document;
        for (let attempt = 1; ; attempt += 1) {
            try {
                document = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 120_000 });
                if (document?.ok() || attempt === 4) break;
            } catch (error) {
                if (attempt === 4 || !/ERR_HTTP_RESPONSE_CODE_FAILURE|Timeout \d+ms exceeded/u.test(String(error?.message))) throw error;
            }
            emit('shared_app_document_retry', { attempt, status: document?.status() });
            await new Promise(resolve => setTimeout(resolve, 15_000));
        }
        assert(document?.ok(), 'mounted_document_not_ok');
        try {
            await waitForAuthenticatedRouteUi({ page, expectedPathname: pathname, targetUrl: target, requiredTestIds, timeoutMs: 180_000 });
        } catch (error) {
            const shown = await page.locator('[data-testid]').evaluateAll(nodes =>
                [...new Set(nodes.map(node => node.getAttribute('data-testid')))].slice(0, 40)).catch(() => []);
            emit('mounted_route_unready', { expected: pathname, observed: new URL(page.url()).pathname, shown });
            throw error;
        }
        return page;
    }
    async function prepareAccount({ auth, serverId, request }) {
        const signIn = mode => buildAuthBootstrapStorageSnapshot({ auth, serverUrl: home.origin,
            serverIdentityId: serverId, mode, storageScope: label });
        const { mode } = await (await request('/v1/account/encryption')).json();
        if (mode !== 'plain') snapshot = signIn('dataKey');
        if (accountMode === 'e2ee') return;
        if (mode !== 'plain') {
            const page = await openMounted('/settings/account/security', {}, ['settings-account-encryption-mode']);
            await convertLiveUsageAccountToPlain({ page, home, request });
            await page.close();
            emit('mounted_plain_conversion_settled');
        }
        // A Plain Account has no data key; later pages sign in with the token alone.
        snapshot = signIn('tokenOnly');
    }
    /** Light and dark at desktop and phone width, with reduced motion. */
    async function capture(page, name) {
        if (!captureDir) return;
        await mkdir(captureDir, { recursive: true });
        for (const colorScheme of ['light', 'dark']) for (const [width, height] of [[1440, 900], [390, 844]]) {
            await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
            await page.setViewportSize({ width, height });
            await page.waitForTimeout(1_000);
            await page.screenshot({ path: join(captureDir, `${accountMode}-${name}-${width}-${colorScheme}.png`) });
        }
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
        await page.setViewportSize({ width: 1440, height: 900 });
        emit('visual_checkpoint_captured', { name });
    }
    return { openMounted, prepareAccount, capture, close };
}

/** Answer the App's confirmation, whichever presentation this Action uses. */
export async function approveInApp(page, decision = 'approve') {
    const [review, modal] = decision === 'approve' ? ['approve', 'confirm'] : ['reject', 'cancel'];
    const answer = page.getByTestId(`actions.confirmation-review.decision-${review}`)
        .or(page.getByTestId(`web-modal-${modal}`)).filter({ visible: true }).first();
    await answer.click({ timeout: 60_000 });
    await answer.waitFor({ state: 'hidden', timeout: 60_000 });
}
