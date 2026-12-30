import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { describe, expect, it, vi } from 'vitest';

import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import { hasPreparedRequestsChromium, managedBrowserRuntimeHome, resolvePreparedRequestsChromium } from './preparedRequestsChromium.testkit';

describe.skipIf(!hasPreparedRequestsChromium)('prepared answers with real requests in managed Chromium', () => {
    it.each(['pass alone', 'alongside a sealed service'])('answers prepared paths %s', async mode => {
        const root = await mkdtemp(join(tmpdir(), 'happier-browser-pass-'));
        if (managedBrowserRuntimeHome) vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedBrowserRuntimeHome);
        const arrived: string[] = [];
        const app = createServer((request, response) => {
            arrived.push(request.method + ' ' + request.url);
            response.setHeader('Access-Control-Allow-Origin', '*');
            if (request.url === '/worker.js') {
                response.setHeader('content-type', 'text/javascript');
                response.end(`fetch(${JSON.stringify(preview + '/answer?example=one')}, {headers:{'X-Fixture':'present'}})
                    .then(r => r.text()).then(postMessage, () => postMessage('worker blocked'))`);
            } else if (request.url === '/') {
                response.setHeader('content-type', 'text/html');
                response.end('<!doctype html><link rel="icon" href="data:,"><title>preview app</title>');
            } else {
                response.end('real ' + request.url);
            }
        });
        let sealedConnections = 0;
        const sealed = createServer((_request, response) => response.end('real sealed service'));
        sealed.on('connection', () => { sealedConnections += 1; });
        app.listen(0, '0.0.0.0');
        sealed.listen(0, '0.0.0.0');
        await Promise.all([once(app, 'listening'), once(sealed, 'listening')]);
        const appPort = (app.address() as AddressInfo).port;
        const appAddress = `http://127.0.0.1:${appPort}`;
        const preview = `http://localhost:${appPort}`;
        const sealedAddress = 'http://localhost:' + (sealed.address() as AddressInfo).port;
        const profileStore = createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        const createRuntime = createProductBrowserSidecarControlAdapterFactory({
            profileStore,
            resolveManagedCandidate: resolvePreparedRequestsChromium,
        });
        const runtime = await createRuntime({ machineId: 'machine' });
        try {
            if (!runtime.ok || !runtime.contextCapture) throw new Error('Managed Chromium is required');
            const capture = runtime.contextCapture;
            const broker = createBrowserDaemonControlBroker();
            broker.registerAdapter(runtime.adapter);
            const control = createBrowserDaemonControlRoutes({ broker, requestRules: runtime.requestRules });
            const execute = createBrowserDaemonRuntimeActionExecutor({
                control, featureGate: { isEnabled: () => true, refresh: async () => {} },
            });
            const browserSessionId = 'preview';
            const viewId = 'view';
            const rules: BrowserRequestRulesV1 = { v: 1, services: [{
                id: 'preview', name: 'Preview', mode: 'answers', unanswered: 'pass', origins: [preview],
                answers: [
                    { method: 'GET', path: '/answer', query: 'example=one', status: 200,
                        headers: { 'access-control-allow-origin': '*', 'content-type': 'text/plain' },
                        body: { encoding: 'utf8', data: 'prepared worker' } },
                    { method: 'GET', path: '/popup', status: 200, headers: { 'content-type': 'text/html' },
                        body: { encoding: 'utf8', data: '<link rel="icon" href="data:,">prepared popup' } },
                ],
            }] };
            if (mode === 'alongside a sealed service') {
                rules.services.push({ id: 'sealed', name: 'Sealed', mode: 'answers', origins: [sealedAddress] });
            }
            const context = { surface: 'cli' } as const;
            const setRules = (rules: BrowserRequestRulesV1) => execute({
                actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, context, input: { browserSessionId, rules,
                    ...(mode === 'pass alone' ? { liveAnswers: true } : {}) },
            });
            expect(await setRules(rules)).toMatchObject({ ok: true });
            expect(await execute({ actionId: 'browser.view.open', context, input: {
                kind: 'openView', commandId: 'open', browserSessionId, viewId, platform: 'web', engineOverride: 'managed',
                target: { kind: 'externalUrl', targetId: 'preview-page', url: appAddress + '/' },
            } })).toMatchObject({ status: 'dispatched' });
            const page = capture.resolvePageHandle({ browserSessionId, viewId })!;
            const evaluate = (expression: string) => capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate',
                params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } });
            await vi.waitFor(async () => expect(await evaluate('document.title')).toMatchObject({ result: { value: 'preview app' } }));
            const passUrl = (path: string) => JSON.stringify(preview + path);
            expect(await evaluate(`Promise.all([
                fetch(${passUrl('/live')}).then(r => r.text()),
                fetch(${passUrl('/answer?example=two')}).then(() => 'leaked query', () => 'blocked query'),
                fetch(${passUrl('/answer?example=one')}, {method: 'POST'}).then(() => 'leaked method', () => 'blocked method'),
                new Promise(resolve => { const worker = new Worker('/worker.js'); worker.onmessage = event => resolve(event.data); }),
                ${mode === 'pass alone' ? '"no sealed service"' : `fetch(${JSON.stringify(sealedAddress + '/missing')})
                    .then(() => 'leaked sealed request', () => 'blocked sealed request')`},
            ])`)).toMatchObject({ result: { value: [
                'real /live', 'blocked query', 'blocked method', 'prepared worker',
                mode === 'pass alone' ? 'no sealed service' : 'blocked sealed request',
            ] } });
            expect(await evaluate(`Boolean(open(${passUrl('/popup')}))`)).toMatchObject({ result: { value: true } });
            const popup = await vi.waitFor(() => {
                const view = control.listViews(browserSessionId).find(candidate => candidate.viewId !== viewId);
                expect(view).toBeDefined();
                const handle = capture.resolvePageHandle({ browserSessionId, viewId: view!.viewId });
                expect(handle).toBeDefined();
                return handle!;
            });
            await vi.waitFor(async () => expect(await capture.transport.dispatchPageCommand({ ...popup, method: 'Runtime.evaluate',
                params: { expression: 'document.body?.textContent', returnByValue: true },
            })).toMatchObject({ result: { value: 'prepared popup' } }));
            expect(await execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.read, context, input: { browserSessionId } }))
                .toMatchObject({ unanswered: expect.arrayContaining([
                    { serviceId: 'preview', method: 'GET', address: preview + '/answer' },
                    { serviceId: 'preview', method: 'POST', address: preview + '/answer' },
                    ...(mode === 'pass alone' ? [] : [{ serviceId: 'sealed', method: 'GET', address: sealedAddress + '/missing' }]),
                ]) });
            if (mode === 'pass alone') {
                const replacement = structuredClone(rules);
                replacement.services[0]!.answers![0]!.body = { encoding: 'utf8', data: 'updated draft' };
                expect(await setRules(replacement)).toEqual({ ok: true, changed: true });
                expect(await setRules(replacement)).toEqual({ ok: true, changed: false });
                expect(await evaluate(`Promise.all([
                    fetch(${passUrl('/answer?example=one')}).then(r => r.text()),
                    fetch(${passUrl('/live')}).then(r => r.text()),
                ])`)).toMatchObject({ result: { value: ['updated draft', 'real /live'] } });
            }
            expect(arrived).toContain('GET /live');
            expect(arrived.filter(request => /\s\/(answer|popup)\b/.test(request))).toEqual([]);
            expect(sealedConnections).toBe(0);
        } finally {
            try {
                if (runtime.ok) await runtime.dispose?.();
            } finally {
                await Promise.all([app, sealed].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
                vi.unstubAllEnvs();
                await rm(root, { recursive: true, force: true });
            }
        }
    }, 30_000);
});
