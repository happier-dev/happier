import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
    decideDeploymentVersionV1, DeploymentVersionBrowserAnswerInputV1Schema, type DeploymentVersionServingV1,
} from '../../protocol/src/deployments/deploymentVersionsV1.js';
import { ANALYTICS_DIRECT_SOURCE_KEY } from './attribution.js';
import * as Analytics from './index.js';

describe('Deployment version client', () => {
    it('enrolls only on the next view when consent arrives during hydration', async () => {
        const ordinary = { key: 'trial', revision: 1, versionId: 'original', value: { kind: 'text' as const, text: 'Original' } };
        const fetch = vi.fn(async () => Response.json({
            visitorId: 'visitor', versions: [{ ...ordinary, versionId: 'b', value: { kind: 'text', text: 'Alternate' } }],
        }));
        const hydrated = Analytics.createDeploymentVersions({
            endpoint: 'https://home.example.test/answer', fetch, initialAnswer: { versions: [ordinary] },
        });
        const hydrationView = { path: '/signup', view: {} };
        await hydrated.load({ ...hydrationView, consent: 'unknown' });
        await hydrated.load({ ...hydrationView, consent: 'allowed' });
        expect(hydrated.variant('trial')).toBe('Original');
        expect(fetch).not.toHaveBeenCalled();
        await hydrated.load({ path: '/signup', view: {}, consent: 'allowed' });
        expect(fetch).toHaveBeenCalledOnce();
        expect(hydrated.variant('trial')).toBe('Alternate');
    });
    it('keeps a serving-only pin across loads and consent changes', async () => {
        const { createDeploymentVersions } = Analytics;
        const endpoint = 'https://home.example.test/retained-pin';
        const retainedPin = { testId: 'test', visitorId: 'test-visitor', round: 1, allocationRevision: 2, versionId: 'b', untilMs: null };
        const answer = { visitorId: 'visitor', versions: [{ key: 'trial', revision: 3, versionId: 'b',
            value: { kind: 'text', text: 'Alternate' }, retainedPin }] };
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage.get(key),
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        const requests: unknown[] = [];
        const fetch: typeof globalThis.fetch = async (_, options) => {
            const request = JSON.parse(String(options?.body));
            requests.push(request);
            return Response.json(request.consent === 'allowed' ? answer : { versions: [] });
        };
        try {
            const client = createDeploymentVersions({ endpoint, fetch, initialAnswer: answer as Analytics.DeploymentVersionAnswer });
            const view = { path: '/', consent: 'allowed' } as const;
            expect((await client.load(view))?.versions[0]).not.toHaveProperty('assignment');
            expect(client.variant('trial')).toBe('Alternate');
            expect(client.readVersionContext()).toEqual([{
                kind: 'test', testId: 'test', visitorId: 'test-visitor', version: 'b', round: 1, allocationRevision: 2,
            }]);
            const reopened = createDeploymentVersions({ endpoint, fetch });
            await reopened.load(view);
            await reopened.load(view);
            await reopened.load({ ...view, consent: 'refused' });
            await createDeploymentVersions({ endpoint, fetch }).load(view);
            expect(requests).toMatchObject([{ pins: [retainedPin] }, { pins: [retainedPin] }, { pins: [] }, { pins: [] }]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('carries consented entry attribution through navigation and strips it after refusal', async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        const ownPage = new URL('https://site.example/next');
        const requests: unknown[] = [];
        const fetch: typeof globalThis.fetch = async (_, options) => {
            requests.push(JSON.parse(String(options?.body)));
            return Response.json({ versions: [] });
        };
        try {
            vi.stubGlobal('navigator', { doNotTrack: '1' });
            const client = Analytics.createAnalyticsClient({ url: 'https://home.example.test/events', key: 'pub_test',
                respectDoNotTrack: false, flushOnPageHide: false, captureWebVitals: false });
            const consent = () => client.isTrackingAllowed() ? 'allowed' as const : 'refused' as const;
            const options = { endpoint: 'https://home.example.test/answer', fetch };
            const old = Analytics.createDeploymentVersions({ ...options,
                document: { location: new URL('https://site.example/'), referrer: 'https://newsletter.example/edition' } });
            await old.load({ path: '/?utm_source=newsletter&utm_campaign=launch', consent: consent() });
            await old.load({ path: '/next?utm_campaign=unrelated', consent: consent() });
            const next = Analytics.createDeploymentVersions({ ...options,
                document: { location: ownPage, referrer: '' } });
            await next.load({ path: '/next', consent: consent() });
            client.optOut();
            await next.load({ path: '/next?utm_campaign=refused', consent: consent() });
            expect(requests).toEqual([
                expect.objectContaining({ path: '/', facts: { source: 'newsletter.example', campaign: 'launch' } }),
                expect.objectContaining({ path: '/next', facts: { source: 'newsletter.example', campaign: 'launch' } }),
                expect.objectContaining({ path: '/next', facts: { source: 'newsletter.example', campaign: 'launch' } }),
                { path: '/next', consent: 'refused', pins: [] },
            ]);
            expect(storage.size).toBe(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('sends Direct entry facts through the Home schema and enrolls only that audience', async () => {
        const serving = {
            versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }, { id: 'b', value: { kind: 'text', text: 'Alternate' } }],
            originalVersionId: 'a', allowedOrigins: [],
            rules: [{ id: 'everyone', kind: 'everyone', versionId: 'a', off: false }],
            test: {
                id: 'trial', ruleId: 'everyone', round: 1, allocationRevision: 2, startedAtMs: 1,
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: 10, resultOnMs: 20, state: 'running', endedAtMs: null, keptVersionId: null,
                visitors: { source: ANALYTICS_DIRECT_SOURCE_KEY },
            },
        } satisfies DeploymentVersionServingV1;
        const row = { serving, key: 'trial', revision: 2 };
        const decisions: Array<ReturnType<typeof decideDeploymentVersionV1>> = [];
        const fetch: typeof globalThis.fetch = async (_, options) => {
            const request = DeploymentVersionBrowserAnswerInputV1Schema.parse(JSON.parse(String(options?.body)));
            decisions.push(decideDeploymentVersionV1(row, request, 5));
            return Response.json({ versions: [] });
        };
        const storage = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        try {
            const options = { endpoint: 'https://home.example.test/answer', fetch };
            const first = Analytics.createDeploymentVersions({ ...options, document: {
                location: new URL('https://site.example/'), referrer: '',
            } });
            const second = Analytics.createDeploymentVersions({ ...options, document: {
                location: new URL('https://site.example/next'), referrer: 'https://site.example/',
            } });
            const visit = { consent: 'allowed', visitorId: 'visitor' } as const;
            await first.load({ ...visit, path: '/' });
            await second.load({ ...visit, path: '/next' });

            expect(decisions.map(decision => decision?.assignment?.testId)).toEqual(['trial', 'trial']);
            const olderScript = DeploymentVersionBrowserAnswerInputV1Schema.parse({ ...visit, path: '/', pins: [] });
            const ordinary = decideDeploymentVersionV1(row, olderScript, 5);
            expect(ordinary).toMatchObject({ versionId: 'a' });
            expect(ordinary).not.toHaveProperty('assignment');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each(['available', 'blocked'] as const)('uses only known entry attribution across Google, an inside page and reload with %s storage', async (storageMode) => {
        const storage = new Map<string, string>();
        const unavailable = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
        vi.stubGlobal('sessionStorage', storageMode === 'available' ? {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        } : { getItem: unavailable, setItem: unavailable, removeItem: unavailable });
        const requests: unknown[] = [];
        const fetch: typeof globalThis.fetch = async (_, options) => {
            requests.push(JSON.parse(String(options?.body)));
            return Response.json({ versions: [] });
        };
        let navigation: NavigationTimingType = 'navigate';
        vi.stubGlobal('performance', { getEntriesByType: () => [{ type: navigation }] });
        try {
            const load = (path: string, referrer: string) => Analytics.createDeploymentVersions({
                endpoint: 'https://home.example.test/answer', fetch, document: {
                    location: new URL(path, 'https://site.example/'), referrer,
                },
            }).load({ path, consent: 'allowed' });
            await load('/', 'https://google.com/search');
            await load('/next', 'https://site.example/');
            navigation = 'reload';
            await load('/next', '');
            navigation = 'navigate';
            if (storageMode === 'available') await load('/referrer-hidden', '');
            storage.clear();
            await load('/inside', 'https://site.example/next');
            const source = { facts: { source: 'google.com' } };
            const inside = { path: '/next', consent: 'allowed', pins: [] };
            expect(requests).toEqual([
                expect.objectContaining(source),
                storageMode === 'available' ? expect.objectContaining(source) : inside,
                storageMode === 'available' ? expect.objectContaining(source) : inside,
                ...(storageMode === 'available' ? [expect.objectContaining(source)] : []),
                { ...inside, path: '/inside' },
            ]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('counts a direct visit when the site reloads the page after consent, and keeps it inside', async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        let navigation: NavigationTimingType = 'navigate';
        vi.stubGlobal('performance', { getEntriesByType: () => [{ type: navigation }] });
        const facts: unknown[] = [];
        try {
            const load = (path: string, referrer: string, consent: 'allowed' | 'unknown') => Analytics.createDeploymentVersions({
                endpoint: 'https://home.example.test/answer',
                document: { location: new URL(path, 'https://site.example/'), referrer },
                fetch: async (_, options) => {
                    facts.push(JSON.parse(String(options?.body)).facts);
                    return Response.json({ versions: [] });
                },
            }).load({ path, consent });
            await load('/', '', 'unknown');
            navigation = 'reload';
            await load('/', '', 'allowed');
            navigation = 'navigate';
            await load('/next', 'https://site.example/', 'allowed');
            expect(facts).toEqual([undefined, { source: ANALYTICS_DIRECT_SOURCE_KEY }, { source: ANALYTICS_DIRECT_SOURCE_KEY }]);

            storage.clear();
            facts.length = 0;
            await load('/inside', 'https://site.example/', 'unknown');
            navigation = 'reload';
            await load('/inside', 'https://site.example/', 'allowed');
            expect(facts).toEqual([undefined, undefined]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps a no-referrer campaign with Direct and sends no attribution without consent', async () => {
        const requests: unknown[] = [];
        const client = Analytics.createDeploymentVersions({
            endpoint: 'https://home.example.test/answer',
            document: { location: new URL('https://site.example/?utm_campaign=launch'), referrer: '' },
            fetch: async (_, options) => {
                requests.push(JSON.parse(String(options?.body)));
                return Response.json({ versions: [] });
            },
        });
        await client.load({ path: '/?utm_campaign=launch', consent: 'refused' });
        await client.load({ path: '/?utm_campaign=launch', consent: 'allowed' });
        expect(requests).toEqual([
            { path: '/', consent: 'refused', pins: [] },
            { path: '/', consent: 'allowed', pins: [], facts: { source: ANALYTICS_DIRECT_SOURCE_KEY, campaign: 'launch' } },
        ]);
    });

    it('serves the original for a missing answer, rejected request, or answer after a view ends', async () => {
        expect(Analytics).toHaveProperty('createDeploymentVersions');
        const { createDeploymentVersions } = Analytics;
        const endpoint = 'https://home.example.test/answer';
        const chosen = { key: 'signup-page', revision: 2, versionId: 'b', value: { kind: 'text', text: 'Join now' } };
        const unanswered = createDeploymentVersions({ endpoint, fetch: async () => Response.json({ versions: [] }) });
        await unanswered.load({ path: '/', consent: 'allowed' });
        expect(unanswered.variant('signup-page', 'Sign up')).toBe('Sign up');

        const refused = createDeploymentVersions({ endpoint, fetch: async () => new Response(null, { status: 403 }) });
        await refused.load({ path: '/', consent: 'allowed' });
        expect(refused.variant('signup-page', 'Sign up')).toBe('Sign up');

        const abort = new AbortController();
        const late = createDeploymentVersions({ endpoint, fetch: async () => {
            abort.abort();
            return Response.json({ versions: [chosen] });
        } });
        await late.load({ path: '/', consent: 'allowed', signal: abort.signal });
        expect(late.variant('signup-page', 'Sign up')).toBe('Sign up');

        const transport = vi.fn(async () => Response.json({ versions: [] }));
        const hydrated = createDeploymentVersions({ endpoint, fetch: transport, initialAnswer: {
            versions: [{ ...chosen, value: { kind: 'text', text: 'Join now' } }],
        } });
        await hydrated.load({ path: '/', consent: 'allowed' });
        expect(hydrated.variant('signup-page', 'Sign up')).toBe('Join now');
        expect(transport).not.toHaveBeenCalled();
    });

    it('falls back without following a redirect from the Home', async () => {
        let redirectedRequests = 0;
        const server = createServer((request, response) => {
            if (request.url === '/answer') {
                response.writeHead(307, { location: '/elsewhere' }).end();
                return;
            }
            redirectedRequests++;
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
                versions: [{ key: 'trial', revision: 1, versionId: 'b', value: { kind: 'text', text: 'Alternate' } }],
            }));
        });
        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
            const client = Analytics.createDeploymentVersions({ endpoint: `http://127.0.0.1:${address.port}/answer` });
            expect.soft(await client.load({ path: '/', consent: 'allowed' })).toBeUndefined();
            expect.soft(client.variant('trial', 'Original')).toBe('Original');
            expect(redirectedRequests).toBe(0);
        } finally {
            await new Promise<void>((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
                server.closeAllConnections();
            });
        }
    });

    it('discards the whole malformed answer, including its assignment', async () => {
        const client = Analytics.createDeploymentVersions({
            endpoint: 'https://home.example.test/answer',
            fetch: async () => Response.json({
                visitorId: 'visitor',
                versions: [{
                    key: 'trial', revision: 2, versionId: 'b', value: { kind: 'text', text: 'Alternate' },
                    assignment: { testId: 'experiment', visitorId: 'visitor', round: 0,
                        allocationRevision: 2, versionId: 'b', untilMs: null },
                }],
            }),
        });
        expect.soft(await client.load({ path: '/', consent: 'allowed' })).toBeUndefined();
        expect(client.variant('trial', 'Original')).toBe('Original');
    });

    it('takes over an ordinary server-rendered answer without asking again before consent', async () => {
        const fetch = vi.fn(async () => Response.json({ versions: [] }));
        const hydrated = Analytics.createDeploymentVersions({ endpoint: 'https://home.example.test/answer', fetch, initialAnswer: {
            versions: [{ key: 'signup-page', revision: 2, versionId: 'b', value: { kind: 'text', text: 'Join now' } }],
        } });
        expect(hydrated.variant('signup-page', 'Sign up')).toBe('Join now');
        await hydrated.load({ path: '/', consent: 'unknown' });
        expect(hydrated.variant('signup-page', 'Sign up')).toBe('Join now');
        expect(fetch).not.toHaveBeenCalled();
    });
});

it.each([
    { value: { kind: 'branch', name: 'compact' }, selected: 'compact', outcome: 'shown' },
    { value: { kind: 'text', text: 'Join now' }, selected: 'Join now', outcome: 'couldnt_show' },
] as const)('reports assignment and $outcome explicitly for a $value.kind version', async ({ value, selected, outcome }) => {
    const events: Analytics.AnalyticsEventPayload[] = [];
    const analytics = Analytics.createAnalyticsClient({
        url: 'https://analytics.example.test/events', key: 'pub_test', flushOnPageHide: false,
        fetch: async (_url, request) => {
            events.push(...(JSON.parse(String(request?.body)) as { events: Analytics.AnalyticsEventPayload[] }).events);
            return new Response(null, { status: 204 });
        },
    });
    try {
        const assignment = { testId: 'test', visitorId: 'test-visitor', round: 1, allocationRevision: 1, versionId: 'b', untilMs: null };
        const client = Analytics.createDeploymentVersions({
            endpoint: 'https://home.example.test/answer', analytics,
            fetch: async () => Response.json({
                visitorId: 'visitor', versions: [{ key: 'signup-page', revision: 1, versionId: 'b', value, assignment }],
            }),
        });
        await client.load({ path: '/', consent: 'allowed' });
        expect(client.variant('signup-page', 'Original')).toBe(selected);
        await analytics.flush();
        expect(events).toEqual([]);

        client.reportOutcome('signup-page', 'assigned');
        client.reportOutcome('signup-page', outcome);
        await analytics.flush();
        expect(events.map(event => [event.name, event.versionContext])).toEqual(['assigned', outcome].map(outcome => [
            '$version', [{ kind: 'test', testId: 'test', visitorId: 'test-visitor', round: 1, allocationRevision: 1,
                version: 'b', outcome }],
        ]));
    } finally {
        analytics.dispose();
    }
});

describe('app-server audience', () => {
    it('passes Direct only when explicitly supplied by the app server', async () => {
        const requests: unknown[] = [];
        const server = Analytics.createServerDeploymentVersions({
            endpoint: 'https://home.example.test/answer', authorization: 'Bearer app-server',
            fetch: async (_, options) => {
                requests.push(JSON.parse(String(options?.body)));
                return Response.json({ versions: [] });
            },
        });
        const visit = { path: '/', consent: 'allowed' } as const;
        await server.load(visit, {});
        await server.load({ ...visit, facts: { source: ANALYTICS_DIRECT_SOURCE_KEY } }, {});
        expect(requests).toEqual([
            { ...visit, pins: [], audience: {} },
            { ...visit, pins: [], audience: {}, facts: { source: ANALYTICS_DIRECT_SOURCE_KEY } },
        ]);
    });

    it('sends one trusted page request and reuses a refused-consent answer through hydration', async () => {
        const { createDeploymentVersions, createServerDeploymentVersions } = Analytics;
        const personalized = { versions: [{ key: 'headline', revision: 1, versionId: 'b',
            value: { kind: 'text', text: 'Private choice' } }] } as const;
        const endpoint = 'https://home.example.test/versions/answer';
        const transport = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
            const authorization = new Headers(request?.headers).get('authorization');
            const body = JSON.parse(String(request?.body));
            const trusted = authorization === 'Bearer app-server' && body.audience?.personId === 'app-1';
            return Response.json(trusted ? personalized : { versions: [] });
        });
        const server = createServerDeploymentVersions({ endpoint, fetch: transport, authorization: 'Bearer app-server' });
        const visit = { path: '/checkout', consent: 'refused' } as const;
        const answer = await server.load(visit, { personId: 'app-1', groups: [{ id: 'paid', name: 'Paid plan' }] });
        const browser = createDeploymentVersions({ endpoint, fetch: transport, initialAnswer: answer });
        await browser.load(visit);
        expect(browser.variant('headline', 'Original')).toBe('Private choice');
        expect(transport).toHaveBeenCalledTimes(1);

        browser.clearVisitor();
        expect(browser.variant('headline', 'Original')).toBe('Original');
        await browser.load(visit);
        expect(browser.variant('headline', 'Original')).toBe('Original');
        expect(transport).toHaveBeenCalledTimes(2);
    });
});

it('uses the pinned version offline up to its deadline and replaces the stored pin on the next round', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key),
        setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        const endpoint = 'https://home.example.test/answer';
        const first = { testId: 'trial', visitorId: 'first-test-visitor', versionId: 'b', allocationRevision: 2, untilMs: 30, round: 1 };
        const second = { ...first, allocationRevision: 4, round: 2, versionId: 'c', untilMs: 60 };
        const answer = (assignment: typeof first) => ({ visitorId: 'visitor', versions: [{ key: 'trial',
            revision: assignment.allocationRevision, value: { kind: 'text' as const, text: assignment.versionId },
            versionId: assignment.versionId, assignment }] });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(answer(second)));
        const visit = { path: '/', consent: 'allowed' as const };
        vi.setSystemTime(20);
        const server = Analytics.createServerDeploymentVersions({
            endpoint, authorization: 'Bearer test', fetch: async () => Response.json(answer(first)),
        });
        const initialAnswer = await server.load(visit, {});
        expect(initialAnswer).toEqual(answer(first));
        const offline = Analytics.createDeploymentVersions({ endpoint, initialAnswer });
        const stalePage = Analytics.createDeploymentVersions({ endpoint, initialAnswer });
        await offline.load(visit);
        expect(offline.variant('trial', 'original')).toBe('b');
        expect(offline.readVersionContext()).toEqual([{
            kind: 'test', testId: 'trial', visitorId: first.visitorId, version: 'b', round: 1, allocationRevision: 2,
        }]);
        expect(JSON.parse(values.get(`happier-versions:${endpoint}`)!).pins).toEqual([first]);
        vi.setSystemTime(30);
        expect.soft(offline.readVersionContext()).toEqual([]);
        expect.soft(JSON.parse(values.get(`happier-versions:${endpoint}`)!)).toEqual({ visitorId: 'visitor', pins: [] });
        expect.soft(offline.variant('trial', 'original')).toBe('original');
        const reopened = Analytics.createDeploymentVersions({ endpoint, fetch });
        await reopened.load(visit);
        expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).pins).toEqual([]);
        expect(reopened.variant('trial', 'original')).toBe('c');
        expect(stalePage.variant('trial', 'original')).toBe('original');
        expect(JSON.parse(values.get(`happier-versions:${endpoint}`)!).pins).toEqual([second]);
    } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});
