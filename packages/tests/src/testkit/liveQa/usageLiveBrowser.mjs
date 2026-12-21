import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import { repoRootDir } from '../paths.ts';

/** Use the current worker's managed Chromium for exactly one live browser step. */
export async function openManagedUsageBrowser(label) {
    const repo = repoRootDir();
    const child = spawn(process.execPath, [join(repo, 'apps/stack/scripts/utils/dev_targets/qa_browser.mjs'),
        '--worker', label, 'direct'], { cwd: repo, stdio: ['pipe', 'pipe', 'ignore'] });
    const done = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
    });
    void done.catch(() => {});
    child.stdin.on('error', () => {});
    const lines = createInterface({ input: child.stdout });
    const stop = async () => {
        child.stdin.end('close\n');
        assert.equal(await done, 0, 'Managed Chromium retirement failed');
    };
    try {
        for await (const line of lines) {
            if (!line.startsWith('HSTACK_QA_BROWSER=')) continue;
            const { port } = JSON.parse(line.slice('HSTACK_QA_BROWSER='.length));
            assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid Chromium endpoint');
            const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
            return { browser, stop };
        }
        throw new Error('Managed Chromium exited before reporting its endpoint');
    } catch (error) {
        await stop().catch(() => console.log(JSON.stringify({ step: 'chromium_cleanup_failed' })));
        throw error;
    } finally { lines.close(); }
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
