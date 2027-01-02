import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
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
