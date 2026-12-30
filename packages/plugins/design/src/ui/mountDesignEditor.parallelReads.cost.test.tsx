// @vitest-environment jsdom
// @vitest-environment-options {"resources":"usable"}
import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignEditor } from './mountDesignEditor.js';
import type { PublicReviewDiscussionHistoryPage } from './editor/designLinkReviewHistory.js';

const emptyDiscussions = { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
const revision = { headerVersion: 1, bodyVersion: 3 };
const digest = 'c'.repeat(64);
const cloudDestination = {
    endpoint: 'https://cloud.example.test',
    serverIdentityId: 'srv_4luMRDbZRe1sLam081BDhxUa5LuzbXf3',
    accountId: 'cloud-account',
};

type PendingAction = Readonly<{
    key: string;
    signal: AbortSignal;
    release: () => void;
}>;

function createConcurrencyTracker() {
    let inFlight = 0;
    let maxInFlight = 0;
    let totalCalls = 0;
    const pending: PendingAction[] = [];

    function enqueue<T>(key: string, signal: AbortSignal, produce: () => T): Promise<T> {
        totalCalls += 1;
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        return new Promise<T>((resolve, reject) => {
            let settled = false;
            pending.push({
                key,
                signal,
                release: () => {
                    if (settled) return;
                    settled = true;
                    inFlight -= 1;
                    try {
                        resolve(produce());
                    } catch (error) {
                        reject(error);
                    }
                },
            });
        });
    }

    return {
        enqueue,
        pending,
        get maxInFlight() {
            return maxInFlight;
        },
        get totalCalls() {
            return totalCalls;
        },
        get inFlight() {
            return inFlight;
        },
        resetWindow() {
            inFlight = 0;
            maxInFlight = 0;
            totalCalls = 0;
        },
    };
}

async function flushMicrotasks(turns = 12) {
    for (let index = 0; index < turns; index += 1) {
        await Promise.resolve();
    }
}

async function drainQueuesInReverse(...queues: PendingAction[][]) {
    await act(async () => {
        await flushMicrotasks();
        while (queues.some(queue => queue.length > 0)) {
            for (const queue of queues) {
                const batch = queue.splice(0);
                for (const item of batch.reverse()) {
                    item.release();
                }
                if (batch.length > 0) await flushMicrotasks();
            }
        }
    });
}

function makePublicShare(artifactId: string, shareId: string) {
    return {
        id: shareId,
        subject: { kind: 'artifact' as const, id: artifactId },
        expiresAt: null,
        maxUses: null,
        useCount: 1,
        commentMode: 'open' as const,
        isConsentRequired: false,
        networkOff: false,
        createdAt: 1,
        updatedAt: 1,
        keyDerivation: 'fragment_v1' as const,
    };
}

function makeGuestComment(id: string, name: string, text: string) {
    return {
        id,
        createdAt: 1,
        hidden: false,
        author: 'guest' as const,
        content: {
            v: 1,
            parts: [{ t: 'text' as const, text }],
            publicReview: { name },
        },
    };
}

function makeDiscussionReadPage(discussionId: string, text: string) {
    return {
        v: 1,
        serverId: 'home',
        discussionId,
        messageSeq: 1,
        hasMoreOlder: false,
        incomplete: false,
        messages: [
            {
                id: `${discussionId}-m1`,
                discussionId,
                seq: 1,
                localId: null,
                authorAccountId: null,
                accountActor: null,
                mentionedAccountIds: [],
                createdAt: 1_700_000_000_000,
                messageRef: {
                    kind: 'discussion',
                    discussion: { serverId: 'home', discussionId },
                    messageId: `${discussionId}-m1`,
                },
                producerV1: { v: 1, kind: 'public_share_guest', shareId: `old-${discussionId}` },
                content: {
                    v: 1,
                    parts: [{ t: 'text', text }],
                    publicReview: { name: 'Samira' },
                },
            },
        ],
    };
}

function createMountedHost() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const lifetime = new AbortController();
    let detach: (() => void) | undefined;
    onTestFinished(async () => {
        await act(async () => detach?.());
        lifetime.abort();
        host.remove();
        vi.unstubAllGlobals();
    });
    return {
        host,
        lifetime,
        setDetach(fn: () => void) {
            detach = fn;
        },
        async unmountNow() {
            const fn = detach;
            detach = undefined;
            await act(async () => fn?.());
        },
    };
}

async function openTab(host: HTMLElement, label: string) {
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find(button => button.textContent?.includes(label));
    expect(tab, `tab:${label}`).toBeDefined();
    await act(async () => {
        tab!.click();
        await flushMicrotasks();
    });
}

async function clickButton(host: HTMLElement, label: string) {
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')]
        .find(item => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
    expect(button, `button:${label}`).toBeDefined();
    await act(async () => {
        button!.click();
        await flushMicrotasks();
    });
}

describe('mountDesignEditor parallel reads & deterministic ordering contracts', () => {
    it('overlaps publication list and nested share comment reads with deterministic DOM & watch order', async () => {
        const env = createMountedHost();
        const work = createPricingWork();
        const listTracker = createConcurrencyTracker();
        const commentsTracker = createConcurrencyTracker();
        const watchedDiscussionIds: string[] = [];

        const sharesByArtifact: Record<string, readonly string[]> = {
            'preview-1': ['share-1a', 'share-1b'],
            'preview-2': ['share-2a', 'share-2b'],
            'cloud-preview-1': ['cloud-share-1', 'cloud-share-2'],
        };
        const labelByShare: Record<string, Readonly<{ discussionId: string; text: string }>> = {
            'share-1a': { discussionId: 'disc-1a', text: 'ORDER-1-HOME-1A' },
            'share-1b': { discussionId: 'disc-1b', text: 'ORDER-2-HOME-1B' },
            'share-2a': { discussionId: 'disc-2a', text: 'ORDER-3-HOME-2A' },
            'share-2b': { discussionId: 'disc-2b', text: 'ORDER-4-HOME-2B' },
            'cloud-share-1': { discussionId: 'disc-cloud-1', text: 'ORDER-5-CLOUD-1' },
            'cloud-share-2': { discussionId: 'disc-cloud-2', text: 'ORDER-6-CLOUD-2' },
        };

        let previewListCalls = 0;
        const executeAction = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) {
                previewListCalls += 1;
                return {
                    previews: [
                        { artifactId: 'preview-1', frozenAt: 3 },
                        { artifactId: 'preview-2', frozenAt: 2 },
                    ],
                    cloudPreviews: [
                        { artifactId: 'cloud-preview-1', cloudDestination },
                    ],
                };
            }
            if (id === 'artifact.public_link.list') {
                const { artifactId } = value as { artifactId: string };
                return listTracker.enqueue(artifactId, options.signal, () => ({
                    publicShares: (sharesByArtifact[artifactId] ?? []).map(shareId => makePublicShare(artifactId, shareId)),
                }));
            }
            if (id === 'artifact.public_link.comments.list') {
                const { shareId } = value as { artifactId: string; shareId: string };
                const entry = labelByShare[shareId]!;
                return commentsTracker.enqueue(shareId, options.signal, () => ({
                    discussionId: entry.discussionId,
                    nextBeforeSeq: null,
                    comments: [makeGuestComment(`comment-${shareId}`, `Guest ${shareId}`, entry.text)],
                }));
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            env.setDetach(mountDesignEditor({
                element: env.host,
                executeAction,
                signal: env.lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
                onStatus() {},
                watchDiscussion: async (discussionId) => {
                    watchedDiscussionIds.push(discussionId);
                    return { dispose() {} };
                },
            }));
        });

        await openTab(env.host, 'Comments');
        await drainQueuesInReverse(listTracker.pending, commentsTracker.pending);

        // Concurrent overlap across all 3 publications and all 6 nested shares (no serial waterfall).
        expect(listTracker.maxInFlight).toBe(3);
        expect(commentsTracker.maxInFlight).toBe(6);

        // Exact matched call counts (zero duplicates).
        expect(previewListCalls).toBe(1);
        expect(listTracker.totalCalls).toBe(3);
        expect(commentsTracker.totalCalls).toBe(6);

        // Deterministic publication -> share DOM order despite reverse resolution.
        const renderedOrder = [...env.host.querySelectorAll<HTMLButtonElement>('.dce-cms [role="listitem"]')]
            .map(row => row.textContent?.match(/ORDER-\d+-[A-Z0-9-]+/)?.[0]);
        expect(renderedOrder).toEqual([
            'ORDER-1-HOME-1A',
            'ORDER-2-HOME-1B',
            'ORDER-3-HOME-2A',
            'ORDER-4-HOME-2B',
            'ORDER-5-CLOUD-1',
            'ORDER-6-CLOUD-2',
        ]);

        // Only Home discussions are watched, in exact deterministic publication -> share order.
        expect(watchedDiscussionIds).toEqual(['disc-1a', 'disc-1b', 'disc-2a', 'disc-2b']);
    });

    it('preserves first Cloud failure determinism under out-of-order rejection and cancels in-flight link reads on unmount', async () => {
        // Part A: Two Cloud publications fail while Home succeeds; the 2nd Cloud rejects before the 1st.
        const partialEnv = createMountedHost();
        const work = createPricingWork();
        const listTracker = createConcurrencyTracker();
        const commentsTracker = createConcurrencyTracker();
        const cloudErrorFirst = new PluginError({ code: 'action_account_scope_changed', message: 'First Cloud failure' });
        const cloudErrorSecond = new PluginError({ code: 'network_error', message: 'Second Cloud failure' });
        const presentedNotice = 'Sign in to the first linked Cloud Account.';
        const presentFailure = vi.fn(async (cause: unknown) =>
            cause === cloudErrorFirst ? presentedNotice : 'Wrong Cloud error selected');
        const notices: string[] = [];

        const partialExecute = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) {
                return {
                    previews: [{ artifactId: 'home-preview', frozenAt: 3 }],
                    cloudPreviews: [
                        { artifactId: 'cloud-first', cloudDestination },
                        { artifactId: 'cloud-second', cloudDestination },
                    ],
                };
            }
            if (id === 'artifact.public_link.list') {
                const { artifactId } = value as { artifactId: string };
                return listTracker.enqueue(artifactId, options.signal, () => {
                    if (artifactId === 'cloud-first') throw cloudErrorFirst;
                    if (artifactId === 'cloud-second') throw cloudErrorSecond;
                    return { publicShares: [makePublicShare(artifactId, 'home-share')] };
                });
            }
            if (id === 'artifact.public_link.comments.list') {
                const { shareId } = value as { shareId: string };
                return commentsTracker.enqueue(shareId, options.signal, () => ({
                    discussionId: 'home-disc',
                    nextBeforeSeq: null,
                    comments: [makeGuestComment('c-home', 'Home Guest', 'Home comment survives Cloud failure.')],
                }));
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            partialEnv.setDetach(mountDesignEditor({
                element: partialEnv.host,
                executeAction: partialExecute,
                signal: partialEnv.lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
                onStatus: message => notices.push(message),
                presentFailure,
            }));
        });

        await openTab(partialEnv.host, 'Comments');
        // Reverse drain rejects cloud-second BEFORE cloud-first, then resolves home-preview.
        await drainQueuesInReverse(listTracker.pending, commentsTracker.pending);

        expect(partialEnv.host.querySelector('.dce-cms')?.textContent).toContain('Home comment survives Cloud failure.');
        expect(listTracker.totalCalls).toBe(3);
        expect(commentsTracker.totalCalls).toBe(1);
        expect(presentFailure).toHaveBeenCalledTimes(1);
        expect(presentFailure).toHaveBeenCalledWith(cloudErrorFirst, expect.any(AbortSignal));
        expect(notices).toEqual([presentedNotice]);

        // Part B: Unmounting while publication reads are in-flight aborts every captured signal and drops late replies.
        const unmountEnv = createMountedHost();
        const unmountListTracker = createConcurrencyTracker();
        let lateCommentCalls = 0;
        const unmountNotices: string[] = [];
        const unmountWatches: string[] = [];

        const unmountExecute = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) {
                return {
                    previews: [
                        { artifactId: 'preview-a', frozenAt: 2 },
                        { artifactId: 'preview-b', frozenAt: 1 },
                    ],
                };
            }
            if (id === 'artifact.public_link.list') {
                const { artifactId } = value as { artifactId: string };
                return unmountListTracker.enqueue(artifactId, options.signal, () => ({
                    publicShares: [makePublicShare(artifactId, `share-${artifactId}`)],
                }));
            }
            if (id === 'artifact.public_link.comments.list') {
                lateCommentCalls += 1;
                return { discussionId: 'late-disc', nextBeforeSeq: null, comments: [] };
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            unmountEnv.setDetach(mountDesignEditor({
                element: unmountEnv.host,
                executeAction: unmountExecute,
                signal: unmountEnv.lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
                onStatus: message => unmountNotices.push(message),
                watchDiscussion: async (discussionId) => {
                    unmountWatches.push(discussionId);
                    return { dispose() {} };
                },
            }));
        });

        await openTab(unmountEnv.host, 'Comments');
        expect(unmountListTracker.pending.length).toBeGreaterThanOrEqual(1);
        const capturedSignals = unmountListTracker.pending.map(item => item.signal);
        expect(capturedSignals.every(signal => signal.aborted === false)).toBe(true);

        await unmountEnv.unmountNow();
        expect(capturedSignals.every(signal => signal.aborted === true)).toBe(true);

        // Late resolution after unmount must not issue follow-up comment reads, watches, or notices.
        await drainQueuesInReverse(unmountListTracker.pending);
        expect(lateCommentCalls).toBe(0);
        expect(unmountWatches).toEqual([]);
        expect(unmountNotices).toEqual([]);
    });

    it('overlaps previous link review history reads across preview artifacts on initial load and pagination with unmount cancellation', async () => {
        const env = createMountedHost();
        const work = createPricingWork();
        const historyTracker = createConcurrencyTracker();
        const historyQueries: Readonly<{ artifactId: string; after?: string }>[] = [];

        const fetchPublicReviewDiscussions = vi.fn(
            (
                query: Readonly<{ artifactId: string; after?: string; limit?: number }>,
                options: { signal: AbortSignal },
            ): Promise<PublicReviewDiscussionHistoryPage> => {
                historyQueries.push({ artifactId: query.artifactId, after: query.after });
                return historyTracker.enqueue(`${query.artifactId}:${query.after ?? 'init'}`, options.signal, () => {
                    if (!query.after) {
                        if (query.artifactId === 'preview-1') return { discussions: [{ id: 'hist-1-p1' }], next: 'cur-1' };
                        if (query.artifactId === 'preview-2') return { discussions: [{ id: 'hist-2-p1' }], next: null };
                        if (query.artifactId === 'preview-3') return { discussions: [{ id: 'hist-3-p1' }], next: 'cur-3' };
                    }
                    if (query.artifactId === 'preview-1' && query.after === 'cur-1') {
                        return { discussions: [{ id: 'hist-1-p2' }], next: null };
                    }
                    if (query.artifactId === 'preview-3' && query.after === 'cur-3') {
                        return { discussions: [{ id: 'hist-3-p2' }], next: null };
                    }
                    throw new Error(`Unexpected history query: ${JSON.stringify(query)}`);
                });
            },
        );

        const discussionText: Record<string, string> = {
            'hist-1-p1': 'HIST-1-P1',
            'hist-2-p1': 'HIST-2-P1',
            'hist-3-p1': 'HIST-3-P1',
            'hist-1-p2': 'HIST-1-P2',
            'hist-3-p2': 'HIST-3-P2',
        };
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) {
                return {
                    previews: [
                        { artifactId: 'preview-1', frozenAt: 3 },
                        { artifactId: 'preview-2', frozenAt: 2 },
                        { artifactId: 'preview-3', frozenAt: 1 },
                    ],
                };
            }
            if (id === 'artifact.public_link.list') return { publicShares: [] };
            if (id === 'discussion.read') {
                const { discussionId } = value as { discussionId: string };
                return makeDiscussionReadPage(discussionId, discussionText[discussionId]!);
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            env.setDetach(mountDesignEditor({
                element: env.host,
                executeAction,
                fetchPublicReviewDiscussions,
                signal: env.lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
                onStatus() {},
            }));
        });

        await openTab(env.host, 'Comments');
        await drainQueuesInReverse(historyTracker.pending);

        // Initial load overlaps all 3 preview artifacts concurrently with deterministic order.
        expect(historyTracker.maxInFlight).toBe(3);
        expect(historyTracker.totalCalls).toBe(3);
        const readRenderedHistory = () => [...env.host.querySelectorAll<HTMLButtonElement>('.dce-prev-links [data-previous-link-thread]')]
            .map(button => button.textContent?.match(/HIST-\d+-P\d+/)?.[0]);
        expect(readRenderedHistory()).toEqual(['HIST-1-P1', 'HIST-2-P1', 'HIST-3-P1']);

        // Append page overlaps only the 2 artifacts that still have cursors (preview-2 had next: null).
        historyTracker.resetWindow();
        historyQueries.length = 0;
        await clickButton(env.host, 'Load older link reviews');
        await drainQueuesInReverse(historyTracker.pending);

        expect(historyTracker.maxInFlight).toBe(2);
        expect(historyTracker.totalCalls).toBe(2);
        expect(historyQueries).toEqual([
            { artifactId: 'preview-1', after: 'cur-1' },
            { artifactId: 'preview-3', after: 'cur-3' },
        ]);
        expect(readRenderedHistory()).toEqual(['HIST-1-P1', 'HIST-2-P1', 'HIST-3-P1', 'HIST-1-P2', 'HIST-3-P2']);
        const loadMoreAfter = [...env.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.includes('Load older link reviews'));
        expect(loadMoreAfter).toBeUndefined();

        // Unmount cancellation while previous-link history fetches are in-flight.
        const cancelEnv = createMountedHost();
        const cancelHistoryTracker = createConcurrencyTracker();
        let lateDiscussionReads = 0;
        const cancelFetchHistory = vi.fn(
            (query: Readonly<{ artifactId: string }>, options: { signal: AbortSignal }): Promise<PublicReviewDiscussionHistoryPage> =>
                cancelHistoryTracker.enqueue(query.artifactId, options.signal, () => {
                    options.signal.throwIfAborted();
                    return { discussions: [{ id: `late-${query.artifactId}` }], next: null };
                }),
        );
        const cancelExecute = vi.fn(async (id: string) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) {
                return { previews: [{ artifactId: 'preview-x', frozenAt: 2 }, { artifactId: 'preview-y', frozenAt: 1 }] };
            }
            if (id === 'artifact.public_link.list') return { publicShares: [] };
            if (id === 'discussion.read') {
                lateDiscussionReads += 1;
                return makeDiscussionReadPage('late', 'should-not-run');
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            cancelEnv.setDetach(mountDesignEditor({
                element: cancelEnv.host,
                executeAction: cancelExecute,
                fetchPublicReviewDiscussions: cancelFetchHistory,
                signal: cancelEnv.lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
                onStatus() {},
            }));
        });

        await openTab(cancelEnv.host, 'Comments');
        expect(cancelHistoryTracker.pending.length).toBeGreaterThanOrEqual(1);
        const historySignals = cancelHistoryTracker.pending.map(item => item.signal);
        expect(historySignals.every(signal => signal.aborted === false)).toBe(true);

        await cancelEnv.unmountNow();
        expect(historySignals.every(signal => signal.aborted === true)).toBe(true);

        await drainQueuesInReverse(cancelHistoryTracker.pending);
        expect(lateDiscussionReads).toBe(0);
    });

    it('overlaps multi-slide Send to Social captures with deterministic slide order, error parity, and AbortSignal cancellation', async () => {
        const makeCarouselWork = () => {
            const work = createPricingWork();
            work.frames.welcome!.layerTree = importDesignHtml('<h1>Welcome slide</h1><p>Meet the team.</p>');
            work.frames.checkout!.layerTree = importDesignHtml('<h1>Checkout slide</h1><p>Pick a plan.</p>');
            return work;
        };

        // Part A: 3-slide carousel captures overlap concurrently and preserve exact Work slide order.
        const env = createMountedHost();
        const work = makeCarouselWork();
        const screenshotTracker = createConcurrencyTracker();
        const openSurface = vi.fn(async () => {});
        const executeAction = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<h1>Pricing</h1>' };
            if (id === DESIGN_ACTION_IDS.lint) return { issues: [], summary: { errors: 0, warnings: 0 } };
            if (id === DESIGN_ACTION_IDS.screenshot) {
                const { frameId } = value as { frameId: string };
                return screenshotTracker.enqueue(frameId, options.signal, () => ({
                    artifactRef: { serverId: 'home', artifactId: `png-${frameId}`, revision },
                    mime: 'image/png' as const,
                    digest,
                    byteSize: 64,
                }));
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            env.setDetach(mountDesignEditor({
                element: env.host,
                executeAction,
                signal: env.lifetime.signal,
                sessionId: 'session',
                serverId: 'home',
                chrome: 'studio',
                hostApi: {
                    openSurface,
                    openSideChat: async () => {},
                    publishCurrentUiContext() {},
                    watchCurrentUiAction: async () => ({ dispose() {} }),
                },
                socialDraft: { text: 'Pricing is live.' },
                onStatus() {},
                opened: { artifactId: 'work', revision, title: 'Pricing', work },
                canEdit: true,
            }));
        });

        await clickButton(env.host, 'Export / Code');
        await clickButton(env.host, 'Send to Social');
        for (const placement of ['welcome:desktop', 'checkout:mobile']) {
            const option = env.host.querySelector<HTMLInputElement>(`[data-export-placement="${placement}"]`);
            expect(option, placement).not.toBeNull();
            await act(async () => option!.click());
        }

        await clickButton(env.host, 'Open in Social Composer');
        await drainQueuesInReverse(screenshotTracker.pending);

        expect(screenshotTracker.maxInFlight).toBe(3);
        expect(screenshotTracker.totalCalls).toBe(3);
        expect(openSurface).toHaveBeenCalledTimes(1);
        const launch = openSurface.mock.calls[0]?.[1] as { compose: { media: { artifactId: string }[] } };
        expect(launch.compose.media.map(image => image.artifactId)).toEqual([
            'png-pricing-page',
            'png-checkout',
            'png-welcome',
        ]);

        // Part B: One slide capture failing prevents opening Social Composer and presents the typed refusal.
        const failEnv = createMountedHost();
        const failWork = makeCarouselWork();
        const failTracker = createConcurrencyTracker();
        const failOpenSurface = vi.fn(async () => {});
        const renderRefusal = new PluginError({ code: 'design_renderer_unavailable', message: 'Managed renderer offline.' });
        const presentFailure = vi.fn(async () => 'Connect a Machine with managed Chromium.');
        const failExecute = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<h1>Pricing</h1>' };
            if (id === DESIGN_ACTION_IDS.lint) return { issues: [], summary: { errors: 0, warnings: 0 } };
            if (id === DESIGN_ACTION_IDS.screenshot) {
                const { frameId } = value as { frameId: string };
                return failTracker.enqueue(frameId, options.signal, () => {
                    if (frameId === 'checkout') throw renderRefusal;
                    return {
                        artifactRef: { serverId: 'home', artifactId: `png-${frameId}`, revision },
                        mime: 'image/png' as const,
                        digest,
                        byteSize: 64,
                    };
                });
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            failEnv.setDetach(mountDesignEditor({
                element: failEnv.host,
                executeAction: failExecute,
                signal: failEnv.lifetime.signal,
                sessionId: 'session',
                serverId: 'home',
                chrome: 'studio',
                hostApi: {
                    openSurface: failOpenSurface,
                    openSideChat: async () => {},
                    publishCurrentUiContext() {},
                    watchCurrentUiAction: async () => ({ dispose() {} }),
                },
                onStatus() {},
                presentFailure,
                opened: { artifactId: 'work', revision, title: 'Pricing', work: failWork },
                canEdit: true,
            }));
        });

        await clickButton(failEnv.host, 'Export / Code');
        await clickButton(failEnv.host, 'Send to Social');
        for (const placement of ['welcome:desktop', 'checkout:mobile']) {
            const option = failEnv.host.querySelector<HTMLInputElement>(`[data-export-placement="${placement}"]`);
            expect(option, placement).not.toBeNull();
            await act(async () => option!.click());
        }
        await clickButton(failEnv.host, 'Open in Social Composer');
        await drainQueuesInReverse(failTracker.pending);

        expect(failOpenSurface).not.toHaveBeenCalled();
        expect(presentFailure).toHaveBeenCalledWith(renderRefusal, failEnv.lifetime.signal);
        expect(failEnv.host.querySelector('[role="alert"]')?.textContent).toContain('Connect a Machine with managed Chromium.');

        // Part C: Aborting the mount lifetime signal cancels in-flight captures and never opens Social Composer.
        const abortEnv = createMountedHost();
        const abortWork = makeCarouselWork();
        const abortTracker = createConcurrencyTracker();
        const abortOpenSurface = vi.fn(async () => {});
        const abortExecute = vi.fn(async (id: string, value: JsonValue, options: { signal: AbortSignal }) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<h1>Pricing</h1>' };
            if (id === DESIGN_ACTION_IDS.lint) return { issues: [], summary: { errors: 0, warnings: 0 } };
            if (id === DESIGN_ACTION_IDS.screenshot) {
                const { frameId } = value as { frameId: string };
                return abortTracker.enqueue(frameId, options.signal, () => ({
                    artifactRef: { serverId: 'home', artifactId: `png-${frameId}`, revision },
                    mime: 'image/png' as const,
                    digest,
                    byteSize: 64,
                }));
            }
            throw new Error(`Unexpected action: ${id}`);
        });

        await act(async () => {
            abortEnv.setDetach(mountDesignEditor({
                element: abortEnv.host,
                executeAction: abortExecute,
                signal: abortEnv.lifetime.signal,
                sessionId: 'session',
                serverId: 'home',
                chrome: 'studio',
                hostApi: {
                    openSurface: abortOpenSurface,
                    openSideChat: async () => {},
                    publishCurrentUiContext() {},
                    watchCurrentUiAction: async () => ({ dispose() {} }),
                },
                onStatus() {},
                opened: { artifactId: 'work', revision, title: 'Pricing', work: abortWork },
                canEdit: true,
            }));
        });

        await clickButton(abortEnv.host, 'Export / Code');
        await clickButton(abortEnv.host, 'Send to Social');
        for (const placement of ['welcome:desktop', 'checkout:mobile']) {
            const option = abortEnv.host.querySelector<HTMLInputElement>(`[data-export-placement="${placement}"]`);
            expect(option, placement).not.toBeNull();
            await act(async () => option!.click());
        }
        await clickButton(abortEnv.host, 'Open in Social Composer');
        expect(abortTracker.pending.length).toBeGreaterThanOrEqual(1);
        const captureSignals = abortTracker.pending.map(item => item.signal);
        expect(captureSignals.every(signal => signal.aborted === false)).toBe(true);

        abortEnv.lifetime.abort();
        expect(captureSignals.every(signal => signal.aborted === true)).toBe(true);

        await drainQueuesInReverse(abortTracker.pending);
        expect(abortOpenSurface).not.toHaveBeenCalled();
    });
});
