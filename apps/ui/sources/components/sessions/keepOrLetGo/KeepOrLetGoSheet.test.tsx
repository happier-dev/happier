import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, createSessionFixture, renderScreen } from '@/dev/testkit';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { loadLocalSettings } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import { KeepOrLetGoSheet } from './KeepOrLetGoSheet';

const router = vi.hoisted(() => ({ mock: null as null | ReturnType<typeof import('@/dev/testkit/mocks/router').createExpoRouterMock> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    router.mock = createExpoRouterMock();
    return router.mock.module;
});

// Virtualization needs native layout; the testkit list renders every row through the real
// renderItem, memoised by extraData like the real list.
vi.mock('@shopify/flash-list', async () => {
    const { createCapturingFlashListMock } = await import('@/dev/testkit/mocks/flashList');
    return createCapturingFlashListMock({ memoizeItems: true }).module;
});

// Secure credential storage is a platform boundary; the pin owner and its scope resolution run for real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/auth/storage/tokenStorage')>();
    return {
        ...actual,
        TokenStorage: {
            ...actual.TokenStorage,
            getCredentialsForServerUrl: async () => ({ token: 'token-a', secret: 'secret-a' }),
        },
    };
});

const DAY_MS = 86_400_000;
const NOW = Date.now();
const RULE = { retentionDays: 60, noticeDays: 7, floorAt: NOW - DAY_MS };

type Request = Readonly<{ method: string; url: string }>;

function sessionIds(count: number): string[] {
    return Array.from({ length: count }, (_, index) => `leaving-${String(index).padStart(2, '0')}`);
}

function seedSessions(ids: readonly string[], metadataFor: (id: string) => Record<string, unknown> = () => ({})) {
    const activity = NOW - (RULE.retentionDays - 3) * DAY_MS;
    storage.getState().applySessions(ids.map((id) => createSessionFixture({
        id,
        updatedAt: activity,
        activeAt: activity,
        metadata: {
            ...createSessionFixture().metadata!,
            summary: { text: `What ${id} last said`, updatedAt: activity },
            ...metadataFor(id),
        } as ReturnType<typeof createSessionFixture>['metadata'],
    })));
    return {
        rule: RULE,
        count: ids.length,
        newestLeavesAt: activity + RULE.retentionDays * DAY_MS,
        sessions: ids.map((id) => ({ id, updatedAt: activity, activeAt: activity })),
        nextCursor: null,
    };
}

const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
});

/** The sheet opens on the list; the card walk is one tab away. */
async function showCards(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await act(async () => {
        screen.pressByTestId('keep-stack-view:stack');
    });
    await flush();
}

describe('KeepOrLetGoSheet', () => {
    let requests: Request[];
    let leavingPayload: unknown;
    let plansEnabled: boolean;
    let pinResponse: () => Response;

    beforeEach(() => {
        resetLeavingSessionsResourceForTests();
        resetServerFeaturesClientForTests();
        upsertAndActivateServer({ serverUrl: 'http://keep.example.test' });
        storage.getState().applyLocalSettings({ leavingFootDismissals: {} });
        storage.getState().clearSessionOrganizationForServer(getActiveServerSnapshot().serverId);
        requests = [];
        plansEnabled = false;
        pinResponse = () => new Response(JSON.stringify({ pin: { sessionId: 'x', sortKey: null, pinnedAt: 1 } }), { status: 200 });
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/health')) return new Response('{}', { status: 200 });
            const method = String(init?.method ?? 'GET').toUpperCase();
            requests.push({ method, url });
            if (url.includes('/v1/features')) {
                return new Response(JSON.stringify(createRootLayoutFeaturesResponse({
                    features: { plans: { enabled: plansEnabled } },
                })), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            if (url.includes('/v2/sessions/leaving')) return new Response(JSON.stringify(leavingPayload), { status: 200 });
            if (url.includes('/v2/session-organization/pins/')) return pinResponse();
            return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
        });
    });

    afterEach(() => {
        resetRuntimeFetch();
        resetLeavingSessionsResourceForTests();
    });

    const navigations = () => {
        const spies = router.mock!.spies;
        return [...spies.push.mock.calls, ...spies.navigate.mock.calls].map((call) => JSON.stringify(call[0]));
    };

    const leavingReads = () => requests.filter((request) => request.url.includes('/v2/sessions/leaving')).length;
    const serverWrites = () => requests.filter((request) => request.method !== 'GET' && request.method !== 'HEAD');

    it('walks a developer preview batch from its own cards, reading and writing nothing on the server', async () => {
        const onClose = vi.fn();
        const preview = {
            retentionDays: 60,
            sessions: [
                { id: 'preview-a', title: 'Fix the relay reconnect', subtitle: 'studio-mac · Last active Sep 2', leavesAt: NOW + 3 * DAY_MS },
                { id: 'preview-b', title: 'Draft the 0.2 release notes', subtitle: null, leavesAt: NOW + 5 * DAY_MS },
            ],
        };
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={onClose} preview={preview} />);
        await flush();
        await showCards(screen);

        expect(screen.getTextContent()).toContain('Fix the relay reconnect');
        await act(async () => {
            screen.pressByTestId('keep-stack-keep');
        });
        await flush();
        await act(async () => {
            screen.pressByTestId('keep-stack-let-go');
        });
        await flush();
        expect(screen.findAll((node) => node.props.testID === 'keep-or-let-go-all-set').length).toBeGreaterThan(0);
        expect(requests.filter((request) => !request.url.includes('/v1/features'))).toEqual([]);
        expect(storage.getState().localSettings.leavingFootDismissals).toEqual({});
    });

    it('opens 40 leaving sessions with one list read and builds only the top two previews', async () => {
        const ids = sessionIds(40);
        leavingPayload = seedSessions(ids);
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();
        await showCards(screen);

        expect(leavingReads()).toBe(1);
        expect(screen.getTextContent()).toContain('Moving off Happier Cloud');
        const previews = new Set(screen.findAll((node) => (
            typeof node.props.testID === 'string' && node.props.testID.startsWith('keep-or-let-go-preview-')
        )).map((node) => node.props.testID));
        expect([...previews].sort()).toEqual([`keep-or-let-go-preview-${ids[0]}`, `keep-or-let-go-preview-${ids[1]}`]);
        const cards = new Set(screen.findAll((node) => (
            typeof node.props.testID === 'string' && node.props.testID.startsWith('keep-stack-card-')
        )).map((node) => node.props.testID));
        expect(cards.size).toBe(3);
    });

    it('lets go with no server write, keeps with one pin, and sums up without a machine claim', async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids);
        const onClose = vi.fn();
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={onClose} />);
        await flush();
        await showCards(screen);
        // The decision sits on the card it decides.
        const front = screen.findByTestId(`keep-stack-card-${ids[0]}`)!;
        expect(front.findAll((node) => node.props.testID === 'keep-stack-keep').length).toBeGreaterThan(0);
        expect(front.findAll((node) => node.props.testID === 'keep-stack-let-go').length).toBeGreaterThan(0);

        await act(async () => {
            screen.pressByTestId('keep-stack-let-go');
        });
        await flush();
        expect(serverWrites()).toEqual([]);
        expect(storage.getState().sessions[ids[0]!]).toBeDefined();

        await act(async () => {
            screen.pressByTestId('keep-stack-keep');
        });
        await flush();
        expect(serverWrites().map((request) => request.method)).toEqual(['PUT']);
        expect(serverWrites()[0]!.url).toContain(`/pins/${ids[1]}`);

        const summary = screen.getTextContent();
        expect(summary).toContain('All set.');
        expect(summary).toContain('1 kept in Cloud');
        expect(summary).toContain('1 local only');
        expect(summary).not.toContain('Direct');
        expect(summary).not.toMatch(/machine/i);

        await act(async () => {
            screen.pressByTestId('keep-or-let-go-done-primary');
        });
        expect(loadLocalSettings().leavingFootDismissals[getActiveServerSnapshot().serverId]?.leavingThrough)
            .toBe((leavingPayload as { newestLeavesAt: number }).newestLeavesAt);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(serverWrites()).toHaveLength(1);
    });

    it('returns the card with the limit when the pin is refused, offering Plus only where plans show', async () => {
        const ids = sessionIds(3);
        leavingPayload = seedSessions(ids);
        pinResponse = () => new Response(JSON.stringify({ error: 'session-pin-limit-exceeded', limit: 50 }), { status: 409 });

        for (const plans of [false, true]) {
            plansEnabled = plans;
            resetServerFeaturesClientForTests();
            resetLeavingSessionsResourceForTests();
            const screen = await renderScreen(<KeepOrLetGoSheet onClose={vi.fn()} />);
            await flush();
            await showCards(screen);
            await act(async () => {
                screen.pressByTestId('keep-stack-keep');
            });
            await flush();

            expect(screen.findByTestId(`keep-stack-card-${ids[0]}`)).not.toBeNull();
            expect(screen.findByTestId('keep-stack-refusal')).not.toBeNull();
            expect(screen.getTextContent()).toContain('50');
            expect(screen.findByTestId('keep-stack-refusal-action') !== null).toBe(plans);
            expect(storage.getState().sessionOrganizationPinsBySessionKey[
                `${getActiveServerSnapshot().serverId}:${ids[0]}`
            ]).toBeUndefined();
            await screen.unmount();
        }
    });

    it('names an inactive leaving session the list holds only as a row, without fetching it', async () => {
        const ids = sessionIds(1);
        leavingPayload = seedSessions(ids);
        // An inactive session from the list page: the store keeps its row projection, not the full session.
        const full = storage.getState().sessions[ids[0]!]!;
        storage.getState().mergeSessionListRenderables([buildSessionListRenderableFromSession(full)]);
        storage.setState((state) => {
            const sessions = { ...state.sessions };
            delete sessions[ids[0]!];
            return { sessions };
        });

        const screen = await renderScreen(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        expect(screen.getTextContent()).toContain(`What ${ids[0]} last said`);
        expect(screen.getTextContent()).not.toMatch(/\bunknown\b/i);
    });
    it("says where each leaving session's own copy stays, by whether its agent keeps one on the machine", async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids, (id) => (id === ids[0]
            ? { flavor: 'claude', claudeSessionId: 'claude-session-1', host: 'studio-mac' }
            : { flavor: 'gemini', host: 'studio-mac' }));
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        const row = (id: string) => screen.findByTestId(`keep-stack-row-${id}`)!.findAll((node) => typeof node.type === 'string')
            .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string')).join(' ');
        expect(row(ids[0]!)).toContain('stays on studio-mac');
        expect(row(ids[1]!)).toContain('no local copy');
        expect(screen.getTextContent()).not.toContain('Direct');
    });

    it('opens a leaving session from its card so it can be checked before deciding', async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids);
        const onClose = vi.fn();
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={onClose} />);
        await flush();
        const before = navigations().length;

        await act(async () => {
            screen.pressByTestId(`keep-stack-open-${ids[0]}`);
        });
        await flush();

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(navigations().slice(before).some((href) => href.includes(ids[0]!))).toBe(true);
        expect(serverWrites()).toEqual([]);
    });

    it('lists every leaving session at once, keeps any row with one pin, and lets the rest go on finish', async () => {
        const ids = sessionIds(4);
        leavingPayload = seedSessions(ids);
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        // The list is the first view: every leaving session at once.
        for (const id of ids) expect(screen.findByTestId(`keep-stack-row-${id}`)).not.toBeNull();

        await act(async () => {
            screen.pressByTestId(`keep-stack-row-keep-${ids[2]}`);
        });
        await flush();
        expect(serverWrites().map((request) => request.url)).toEqual([expect.stringContaining(`/pins/${ids[2]}`)]);

        await act(async () => {
            screen.pressByTestId('keep-stack-finish');
        });
        await flush();
        const summary = screen.getTextContent();
        expect(summary).toContain('1 kept in Cloud');
        expect(summary).toMatch(/\b3 local only/);
        expect(serverWrites()).toHaveLength(1);
    });

    it('explains the Open action in a preview instead of leaving for a session that does not exist', async () => {
        const onClose = vi.fn();
        const preview = {
            retentionDays: 60,
            sessions: [{ id: 'preview-a', title: 'Fix the relay reconnect', subtitle: null, leavesAt: NOW + 3 * DAY_MS }],
        };
        const screen = await renderScreen(<KeepOrLetGoSheet onClose={onClose} preview={preview} />);
        await flush();
        const before = navigations().length;

        expect(screen.findByTestId('keep-stack-open-note-preview-a')).toBeNull();
        await act(async () => {
            screen.pressByTestId('keep-stack-open-preview-a');
        });
        await flush();

        expect(screen.findByTestId('keep-stack-open-note-preview-a')).not.toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        expect(navigations().length).toBe(before);
    });
});
