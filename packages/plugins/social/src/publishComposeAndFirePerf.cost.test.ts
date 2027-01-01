import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { getActionSpec } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from './actionIds.js';
import * as social from './manifest.js';
import { scheduledPosts } from './postRecords.js';

const project = { machineId: 'machine-1', directory: '/repo' } as const;
const scheduledCause = {
    kind: 'trigger',
    triggerKind: 'schedule',
    triggerId: 'schedule-trigger',
    triggerRevision: 0,
    occurredAt: 2000,
    occurrenceKey: 'A'.repeat(43),
    evidence: { scheduledFor: 2000 },
} as const;

const mastodonAlpha: QualifiedConnectedAccountRef = {
    service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'mastodon' },
    accountId: 'masto-alpha',
};
const xBeta: QualifiedConnectedAccountRef = {
    service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' },
    accountId: 'x-beta',
};
const blueskyGamma: QualifiedConnectedAccountRef = {
    service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'bluesky' },
    accountId: 'did:plc:gamma',
};
const mastodonDelta: QualifiedConnectedAccountRef = {
    service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'mastodon' },
    accountId: 'masto-delta',
};

const GRANTS: Record<string, string> = {
    'mastodon:masto-alpha': JSON.stringify({
        origin: 'https://alpha.masto.example',
        token: 'tok-alpha',
        scopes: [],
        identity: { id: 'masto-alpha', handle: 'alpha', displayName: 'Alpha', profileUrl: 'https://alpha.masto.example/@alpha' },
    }),
    'x:x-beta': JSON.stringify({
        token: 'tok-x',
        scopes: [],
        identity: { id: 'x-beta', handle: 'beta', displayName: 'Beta', profileUrl: 'https://x.com/beta' },
    }),
    'bluesky:did:plc:gamma': JSON.stringify({
        serviceUrl: 'https://bsky.social',
        session: { did: 'did:plc:gamma', handle: 'gamma.bsky.social', accessJwt: 'jwt-gamma', refreshJwt: 'ref-gamma' },
    }),
    'mastodon:masto-delta': JSON.stringify({
        origin: 'https://delta.masto.example',
        token: 'tok-delta',
        scopes: [],
        identity: { id: 'masto-delta', handle: 'delta', displayName: 'Delta', profileUrl: 'https://delta.masto.example/@delta' },
    }),
};

type NetworkKey = 'mastodon-alpha' | 'x-beta' | 'bluesky-gamma' | 'mastodon-delta';

function identifyNetwork(url: string): NetworkKey {
    if (url.startsWith('https://alpha.masto.example/')) return 'mastodon-alpha';
    if (url.startsWith('https://delta.masto.example/')) return 'mastodon-delta';
    if (url.startsWith('https://api.x.com/')) return 'x-beta';
    if (url.startsWith('https://bsky.social/')) return 'bluesky-gamma';
    throw new Error(`Unexpected social endpoint: ${url}`);
}

function defaultResponse(network: NetworkKey): { status: number; body: unknown } {
    switch (network) {
        case 'mastodon-alpha':
            return { status: 200, body: { id: 'masto-alpha-1', url: 'https://alpha.masto.example/@alpha/1' } };
        case 'mastodon-delta':
            return { status: 200, body: { id: 'masto-delta-1', url: 'https://delta.masto.example/@delta/1' } };
        case 'x-beta':
            return { status: 201, body: { data: { id: 'tweet-beta-1' } } };
        case 'bluesky-gamma':
            return { status: 200, body: { uri: 'at://did:plc:gamma/app.bsky.feed.post/1', cid: 'cid-gamma-1' } };
    }
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new Error('aborted'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason ?? new Error('aborted'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function holdUntilAborted(signal?: AbortSignal, onObservedAbort?: () => void): Promise<never> {
    return new Promise((_resolve, reject) => {
        const fail = () => {
            onObservedAbort?.();
            reject(signal?.reason ?? new Error('aborted'));
        };
        if (signal?.aborted) {
            fail();
            return;
        }
        signal?.addEventListener('abort', fail, { once: true });
    });
}

function createHarness(options: Readonly<{
    delaysMs?: Partial<Record<NetworkKey, number>>;
    failures?: Partial<Record<NetworkKey, { status: number; body: unknown }>>;
    holdHttpUntilAbort?: boolean;
}> = {}) {
    const { collection: rawStore } = createInMemoryAccountCollection({
        definition: scheduledPosts,
        pluginId: social.manifest.id,
    });

    let activeInFlight = 0;
    let peakInFlight = 0;
    let httpCalls = 0;
    let materializeCalls = 0;
    let storePutCalls = 0;
    let abortedObservers = 0;
    let postAbortHttpCalls = 0;
    let abortedAtMs: number | null = null;
    const completionOrder: NetworkKey[] = [];
    const idempotencyKeys = new Map<NetworkKey, string>();
    const automations = new Map<string, { automationId: string; revision: number; enabled: boolean; inputs: JsonValue }>();

    const collection = {
        ...rawStore,
        put: (...args: Parameters<typeof rawStore.put>) => {
            storePutCalls += 1;
            return rawStore.put(...args);
        },
        get: rawStore.get,
    };

    let actionHost: Awaited<ReturnType<typeof createPluginTestkit>>;
    const services = {
        storage: { account: { collection: () => collection } },
        actions: {
            execute: async (id: string | { pluginId: string; localId: string }, raw: unknown, options?: { signal?: AbortSignal }): Promise<unknown> => {
                if (typeof id !== 'string' && id.pluginId === SOCIAL_PLUGIN_ID && id.localId === SOCIAL_ACTIONS.scheduleOnComputer) {
                    return actionHost.invokeAction(id.localId, raw as JsonValue, invocationOptions({ signal: options?.signal }));
                }
                if (id === 'workflow.trigger.add') {
                    const parsed = getActionSpec(id).inputSchema.parse(raw);
                    const automationId = `automation-${automations.size + 1}`;
                    const inputs = ('inputs' in parsed ? parsed.inputs : null) as JsonValue;
                    const set = {
                        automationId,
                        revision: 1,
                        enabled: true,
                        inputs,
                        context: { inputs },
                        ...('project' in parsed ? { project: parsed.project } : {}),
                        triggers: [{ ...parsed.trigger, id: 'schedule-trigger', revision: 0, nextRunAt: 2000 }],
                    };
                    automations.set(automationId, set);
                    return { set };
                }
                throw new Error(`Unexpected action execute: ${id}`);
            },
        },
        connectedAccounts: {
            getBinding: async () => ({
                purpose: 'social',
                service: mastodonAlpha.service,
                account: mastodonAlpha,
                target: { kind: 'account', displayName: 'Alpha' },
            }),
            materialize: async (
                _purpose: string,
                _request: unknown,
                materializeOptions?: { expectedAccount?: QualifiedConnectedAccountRef; signal?: AbortSignal },
            ) => {
                materializeOptions?.signal?.throwIfAborted();
                materializeCalls += 1;
                const expected = materializeOptions?.expectedAccount;
                const grantKey = expected ? `${expected.service.localId}:${expected.accountId}` : 'mastodon:masto-alpha';
                const grant = GRANTS[grantKey];
                if (!grant) throw new Error(`Missing grant fixture for ${grantKey}`);
                return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: grant } };
            },
        },
        http: {
            request: async (req: HttpRequest, reqOptions?: { signal?: AbortSignal }): Promise<HttpResponse> => {
                if (abortedAtMs !== null) postAbortHttpCalls += 1;
                reqOptions?.signal?.throwIfAborted();
                const network = identifyNetwork(req.url);
                httpCalls += 1;
                const keyHeader = req.headers?.['idempotency-key'];
                if (typeof keyHeader === 'string') idempotencyKeys.set(network, keyHeader);

                activeInFlight += 1;
                if (activeInFlight > peakInFlight) peakInFlight = activeInFlight;
                try {
                    if (options.holdHttpUntilAbort) {
                        return await holdUntilAborted(reqOptions?.signal, () => { abortedObservers += 1; });
                    }
                    const delayMs = options.delaysMs?.[network] ?? 0;
                    if (delayMs > 0) await waitAbortable(delayMs, reqOptions?.signal);
                    completionOrder.push(network);
                    const reply = options.failures?.[network] ?? defaultResponse(network);
                    return {
                        status: reply.status,
                        finalUrl: req.url,
                        headers: {},
                        body: Buffer.from(JSON.stringify(reply.body)),
                    };
                } finally {
                    activeInFlight -= 1;
                }
            },
        },
    };

    function invocationOptions(opts: Readonly<{
        signal?: AbortSignal;
        automated?: boolean;
        automationId?: string;
        at?: number;
    }> = {}) {
        return {
            surface: 'plugin',
            agentCaller: true,
            chosenMachine: { machineId: project.machineId, installationId: 'installation' },
            requesterAccount: { accountId: 'owner' },
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(opts.automated ? {
                caller: {
                    kind: 'automationRun',
                    automationId: opts.automationId ?? 'automation-1',
                    runId: 'run-1',
                    cause: { ...scheduledCause, occurredAt: opts.at ?? 2000 },
                },
            } : {}),
        } as unknown as PluginInvocationContext;
    }

    async function openHost() {
        actionHost = await createPluginTestkit({
            manifest: social.manifest,
            module: social.plugin,
            services: services as unknown as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']>,
        });
        return actionHost;
    }

    return {
        rawStore,
        automations,
        openHost,
        invocationOptions,
        markAborted: () => { abortedAtMs = Date.now(); },
        resetCounts: () => {
            activeInFlight = 0;
            peakInFlight = 0;
            httpCalls = 0;
            materializeCalls = 0;
            storePutCalls = 0;
            abortedObservers = 0;
            postAbortHttpCalls = 0;
            abortedAtMs = null;
            completionOrder.length = 0;
            idempotencyKeys.clear();
        },
        get stats() {
            return {
                activeInFlight,
                peakInFlight,
                httpCalls,
                materializeCalls,
                storePutCalls,
                abortedObservers,
                postAbortHttpCalls,
                completionOrder: [...completionOrder],
                idempotencyKeys: new Map(idempotencyKeys),
            };
        },
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Social multi-target publishCompose & scheduled fire concurrency cost contracts', () => {
    it('publishCompose overlaps independent targets, preserves declaration order under reverse completion, keeps exact idempotency keys, and matches call counts', async () => {
        const harness = createHarness({
            delaysMs: {
                'mastodon-alpha': 45,
                'bluesky-gamma': 30,
                'mastodon-delta': 15,
            },
        });
        const host = await harness.openHost();
        try {
            const result = await host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Alpha release' }] },
                    { account: blueskyGamma, parts: [{ text: 'Gamma release' }] },
                    { account: mastodonDelta, parts: [{ text: 'Delta release' }] },
                ],
            }, harness.invocationOptions()) as { targets: Array<{ account: QualifiedConnectedAccountRef; outcome: Record<string, unknown> }> };

            expect(result.targets).toHaveLength(3);
            expect(result.targets[0]).toMatchObject({
                account: mastodonAlpha,
                outcome: { status: 'published', posts: [{ id: 'masto-alpha-1', url: 'https://alpha.masto.example/@alpha/1' }] },
            });
            expect(result.targets[1]).toMatchObject({
                account: blueskyGamma,
                outcome: {
                    status: 'published',
                    posts: [{ id: 'at://did:plc:gamma/app.bsky.feed.post/1', cid: 'cid-gamma-1', url: 'https://bsky.app/profile/did%3Aplc%3Agamma/post/1' }],
                },
            });
            expect(result.targets[2]).toMatchObject({
                account: mastodonDelta,
                outcome: { status: 'published', posts: [{ id: 'masto-delta-1', url: 'https://delta.masto.example/@delta/1' }] },
            });

            const { stats } = harness;
            expect(stats.httpCalls).toBe(3);
            expect(stats.materializeCalls).toBe(3);
            expect(stats.storePutCalls).toBe(3);
            expect(stats.activeInFlight).toBe(0);

            const alphaKey = stats.idempotencyKeys.get('mastodon-alpha');
            const deltaKey = stats.idempotencyKeys.get('mastodon-delta');
            expect(alphaKey).toMatch(/^.+:0:0$/u);
            expect(deltaKey).toMatch(/^.+:2:0$/u);
            expect(alphaKey!.slice(0, -4)).toBe(deltaKey!.slice(0, -4));

            // On RED (serial loop): peakInFlight === 1 and completionOrder is FIFO.
            // On GREEN (concurrent Promise.allSettled): peakInFlight === 3 and completionOrder is strictly reversed.
            expect(stats.peakInFlight).toBe(3);
            expect(stats.completionOrder).toEqual(['mastodon-delta', 'bluesky-gamma', 'mastodon-alpha']);
        } finally {
            await host.dispose();
        }
    });

    it('publishCompose isolates a failing network without dropping or reordering healthy networks', async () => {
        const harness = createHarness({
            delaysMs: {
                'mastodon-alpha': 45,
                'x-beta': 10,
                'bluesky-gamma': 25,
            },
            failures: {
                'x-beta': { status: 400, body: { title: 'Bad Request' } },
            },
        });
        const host = await harness.openHost();
        try {
            const result = await host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Alpha post' }] },
                    { account: xBeta, parts: [{ text: 'Beta rejected' }] },
                    { account: blueskyGamma, parts: [{ text: 'Gamma post' }] },
                ],
            }, harness.invocationOptions()) as { targets: Array<{ account: QualifiedConnectedAccountRef; outcome: Record<string, unknown> }> };

            expect(result.targets).toHaveLength(3);
            expect(result.targets[0]).toMatchObject({
                account: mastodonAlpha,
                outcome: { status: 'published', posts: [{ id: 'masto-alpha-1' }] },
            });
            expect(result.targets[1]).toMatchObject({
                account: xBeta,
                outcome: { status: 'failed', cause: { code: 'provider_rejected' } },
            });
            expect(result.targets[2]).toMatchObject({
                account: blueskyGamma,
                outcome: { status: 'published', posts: [{ id: 'at://did:plc:gamma/app.bsky.feed.post/1' }] },
            });

            const { stats } = harness;
            expect(stats.httpCalls).toBe(3);
            expect(stats.materializeCalls).toBe(3);
            expect(stats.storePutCalls).toBe(2);
            expect(stats.activeInFlight).toBe(0);
            expect(stats.peakInFlight).toBe(3);
            expect(stats.completionOrder).toEqual(['x-beta', 'bluesky-gamma', 'mastodon-alpha']);
        } finally {
            await host.dispose();
        }
    });

    it('publishCompose honors pre-flight and mid-flight AbortSignal cancellation with zero leaked work', async () => {
        const preHarness = createHarness();
        const preHost = await preHarness.openHost();
        try {
            const preAborted = new AbortController();
            preAborted.abort(new Error('already_cancelled'));
            await expect(preHost.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Alpha' }] },
                    { account: xBeta, parts: [{ text: 'Beta' }] },
                    { account: blueskyGamma, parts: [{ text: 'Gamma' }] },
                ],
            }, preHarness.invocationOptions({ signal: preAborted.signal }))).rejects.toThrow();

            expect(preHarness.stats.httpCalls).toBe(0);
            expect(preHarness.stats.materializeCalls).toBe(0);
            expect(preHarness.stats.storePutCalls).toBe(0);
        } finally {
            await preHost.dispose();
        }

        const midHarness = createHarness({ holdHttpUntilAbort: true });
        const midHost = await midHarness.openHost();
        try {
            const controller = new AbortController();
            const pending = midHost.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Alpha' }] },
                    { account: xBeta, parts: [{ text: 'Beta' }] },
                    { account: blueskyGamma, parts: [{ text: 'Gamma' }] },
                ],
            }, midHarness.invocationOptions({ signal: controller.signal }));

            await waitAbortable(15);
            midHarness.markAborted();
            controller.abort(new Error('mid_flight_cancelled'));

            await expect(pending).rejects.toThrow();
            const { stats } = midHarness;
            expect(stats.activeInFlight).toBe(0);
            expect(stats.postAbortHttpCalls).toBe(0);
            expect(stats.abortedObservers).toBe(stats.httpCalls);
            expect(stats.peakInFlight).toBe(3);
        } finally {
            await midHost.dispose();
        }
    });

    it('scheduled fire overlaps independent targets, preserves input order under reverse completion, isolates partial failure, and preserves per-post idempotency keys', async () => {
        const harness = createHarness({
            delaysMs: {
                'mastodon-alpha': 45,
                'x-beta': 10,
                'bluesky-gamma': 25,
            },
            failures: {
                'x-beta': { status: 400, body: { title: 'Bad Request' } },
            },
        });
        const host = await harness.openHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const scheduled = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                project,
                scheduledAt: 2000,
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Scheduled Alpha' }] },
                    { account: xBeta, parts: [{ text: 'Scheduled Beta' }] },
                    { account: blueskyGamma, parts: [{ text: 'Scheduled Gamma' }] },
                ],
            }, harness.invocationOptions({ at: 1000 })) as {
                targets: Array<{ account: QualifiedConnectedAccountRef; outcome: { status: string; scheduledPostId: string } }>;
            };
            const [automation] = [...harness.automations.values()];
            expect(automation).toBeDefined();

            harness.resetCounts();
            clock.mockReturnValue(2000);
            const fired = await host.invokeAction(
                SOCIAL_ACTIONS.scheduledPublish,
                automation!.inputs,
                harness.invocationOptions({ automated: true, automationId: automation!.automationId, at: 2000 }),
            ) as { targets: Array<{ account: QualifiedConnectedAccountRef; scheduledPostId: string; outcome: Record<string, unknown> }> };

            const expectedIds = scheduled.targets.map(entry => entry.outcome.scheduledPostId);
            expect(fired.targets).toHaveLength(3);
            expect(fired.targets[0]).toMatchObject({
                account: mastodonAlpha,
                scheduledPostId: expectedIds[0],
                outcome: { status: 'published', posts: [{ id: 'masto-alpha-1' }] },
            });
            expect(fired.targets[1]).toMatchObject({
                account: xBeta,
                scheduledPostId: expectedIds[1],
                outcome: { status: 'failed', cause: { code: 'provider_rejected' } },
            });
            expect(fired.targets[2]).toMatchObject({
                account: blueskyGamma,
                scheduledPostId: expectedIds[2],
                outcome: { status: 'published', posts: [{ id: 'at://did:plc:gamma/app.bsky.feed.post/1' }] },
            });

            const { stats } = harness;
            expect(stats.httpCalls).toBe(3);
            expect(stats.materializeCalls).toBe(3);
            expect(stats.activeInFlight).toBe(0);
            expect(stats.idempotencyKeys.get('mastodon-alpha')).toBe(`${expectedIds[0]}:0`);

            // On RED (serial loop): peakInFlight === 1 and completionOrder is FIFO.
            // On GREEN (concurrent Promise.allSettled): peakInFlight === 3 and completionOrder is ['x-beta', 'bluesky-gamma', 'mastodon-alpha'].
            expect(stats.peakInFlight).toBe(3);
            expect(stats.completionOrder).toEqual(['x-beta', 'bluesky-gamma', 'mastodon-alpha']);
        } finally {
            clock.mockRestore();
            await host.dispose();
        }
    });

    it('scheduled fire honors pre-flight and mid-flight AbortSignal cancellation cleanly', async () => {
        const harness = createHarness({ holdHttpUntilAbort: true });
        const host = await harness.openHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                project,
                scheduledAt: 2000,
                targets: [
                    { account: mastodonAlpha, parts: [{ text: 'Scheduled Alpha' }] },
                    { account: xBeta, parts: [{ text: 'Scheduled Beta' }] },
                    { account: blueskyGamma, parts: [{ text: 'Scheduled Gamma' }] },
                ],
            }, harness.invocationOptions({ at: 1000 }));
            const [automation] = [...harness.automations.values()];
            expect(automation).toBeDefined();

            harness.resetCounts();
            clock.mockReturnValue(2000);
            const preAborted = new AbortController();
            preAborted.abort(new Error('already_cancelled'));
            await expect(host.invokeAction(
                SOCIAL_ACTIONS.scheduledPublish,
                automation!.inputs,
                harness.invocationOptions({ automated: true, automationId: automation!.automationId, at: 2000, signal: preAborted.signal }),
            )).rejects.toThrow();
            expect(harness.stats.httpCalls).toBe(0);
            expect(harness.stats.materializeCalls).toBe(0);
            expect(harness.stats.storePutCalls).toBe(0);

            harness.resetCounts();
            const controller = new AbortController();
            const pending = host.invokeAction(
                SOCIAL_ACTIONS.scheduledPublish,
                automation!.inputs,
                harness.invocationOptions({ automated: true, automationId: automation!.automationId, at: 2000, signal: controller.signal }),
            );
            await waitAbortable(15);
            harness.markAborted();
            controller.abort(new Error('mid_flight_cancelled'));

            await expect(pending).rejects.toThrow();
            const { stats } = harness;
            expect(stats.activeInFlight).toBe(0);
            expect(stats.postAbortHttpCalls).toBe(0);
            expect(stats.abortedObservers).toBe(stats.httpCalls);
            expect(stats.peakInFlight).toBe(3);
        } finally {
            clock.mockRestore();
            await host.dispose();
        }
    });
});
