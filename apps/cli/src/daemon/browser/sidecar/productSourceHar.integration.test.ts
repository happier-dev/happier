import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createSurfaceInputControl } from '../../surfaces/inputControl';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { readArtifactWorkspaceFile } from '@/session/actions/publishArtifactFromWorkspaceFile';
import { writeReviewedHar } from '../diagnostics/saveHar';
import type { RuntimeActionIdV1 } from '@happier-dev/protocol';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

vi.mock('@/configuration', async importOriginal => {
    const actual = await importOriginal<typeof import('@/configuration')>();
    return { ...actual, configuration: new Proxy(actual.configuration, { get(target, key, receiver) {
        if (key === 'happyHomeDir') return process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME;
        return Reflect.get(target, key, receiver);
    } }) };
});

describe.skipIf(!process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME)('managed browser HAR', () => {
    it('saves reviewed answers across a confidential fill and replays both pages with the server off', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-browser-har-'));
        const secret = {
            authorization: 'fixture-authorization', cookie: 'fixture-cookie', setCookie: 'fixture-set-cookie',
            api: 'fixture-api', query: 'fixture-query', password: 'fixture-password', token: 'fixture-token',
            filled: 'fixture-confidential-fill',
        };
        const server = createServer((request, response) => {
            const url = new URL(request.url ?? '/', 'http://fixture');
            const path = url.pathname;
            if (path === '/') {
                response.setHeader('Set-Cookie', ['fixture=' + secret.cookie, 'lang=en', 'consent=1', 'theme=dark']);
                response.setHeader('Content-Type', 'text/html');
                response.end('<input id="secret" type="password">');
                return;
            }
            if (path === '/journey') {
                response.setHeader('Content-Type', 'text/html');
                response.end('<!doctype html><title>Fixture catalog</title><script>'
                    + 'async function loadItems(apiKey) {'
                    + 'const query = new URLSearchParams({api_key: apiKey, page: "1"});'
                    + 'const first = await fetch("/items?" + query).then(response => response.json());'
                    + 'query.set("page", "2"); query.set("cursor", first.next_page_token);'
                    + 'const second = await fetch("/items?" + query).then(response => response.json());'
                    + 'return [first, second];'
                    + '}</script>');
                return;
            }
            response.setHeader('Content-Type', 'application/json');
            if (path === '/items') {
                const cursor = 'fixture-next-page';
                if (url.searchParams.get('page') === '1') {
                    response.end(JSON.stringify({ currency: 'en-GB', items: [{ id: 1 }], next_page_token: cursor }));
                } else if (url.searchParams.get('page') === '2' && url.searchParams.get('cursor') === cursor) {
                    response.end(JSON.stringify({ items: [{ id: 2 }] }));
                } else {
                    response.writeHead(404).end();
                }
            } else if (path === '/earlier') response.end(JSON.stringify({ count: 2, echoes: Object.values(secret).slice(0, -1) }));
            else if (path === '/submit') {
                response.setHeader('Set-Cookie', 'fixture=' + secret.setCookie);
                response.end(JSON.stringify({ access_token: secret.token, success: true }));
            } else response.end(JSON.stringify({ path, ready: true }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('HAR fixture did not bind');
        const origin = 'http://127.0.0.1:' + address.port;
        const control = createSurfaceInputControl({});
        const profileStore = createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        const runtime = await createProductBrowserSidecarControlAdapterFactory({ profileStore })({
            machineId: 'har-fixture', resolveInputControl: () => control,
        });
        try {
            if (!runtime.ok || !runtime.contextCapture || !runtime.har) throw new Error('Managed HAR runtime unavailable');
            const view = { browserSessionId: 'har-fixture', viewId: 'page' };
            const broker = createBrowserDaemonControlBroker();
            broker.registerAdapter(runtime.adapter);
            const routes = createBrowserDaemonControlRoutes({ broker, har: runtime.har, requestRules: runtime.requestRules,
                saveReviewedHar: (review, context) => writeReviewedHar({ ...review, rootPath: root, signal: context.signal }),
                readRequestRulesRecording: async (path, context) => (await readArtifactWorkspaceFile({
                    caller: { rootPath: root, directory: root, machineId: 'har-fixture' }, path, signal: context.signal,
                })).bytes });
            const execute = createBrowserDaemonRuntimeActionExecutor({ control: routes,
                featureGate: { isEnabled: () => true, refresh: async () => {} } });
            const action = (actionId: RuntimeActionIdV1, input: unknown, account = 'fixture-owner') => execute({
                actionId, input, context: { surface: 'cli', defaultSessionId: view.browserSessionId, runtimeAccountId: account },
            });
            expect(await runtime.adapter.dispatchCommand({ kind: 'openView', commandId: 'open', focus: true, ...view,
                platform: 'web', target: { kind: 'externalUrl', targetId: 'fixture', url: origin } }))
                .toMatchObject({ status: 'dispatched' });
            const capture = runtime.contextCapture;
            const handle = capture.resolvePageHandle(view);
            if (!handle) throw new Error('Managed HAR view unavailable');
            const evaluateIn = (page: typeof handle, expression: string) =>
                capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate',
                    params: { expression, returnByValue: true, awaitPromise: true } });
            const evaluate = (expression: string) => evaluateIn(handle, expression);
            await vi.waitFor(async () => expect(await evaluate('Boolean(document.querySelector("#secret"))'))
                .toMatchObject({ result: { value: true } }), { timeout: 15_000 });
            expect(await action('browser.har.record.start', { browserSessionId: view.browserSessionId, origins: [origin] }))
                .toEqual({ ok: true });
            expect(await evaluate('fetch("/earlier").then(r => r.json()).then(r => r.count)'))
                .toMatchObject({ result: { value: 2 } });
            expect(await evaluate('fetch("/submit?api_key=' + secret.query + '", ' + JSON.stringify({
                method: 'POST', headers: { Authorization: 'Bearer ' + secret.authorization, 'X-Api-Key': secret.api,
                    'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'test', password: secret.password }),
            }) + ').then(r => r.json()).then(r => r.success)')).toMatchObject({ result: { value: true } });
            await control.beginConfidentialityHold();
            expect(await evaluate('document.querySelector("#secret").focus(); document.querySelector("#secret").value = '
                + JSON.stringify(secret.filled) + '; fetch("/held").then(r => r.json()).then(r => r.ready)'))
                .toMatchObject({ result: { value: true } });
            expect(await evaluate('document.querySelector("#secret").value = ""; true')).toMatchObject({ result: { value: true } });
            expect(control.clearConfidentialityHold()).toBe(true);
            expect(await evaluate('fetch("/after").then(r => r.json()).then(r => r.ready)'))
                .toMatchObject({ result: { value: true } });

            await capture.transport.dispatchPageCommand({ ...handle, method: 'Page.navigate',
                params: { url: origin + '/journey' } });
            await vi.waitFor(async () => expect(await evaluate('document.title'))
                .toMatchObject({ result: { value: 'Fixture catalog' } }));
            const pages = [{ currency: 'en-GB', items: [{ id: 1 }], next_page_token: 'fixture-next-page' },
                { items: [{ id: 2 }] }];
            expect(await evaluate('loadItems(' + JSON.stringify(secret.query) + ')'))
                .toMatchObject({ result: { value: pages } });

            expect(await action('browser.har.record.stop', {}, 'another-account')).toMatchObject({ ok: false });
            const review = await action('browser.har.record.stop', {});
            if (!review || typeof review !== 'object' || !('entries' in review) || !Array.isArray(review.entries)
                || !('partial' in review)) throw new Error('Review unavailable');
            await writeFile(join(root, 'occupied.har'), 'intervening edit');
            expect(await action('browser.har.record.save', { recordingFile: 'occupied.har' }))
                .toMatchObject({ ok: false, errorCode: 'expected_file_absent' });
            expect(await readFile(join(root, 'occupied.har'), 'utf8')).toBe('intervening edit');
            expect(await action('browser.har.record.save', { recordingFile: 'answers.har' }))
                .toMatchObject({ recordingFile: 'answers.har' });
            const saved = await readFile(join(root, 'answers.har'), 'utf8');
            for (const [field, value] of Object.entries(secret)) {
                expect(JSON.stringify(review).includes(value), field).toBe(false);
                expect(saved.includes(value), field).toBe(false);
            }
            expect(review.partial).toBe(true);
            expect(JSON.parse(saved).log.entries).toEqual(review.entries);
            const answers = Object.fromEntries(review.entries
                .filter(entry => entry.response.content.mimeType === 'application/json').map(entry => [
                    new URL(entry.request.url).pathname, JSON.parse(entry.response.content.text ?? 'null'),
                ]));
            expect(answers).toMatchObject({
                '/earlier': { count: 2, echoes: Array(7).fill('REDACTED') },
                '/submit': { access_token: 'REDACTED', success: true },
                '/after': { path: '/after', ready: true },
            });
            await runtime.stopSession?.(view.browserSessionId);
            expect(await action('browser.har.record.save', { recordingFile: 'after-exit.har' })).toMatchObject({ ok: false });
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

            const replay = { browserSessionId: 'har-replay', viewId: 'page' };
            expect(await execute({
                actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
                context: { surface: 'cli', runtimeAccountId: 'fixture-owner', defaultSessionId: replay.browserSessionId },
                input: { browserSessionId: replay.browserSessionId, rules: { v: 1, services: [
                    { id: 'catalog', name: 'Catalog', mode: 'answers', origins: [origin], recordingFile: 'answers.har' },
                ] } },
            })).toEqual({ ok: true });
            expect(await runtime.adapter.dispatchCommand({ kind: 'openView', commandId: 'replay', focus: true, ...replay,
                platform: 'web', target: { kind: 'externalUrl', targetId: 'fixture', url: origin + '/journey' } }))
                .toMatchObject({ status: 'dispatched' });
            const replayPage = capture.resolvePageHandle(replay);
            if (!replayPage) throw new Error('Replay view unavailable');
            await vi.waitFor(async () => expect(await evaluateIn(replayPage, 'document.title'))
                .toMatchObject({ result: { value: 'Fixture catalog' } }));
            expect(await evaluateIn(replayPage, 'loadItems("different-live-api-key")'))
                .toMatchObject({ result: { value: pages } });
            expect(await evaluateIn(replayPage, 'fetch("/items?api_key=different-live-api-key&page=999").then(() => false, () => true)'))
                .toMatchObject({ result: { value: true } });
        } finally {
            if (runtime.ok) await runtime.dispose?.();
            if (server.listening) {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
            await rm(root, { recursive: true, force: true });
        }
    }, 60_000);
});
