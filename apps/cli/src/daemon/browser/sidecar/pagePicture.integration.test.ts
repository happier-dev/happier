import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BrowserPagePictureResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerDaemonBrowserPagePictureHandler } from '@/rpc/handlers/daemonBrowserControl';

import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { hasPreparedRequestsChromium, resolvePreparedRequestsChromium } from './preparedRequestsChromium.testkit';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

it.skipIf(!hasPreparedRequestsChromium)('returns a private PNG and retires the Chromium view after success, failure and cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-page-picture-'));
    const launches: string[] = [];
    let observeSlowRequest!: () => void;
    const slowRequest = new Promise<void>(resolve => { observeSlowRequest = resolve; });
    const receivedCookies: Array<string | undefined> = [];
    const site = createServer((request, response) => {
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
        const handlers = new Map<string, Parameters<RpcHandlerRegistrar['registerHandler']>[1]>();
        registerDaemonBrowserPagePictureHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } },
            runtime.capturePagePicture);
        const handler = handlers.get(RPC_METHODS.DAEMON_BROWSER_PAGE_PICTURE);
        if (!handler) throw new Error('Machine page picture handler is unavailable');
        const capture = async (url: string, context?: RpcHandlerContext) =>
            BrowserPagePictureResultV1Schema.parse(await handler({ url }, context));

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
        const pending = capture(address + '/slow', { signal: cancellation.signal });
        await Promise.race([slowRequest, pending.then(() => { throw new Error('Capture closed before cancellation'); })]);
        cancellation.abort();
        expect(await pending).toMatchObject({ ok: false, errorCode: 'cancelled' });
        await expectRetired(4);
    } finally {
        const closed = once(site, 'close');
        site.close();
        site.closeAllConnections();
        try { if (runtime.ok) await runtime.dispose?.(); }
        finally { await closed; await rm(directory, { recursive: true, force: true }); }
    }
}, 60_000);
