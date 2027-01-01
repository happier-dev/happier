import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BrowserPagePictureResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { deploymentPageFileBase } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerDaemonBrowserPagePictureHandler } from '@/rpc/handlers/daemonBrowserControl';

import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { hasPreparedRequestsChromium, managedBrowserToolsRoot, resolvePreparedRequestsChromium } from './preparedRequestsChromium.testkit';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

it.skipIf(!hasPreparedRequestsChromium)('returns a private PNG and retires the Chromium view after success, failure and cancellation', async () => {
    if (managedBrowserToolsRoot) {
        vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedBrowserToolsRoot);
        onTestFinished(() => { vi.unstubAllEnvs(); });
    }
    const installed = await build({
        entryPoints: [fileURLToPath(new URL('../../../../../../packages/visitor-script/src/auto.ts', import.meta.url))],
        conditions: ['happier-source'], bundle: true, write: false, format: 'iife',
    });
    const answerPath = DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1.replace(':environmentId', 'preview');
    const directory = await mkdtemp(join(tmpdir(), 'happier-page-picture-'));
    const launches: string[] = [];
    let observeSlowRequest!: () => void;
    const slowRequest = new Promise<void>(resolve => { observeSlowRequest = resolve; });
    const receivedCookies: Array<string | undefined> = [];
    const site = createServer((request, response) => {
        if (request.url === '/visitor.js') {
            response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(installed.outputFiles[0]!.text);
            return;
        }
        if (request.url === answerPath) {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"versions":[]}');
            return;
        }
        if (request.url === '/staged') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end(
                `<!doctype html><title>Today</title><script src="/visitor.js" data-versions-url="${answerPath}"></script>`);
            return;
        }
        if (request.url === '/denied') {
            response.writeHead(200, { 'Content-Type': 'text/html',
                'Content-Security-Policy': "script-src 'self'; connect-src 'none'" }).end(
                `<!doctype html><title>Today</title><script src="/visitor.js" data-versions-url="${answerPath}"></script>`);
            return;
        }
        if (request.url === '/tall') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>Tall</title><div style="height: 4000px"></div>
                <script>document.title = 'Scroll bar: ' + (innerWidth - document.documentElement.clientWidth);</script>`);
            return;
        }
        if (request.url === '/fail') {
            response.writeHead(404).end('Page missing');
            return;
        }
        if (request.url === '/slow') {
            observeSlowRequest();
            return;
        }
        if (request.url === '/picture' || request.url === '/untitled') receivedCookies.push(request.headers.cookie);
        response.setHeader('content-type', 'text/html');
        response.setHeader('set-cookie', 'fixture=private; Path=/');
        response.end(`<!doctype html>${request.url === '/untitled' ? '' : '<title>Page picture</title>'}<h1>Page picture</h1>`);
    });
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const address = 'http://127.0.0.1:' + (site.address() as AddressInfo).port;
    const profileStore = createBrowserProfileStore({ storageRootDirectory: directory,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: directory }) });
    const runtime = await createProductBrowserSidecarControlAdapterFactory({
        profileStore, resolveManagedCandidate: resolvePreparedRequestsChromium,
        createLaunchOwnerFactory: options => {
            launches.push(options.profileDirectory);
            return createBrowserSidecarLaunchOwnerControlAdapterFactory(options);
        },
    })({ machineId: 'picture-machine' });
    try {
        if (!runtime.ok || !runtime.capturePagePicture) throw new Error('Managed page pictures are unavailable');
        async function expectRetired(count: number) {
            if (!runtime.ok) throw new Error('Managed Chromium is unavailable');
            expect(runtime.readProcessRoots?.()).toEqual([]);
            expect(launches).toHaveLength(count);
            for (const profile of launches) await expect(access(profile)).rejects.toMatchObject({ code: 'ENOENT' });
        }
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonBrowserPagePictureHandler(rpc, runtime.capturePagePicture);
        const invoke = async (input: unknown, signal?: AbortSignal) =>
            BrowserPagePictureResultV1Schema.parse(await rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_PAGE_PICTURE, input, { signal }));
        const capture = async (url: string, signal?: AbortSignal) => invoke({ url }, signal);

        expect(await capture('file:///picture')).toMatchObject({ ok: false, errorCode: 'command_malformed' });
        await expectRetired(0);
        const picture = await capture(address + '/picture');
        expect(picture).toMatchObject({ ok: true, title: 'Page picture' });
        if (!picture.ok) throw new Error(picture.errorCode);
        expect(Buffer.from(picture.pngBase64, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
        await expectRetired(1);

        expect(await capture(address + '/untitled')).toMatchObject({ ok: true, title: null });
        expect(receivedCookies).toEqual([undefined, undefined]);
        await expectRetired(2);

        expect(await capture(address + '/fail')).toMatchObject({ ok: false, errorCode: 'navigation_failed' });
        await expectRetired(3);

        const cancellation = new AbortController();
        const pending = capture(address + '/slow', cancellation.signal);
        await Promise.race([slowRequest, pending.then(() => { throw new Error('Capture closed before cancellation'); })]);
        cancellation.abort();
        expect(await pending).toMatchObject({ ok: false, errorCode: 'cancelled' });
        await expectRetired(4);

        const stagedUrl = address + '/staged';
        const tags = await invoke({ url: stagedUrl, pageEditor: { kind: 'tags' } });
        expect(tags).toMatchObject({ ok: true, title: 'Today',
            installedTags: [[address + answerPath, address + '/visitor.js']] });
        await expectRetired(5);

        const base = deploymentPageFileBase({ homeUrl: address, environmentId: 'preview' });
        const revision = new URL(`${'a'.repeat(64)}.json`, base);
        const script = new URL(`${'b'.repeat(64)}.js`, base);
        const stagedAnswer = (method: string, path: string, contentType: string, data: string) => ({
            method, path, status: 200, headers: { 'Content-Type': contentType }, body: { encoding: 'utf8', data },
        });
        const pageEditor = { kind: 'version', rules: { v: 1, services: [{
            id: 'preview', name: 'Preview', mode: 'answers', unanswered: 'pass', origins: [address],
            answers: [
                stagedAnswer('POST', answerPath, 'application/json', JSON.stringify({ versions: [{
                    key: '__happier_page_picture__', revision: 1, versionId: 'a', value: { kind: 'page', address: revision.href },
                }] })),
                stagedAnswer('GET', revision.pathname, 'application/json',
                    JSON.stringify({ v: 1, paths: ['/staged', '/denied'], edits: [], events: [], script: script.href })),
                stagedAnswer('GET', script.pathname, 'text/javascript',
                    'export async function start({document}) { await fetch("/visitor.js"); document.title = "Staged"; } export function cleanup() {}'),
            ],
        }] } };
        expect(await invoke({ url: stagedUrl, pageEditor })).toMatchObject({ ok: true, title: 'Staged' });
        await expectRetired(6);
        expect(await invoke({ url: address + '/denied', pageEditor })).toMatchObject({ ok: false, errorCode: 'page_preview_unavailable' });
        await expectRetired(7);

        // A picture shows the page, not the browser around it.
        expect(await capture(address + '/tall')).toMatchObject({ ok: true, title: 'Scroll bar: 0' });
        await expectRetired(8);
    } finally {
        const closed = once(site, 'close');
        site.close();
        site.closeAllConnections();
        try { if (runtime.ok) await runtime.dispose?.(); }
        finally { await closed; await rm(directory, { recursive: true, force: true }); }
    }
}, 60_000);
