import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { repoRootDir } from '../paths.ts';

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
