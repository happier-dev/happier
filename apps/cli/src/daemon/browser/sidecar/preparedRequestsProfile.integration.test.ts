import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserRequestRulesV1Schema } from '@happier-dev/protocol/browser/requestRules/v1';
import { describe, expect, it, vi } from 'vitest';

import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import { hasPreparedRequestsChromium, managedBrowserRuntimeHome, resolvePreparedRequestsChromium } from './preparedRequestsChromium.testkit';

describe.skipIf(!hasPreparedRequestsChromium)('prepared answers with real saved Chromium state', () => {
    it('refuses a saved sign-in with an enabled extension before the first page opens', async () => {
        if (managedBrowserRuntimeHome) vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedBrowserRuntimeHome);
        const root = await mkdtemp(join(tmpdir(), 'happier-prepared-extension-'));
        const arrivals: string[] = [];
        const server = createServer((request, response) => {
            arrivals.push(request.url ?? '');
            response.end('<!doctype html><link rel="icon" href="data:,"><body>app');
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        const profiles = createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        const profileId = 'saved';
        await profiles.registerPersistentProfile({ profileId, storageMode: 'user', owner: { kind: 'user', id: 'account' } });
        const directory = join(profiles.resolveProfileDirectory(profileId), 'extensions', 'packages', 'fixture');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'manifest.json'), JSON.stringify({
            manifest_version: 3, name: 'Test extension', version: '1',
            host_permissions: ['http://127.0.0.1/*'],
            content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['page.js'] }],
        }));
        await writeFile(join(directory, 'page.js'), "fetch('/from-extension')");
        const extension = { id: 'a'.repeat(32), name: 'Test extension', version: '1', directory, enabled: true,
            permissions: [], hostPermissions: ['http://127.0.0.1/*'],
            source: { kind: 'unpacked' as const, directory } };
        expect(await profiles.setExtension(profileId, extension)).toEqual({ ok: true });
        const runtime = await createProductBrowserSidecarControlAdapterFactory({ profileStore: profiles,
            resolveManagedCandidate: resolvePreparedRequestsChromium })({ machineId: 'machine' });
        try {
            if (!runtime.ok || !runtime.requestRules) throw new Error('Managed Chromium is required');
            const open = (id: string) => runtime.adapter.dispatchCommand({
                kind: 'openView', commandId: id, browserSessionId: id, viewId: 'v', platform: 'web',
                engineOverride: 'managed', focus: true, profileId, target: { kind: 'externalUrl', targetId: 'page', url: origin },
            });
            expect(await open('control')).toMatchObject({ status: 'dispatched' });
            await vi.waitFor(() => expect(arrivals).toContain('/from-extension'));
            await runtime.stopSession?.('control');
            arrivals.length = 0;
            const rules = BrowserRequestRulesV1Schema.parse({ v: 1, services: [
                { id: 'outside', name: 'Outside', origins: [origin], mode: 'block' },
            ] });
            expect(await runtime.requestRules.set('test', rules, { readRecording: async () => Buffer.alloc(0) }))
                .toMatchObject({ ok: true });
            expect(await open('test')).toMatchObject({ status: 'failed', error: {
                code: 'browser_request_rules_unsupported', message: expect.stringContaining('extension switched on'),
            } });
            expect(arrivals).toEqual([]);

            expect(await profiles.setExtension(profileId, { ...extension, enabled: false })).toEqual({ ok: true });
            expect(await open('test')).toMatchObject({ status: 'dispatched' });
            expect(arrivals).toEqual([]);
        } finally {
            if (runtime.ok) await runtime.dispose?.();
            server.close();
            server.closeAllConnections();
            await rm(root, { force: true, recursive: true });
            vi.unstubAllEnvs();
        }
    });

    it('keeps the rotated sign-in across prepared and ordinary opens without caching prepared answers', async () => {
        if (managedBrowserRuntimeHome) vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedBrowserRuntimeHome);
        const root = await mkdtemp(join(tmpdir(), 'happier-prepared-profile-'));
        const arrivals: string[] = [];
        const oldTabs: string[] = [];
        let connections = 0;
        let tokenVersion = 0;
        const outside = createServer((request, response) => {
            arrivals.push(request.url ?? '');
            response.setHeader('Access-Control-Allow-Origin', '*');
            response.setHeader('Cache-Control', 'public, max-age=86400');
            response.end('real ' + request.url);
        });
        outside.on('connection', () => { connections++; });
        outside.listen(0, '127.0.0.1');
        await once(outside, 'listening');
        const origin = 'http://127.0.0.1:' + (outside.address() as AddressInfo).port;
        const secureOrigin = origin.replace('http:', 'https:');
        const resource = (path: string) => JSON.stringify(origin + path);
        const page = createServer((request, response) => {
            if (request.url === '/refresh' || request.url === '/signed-in') {
                response.setHeader('Cache-Control', 'no-store');
                const cookies = request.headers.cookie?.split(/;\s*/) ?? [];
                if (!cookies.includes(`refresh=fixture-${tokenVersion}`)) {
                    response.writeHead(401).end('signed out');
                    return;
                }
                if (request.url === '/refresh') {
                    tokenVersion++;
                    response.setHeader('Set-Cookie', `refresh=fixture-${tokenVersion}; Path=/; Max-Age=86400; HttpOnly`);
                }
                response.end('signed in');
                return;
            }
            if (request.url === '/worker.js') {
                response.setHeader('Content-Type', 'text/javascript');
                response.end(`const started = fetch(${resource('/worker-start')}, {cache:'no-store'}).then(r=>r.text());
                    self.onmessage = e => e.waitUntil(Promise.all([started,
                        fetch(e.data, {cache:'no-store'}).then(r=>r.text())
                    ]).then(results => e.ports[0].postMessage(results)));`);
                return;
            }
            if (request.url === '/restore') oldTabs.push(request.url);
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><link rel="icon" href="data:,"><body>app');
        });
        page.listen(0, '127.0.0.1');
        await once(page, 'listening');
        const app = 'http://127.0.0.1:' + (page.address() as AddressInfo).port;
        const profiles = createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        const profileId = 'saved';
        await profiles.registerPersistentProfile({ profileId, storageMode: 'user', owner: { kind: 'user', id: 'account' } });
        const runtime = await createProductBrowserSidecarControlAdapterFactory({ profileStore: profiles,
            resolveManagedCandidate: resolvePreparedRequestsChromium })({ machineId: 'machine' });
        try {
            if (!runtime.ok || !runtime.contextCapture || !runtime.requestRules) throw new Error('Managed Chromium is required');
            const capture = runtime.contextCapture;
            const open = (id: string, url: string) => runtime.adapter.dispatchCommand({
                kind: 'openView', commandId: id, browserSessionId: id, viewId: 'v', platform: 'web',
                engineOverride: 'managed', focus: true, profileId, target: { kind: 'externalUrl', targetId: 'page', url },
            });
            async function evaluate(browserSessionId: string, expression: string) {
                const handle = capture.resolvePageHandle({ browserSessionId, viewId: 'v' });
                if (!handle) throw new Error('Managed page is not open: ' + browserSessionId);
                return await capture.transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                    params: { expression, awaitPromise: true, returnByValue: true },
                });
            }
            const worker = `async address => {
                const ready = await navigator.serviceWorker.ready;
                const channel = new MessageChannel();
                return new Promise(resolve => {
                    channel.port1.onmessage = e => resolve(e.data);
                    ready.active.postMessage(address, [channel.port2]);
                });
            }`;
            expect(await open('seed', app + '/restore')).toMatchObject({ status: 'dispatched' });
            await vi.waitFor(async () => expect(await evaluate('seed', 'document.body?.textContent'))
                .toMatchObject({ result: { value: 'app' } }));
            expect(await evaluate('seed', `(async () => {
                document.cookie = 'refresh=fixture-0; Path=/; Max-Age=86400';
                await navigator.serviceWorker.register('/worker.js');
                const cached = await fetch(${resource('/cached')}).then(r=>r.text());
                return [cached, ...await (${worker})(${resource('/worker-fetch')})];
            })()`)).toMatchObject({ result: { value: ['real /cached', 'real /worker-start', 'real /worker-fetch'] } });
            await runtime.stopSession?.('seed');

            arrivals.length = 0;
            expect(await open('cached', app + '/cached')).toMatchObject({ status: 'dispatched' });
            await vi.waitFor(async () => expect(await evaluate('cached', 'document.body?.textContent'))
                .toMatchObject({ result: { value: 'app' } }));
            expect(await evaluate('cached', `fetch(${resource('/cached')}).then(r=>r.text())`))
                .toMatchObject({ result: { value: 'real /cached' } });
            expect(arrivals).not.toContain('/cached');
            await runtime.stopSession?.('cached');

            const prefsFile = join(profiles.resolveProfileDirectory(profileId), 'Default', 'Preferences');
            const originalPreferences = JSON.parse(await readFile(prefsFile, 'utf8'));
            await writeFile(prefsFile, JSON.stringify({ ...originalPreferences,
                session: { ...originalPreferences.session, restore_on_startup: 4, startup_urls: [app + '/restore'] } }));

            const rules = BrowserRequestRulesV1Schema.parse({ v: 1, services: [
                { id: 'sign-in', name: 'Sign-in', origins: [app], mode: 'passThrough' },
                { id: 'stripe', name: 'Stripe', origins: [origin], mode: 'answers',
                    answers: ['/worker-start', '/cached', '/fresh', '/prefetched'].map(path => ({
                        method: 'GET', path, status: 200,
                        headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=86400' },
                        body: { encoding: 'utf8', data: 'prepared ' + path },
                    })) },
                { id: 'secure', name: 'Secure', origins: [secureOrigin], mode: 'answers', answers: [
                    { method: 'GET', path: '/worker-fetch', status: 200, headers: { 'Access-Control-Allow-Origin': '*' },
                        body: { encoding: 'utf8', data: 'prepared HTTPS worker' } },
                ] },
            ] });
            for (const id of ['prepared-first', 'prepared-second']) {
                arrivals.length = 0;
                connections = 0;
                oldTabs.length = 0;
                expect(await runtime.requestRules.set(id, rules, { readRecording: async () => Buffer.alloc(0) }))
                    .toMatchObject({ ok: true });
                expect(await open(id, app + '/prepared')).toMatchObject({ status: 'dispatched' });
                await vi.waitFor(async () => expect(await evaluate(id, 'document.body?.textContent'))
                    .toMatchObject({ result: { value: 'app' } }));
                const observed = await evaluate(id, `(async () => {
                    const signedIn = await fetch('/refresh', { method: 'POST' }).then(r => r.text());
                    const preconnect = document.createElement('link');
                    preconnect.rel = 'preconnect';
                    preconnect.href = ${JSON.stringify(secureOrigin)};
                    document.head.append(preconnect);
                    const prefetch = document.createElement('link');
                    prefetch.rel = 'prefetch';
                    prefetch.href = ${resource('/prefetched')};
                    await new Promise((resolve, reject) => {
                        prefetch.onload = resolve;
                        prefetch.onerror = reject;
                        document.head.append(prefetch);
                    });
                    return [signedIn, await fetch(${resource('/cached')}).then(r => r.text()),
                        await fetch(${resource('/fresh')}).then(r => r.text()),
                        ...await (${worker})(${JSON.stringify(secureOrigin + '/worker-fetch')})];
                })()`);
                await runtime.stopSession?.(id);
                expect({ observed, oldTabs, arrivals, connections }).toMatchObject({
                    observed: { result: { value: ['signed in', 'prepared /cached', 'prepared /fresh',
                        'prepared /worker-start', 'prepared HTTPS worker'] } },
                    oldTabs: [], arrivals: [], connections: 0,
                });

                arrivals.length = 0;
                const ordinary = id + '-ordinary';
                expect(await open(ordinary, app + '/after')).toMatchObject({ status: 'dispatched' });
                await vi.waitFor(async () => expect(await evaluate(ordinary, 'document.body?.textContent'))
                    .toMatchObject({ result: { value: 'app' } }));
                expect(await evaluate(ordinary, "fetch('/signed-in').then(r => r.text())"))
                    .toMatchObject({ result: { value: 'signed in' } });
                expect(await evaluate(ordinary, `Promise.all([${resource('/fresh')}, ${resource('/prefetched')}]
                    .map(url => fetch(url).then(r => r.text())))`))
                    .toMatchObject({ result: { value: ['real /fresh', 'real /prefetched'] } });
                if (id === 'prepared-first') expect(arrivals).toEqual(expect.arrayContaining(['/fresh', '/prefetched']));
                await runtime.stopSession?.(ordinary);
            }
            expect(tokenVersion).toBe(2);
        } finally {
            if (runtime.ok) await runtime.dispose?.();
            outside.close();
            outside.closeAllConnections();
            page.close();
            page.closeAllConnections();
            await rm(root, { force: true, recursive: true });
            vi.unstubAllEnvs();
        }
    });
});
