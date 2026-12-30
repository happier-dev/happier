import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';

import { createMachineFixture, createPlainAccountEncryptionCurrentnessFixture, createPlainSessionByIdResponseFixture, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import * as serverRuntime from '@/sync/domains/server/serverRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { SESSION_LEAVING_PAGE_LIMIT } from '@/sync/api/session/apiSessionLeaving';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { useLeavingFootDismissal } from '@/sync/domains/session/retention/leavingFootDismissal';
import { storage } from '@/sync/domains/state/storage';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { ModalProvider } from '@/modal/ModalProvider';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';

import { KeepOrLetGoSheet } from './KeepOrLetGoSheet';
import { LeavingFoot } from './LeavingFoot';
import { LeavingSessionsProvider } from './leavingSessionsView';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);

// The native recycler is the physical layout boundary; the list view's rows render through the real
// renderItem, memoized by extraData like the real list.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

const DAY_MS = 86_400_000;
let homeNumber = 0;
const NOW = Date.now();
const RULE = { retentionDays: 60, noticeDays: 7, floorAt: NOW - DAY_MS };

type Request = Readonly<{ method: string; url: string }>;

function sessionIds(count: number): string[] {
    return Array.from({ length: count }, (_, index) => `leaving-${String(index).padStart(2, '0')}`);
}

/** What the Home holds, whatever this device has loaded of it. */
const seeded = new Map<string, ReturnType<typeof createSessionFixture>>();

function seedSessions(ids: readonly string[], metadataFor: (id: string) => Record<string, unknown> = () => ({})) {
    const activity = NOW - (RULE.retentionDays - 3) * DAY_MS;
    const sessions = ids.map((id) => createSessionFixture({
        id,
        serverId: getActiveServerSnapshot().serverId,
        updatedAt: activity,
        activeAt: activity,
        metadata: {
            ...createSessionFixture().metadata!,
            summary: { text: `Title of ${id}`, updatedAt: activity },
            ...metadataFor(id),
        } as ReturnType<typeof createSessionFixture>['metadata'],
    }));
    for (const session of sessions) seeded.set(session.id, session);
    storage.getState().applySessions(sessions);
    return {
        rule: RULE,
        count: ids.length,
        newestLeavesAt: activity + RULE.retentionDays * DAY_MS,
        sessions: ids.map((id) => ({ id, leavesAt: activity + RULE.retentionDays * DAY_MS })),
        nextCursor: null,
    };
}

const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
});

/** The walk's question, as the modal frame last drew it. */
let sheetTitle: React.ReactNode = null;

/** The sheet sits in the modal's chrome and under the app's auth provider, as every modal does; Open reads it to navigate. */
function renderSheet(element: React.ReactElement<React.ComponentProps<typeof KeepOrLetGoSheet>>) {
    return renderScreen(<ModalChromeHost onChrome={(chrome) => { sheetTitle = chrome?.kind === 'card' ? chrome.title : null; }}>
        {(setChrome) => React.cloneElement(element, { setChrome })}
    </ModalChromeHost>, {
        wrapper: ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
}

/** The sheet opens on the deck; the list of every leaving session is one tab away. */
async function showList(screen: Awaited<ReturnType<typeof renderSheet>>) {
    await act(async () => {
        screen.pressByTestId('keep-stack-view:list');
    });
    await flush();
}

describe('KeepOrLetGoSheet', () => {
    let requests: Request[];
    let leavingPayload: unknown;
    let leavingContinuation: (() => Response) | undefined;
    let plansEnabled: boolean;
    let keepResponse: (id: string) => Response;
    let planUsage: number;
    let transcriptReads: string[];
    let planOffers: unknown;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let restoreActionLoader: (() => void) | undefined;

    beforeEach(async () => {
        resetLeavingSessionsResourceForTests();
        resetServerFeaturesClientForTests();
        requests = [];
        leavingContinuation = undefined;
        plansEnabled = false;
        planUsage = 3;
        transcriptReads = [];
        seeded.clear();
        planOffers = undefined;
        keepResponse = (sessionId) => Response.json({ pin: { sessionId, sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false } });
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: `https://keep-${++homeNumber}.example.test`, accountId: 'account-a',
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const url = String(input);
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (path === '/v1/account/plan') {
                    requests.push({ method: String(init?.method ?? 'GET').toUpperCase(), url });
                    return Response.json({
                        plan: null,
                        limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 50, artifactStorageBytes: null },
                        usage: { pinnedSessions: planUsage, artifactStorageBytes: null },
                        supporter: { active: false, since: null, number: null, recurringSince: null },
                        supporterRing: false,
                        ...(planOffers ? { offers: planOffers } : {}),
                    });
                }
                const keep = /^\/v2\/sessions\/([^/]+)\/retention\/keep$/.exec(path);
                if (keep?.[1]) {
                    requests.push({ method: String(init?.method ?? 'GET').toUpperCase(), url });
                    return keepResponse(decodeURIComponent(keep[1]));
                }
                const transcript = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(path)?.[1];
                if (transcript) {
                    transcriptReads.push(transcript);
                    const row = (seq: number, role: 'user' | 'assistant', block: Record<string, string>) => ({
                        id: `${transcript}-${seq}`, seq, localId: null, createdAt: seq, updatedAt: seq, content: { t: 'plain', v: role === 'user'
                            ? { role: 'user', content: { type: 'text', text: block.text } }
                            : { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: `${transcript}-${seq}`,
                                parentUuid: null, isSidechain: false, message: { role: 'assistant', content: [block] } } } } },
                    });
                    return Response.json({ hasMore: false, nextBeforeSeq: null, nextAfterSeq: null, messages: [
                        row(1, 'assistant', { type: 'text', text: 'An earlier reply' }),
                        row(2, 'assistant', { type: 'text', text: `What ${transcript} last said` }),
                        row(3, 'user', { type: 'text', text: 'Thanks, that is all' }),
                    ] });
                }
                const held = seeded.get(/^\/v2\/sessions\/([^/]+)$/.exec(path)?.[1] ?? '');
                if (held) return Response.json(createPlainSessionByIdResponseFixture(held));
                if (!['/v1/features', '/v2/sessions/leaving'].includes(path)) return null;
                const method = String(init?.method ?? 'GET').toUpperCase();
                requests.push({ method, url });
                if (url.includes('/v1/features')) {
                    // A Home lists leaving Sessions only under a deletion policy it also publishes here.
                    return Response.json(retentionFeatures(RULE.floorAt, RULE.retentionDays, false, plansEnabled));
                }
                if (path === '/v2/sessions/leaving') {
                    if (new URL(url).searchParams.get('cursor') === 'next-leaving-page' && leavingContinuation) {
                        return leavingContinuation();
                    }
                    return Response.json(leavingPayload);
                }
                return null;
            }),
        });
        requests.length = 0;
        storage.getState().clearSessionOrganizationForServer(getActiveServerSnapshot().serverId);
    });

    afterEach(async () => {
        await standardCleanup();
        await connection?.dispose();
        restoreActionLoader?.();
        resetLeavingSessionsResourceForTests();
    });

    const planReads = () => requests.filter((request) => request.url.includes('/v1/account/plan')).length;
    const leavingReads = () => requests.filter((request) => request.url.includes('/v2/sessions/leaving')).length;
    const serverWrites = () => requests.filter((request) => request.method !== 'GET' && request.method !== 'HEAD' && !request.url.includes('/v1/account/plan'));

    it('walks a developer preview batch from its own cards, reading and writing nothing on the server', async () => {
        const onClose = vi.fn();
        const preview = {
            retentionDays: 60,
            sessions: [
                { id: 'preview-a', title: 'Fix the relay reconnect', subtitle: 'studio-mac · Last active Sep 2', leavesAt: NOW + 3 * DAY_MS },
                { id: 'preview-b', title: 'Draft the 0.2 release notes', subtitle: null, leavesAt: NOW + 5 * DAY_MS },
            ],
        };
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={onClose} preview={preview} />);
        await flush();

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
        const dismissal = await renderHook(() => useLeavingFootDismissal(getActiveServerSnapshot().serverId));
        expect(dismissal.getCurrent()).toBeUndefined();
        await dismissal.unmount();
    });

    it('opens 40 leaving sessions with one list read and builds only the top two previews', async () => {
        const ids = sessionIds(40);
        leavingPayload = seedSessions(ids);
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        expect(leavingReads()).toBe(1);
        expect(sheetTitle).toContain('40 sessions leave Happier Cloud');
        expect(screen.getTextContent()).not.toContain('Your local copies stay');
        const previews = new Set(screen.findAll((node) => (
            typeof node.props.testID === 'string' && node.props.testID.startsWith('keep-or-let-go-preview-')
        )).map((node) => node.props.testID));
        expect([...previews].sort()).toEqual([`keep-or-let-go-preview-${ids[0]}`, `keep-or-let-go-preview-${ids[1]}`]);
        const cards = new Set(screen.findAll((node) => (
            typeof node.props.testID === 'string' && node.props.testID.startsWith('keep-stack-card-')
        )).map((node) => node.props.testID));
        expect(cards.size).toBe(3);
    });

    it('quotes the last thing the Agent said on the card, not the Session title again', async () => {
        const ids = sessionIds(3);
        leavingPayload = seedSessions(ids);
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);

        await vi.waitFor(() => expect(screen.findByTestId(`keep-or-let-go-preview-${ids[0]}`)?.props.children).toBe(`What ${ids[0]} last said`), { timeout: 5_000 });
        // One transcript page for each of the two cards that can be seen, however long the batch is.
        await vi.waitFor(() => expect([...transcriptReads].sort()).toEqual([ids[0], ids[1]]), { timeout: 5_000 });
    });

    it('sends one atomic Keep from an archived due card and settles the deck', async () => {
        const ids = sessionIds(1);
        const id = ids[0]!;
        const payload = seedSessions(ids);
        const archivedAt = V2SessionRecordSchema.shape.archivedAt.parse(NOW - DAY_MS);
        leavingPayload = { ...payload, sessions: [{ ...payload.sessions[0], archivedAt }] };
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);

        await vi.waitFor(() => expect(screen.findByTestId(`keep-stack-card-${id}`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Keep moves it back to your list.');
        await screen.pressByTestIdAsync('keep-stack-keep');
        await vi.waitFor(() => expect(screen.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
        expect(serverWrites().map(({ method, url }) => ({ method, path: new URL(url).pathname }))).toEqual([
            { method: 'POST', path: `/v2/sessions/${id}/retention/keep` },
        ]);
    });

    it('retries a failed continuation before reviewing every row on the same leaving date', async () => {
        const ids = sessionIds(SESSION_LEAVING_PAGE_LIMIT + 1);
        const lastId = ids.at(-1)!;
        const payload = seedSessions(ids);
        leavingPayload = { ...payload, sessions: payload.sessions.slice(0, -1), nextCursor: 'next-leaving-page' };
        leavingContinuation = () => Response.json({ error: 'unavailable' }, { status: 503 });
        const screen = await renderScreen(
            <ModalProvider><LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider></ModalProvider>,
            { wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider> },
        );
        const continuationReads = () => requests.filter(({ url }) => new URL(url).searchParams.get('cursor') === 'next-leaving-page').length;
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).not.toBeNull());
        expect(leavingReads()).toBe(1);

        await screen.pressByTestIdAsync('leaving-foot-review');
        await vi.waitFor(() => expect(screen.findByTestId('keep-or-let-go-retry') ?? screen.findByTestId('keep-stack-view:list')).not.toBeNull());
        expect(continuationReads()).toBe(1);
        expect(screen.findByTestId('keep-or-let-go-retry')).not.toBeNull();
        expect(screen.findByTestId('keep-or-let-go-all-set')).toBeNull();
        const dismissal = await renderHook(() => useLeavingFootDismissal(getActiveServerSnapshot().serverId));
        expect(dismissal.getCurrent()).toBeUndefined();
        await dismissal.unmount();
        expect(serverWrites()).toEqual([]);

        leavingContinuation = () => Response.json({ ...payload, sessions: payload.sessions.slice(-1) });
        await screen.pressByTestIdAsync('keep-or-let-go-retry');
        await vi.waitFor(() => expect(screen.findByTestId('keep-stack-view:list')).not.toBeNull());
        await showList(screen);
        expect(screen.findByTestId(`keep-stack-row-${lastId}`)).not.toBeNull();
        expect(continuationReads()).toBe(2);
    });

    it('lets go with no server write, keeps with one pin, and sums up without a machine claim', async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids);
        const onClose = vi.fn();
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={onClose} />);
        await flush();
        // The decision stands below the deck, one pair for whichever card is on top.
        const front = screen.findByTestId(`keep-stack-card-${ids[0]}`)!;
        expect(front.findAll((node) => node.props.testID === 'keep-stack-keep')).toEqual([]);
        expect(screen.findAll((node) => node.props.testID === 'keep-stack-keep').length).toBeGreaterThan(0);
        expect(screen.findAll((node) => node.props.testID === 'keep-stack-let-go').length).toBeGreaterThan(0);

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
        expect(serverWrites().map((request) => request.method)).toEqual(['POST']);
        expect(new URL(serverWrites()[0]!.url).pathname).toBe(`/v2/sessions/${ids[1]}/retention/keep`);

        const summary = screen.getTextContent();
        expect(summary).toContain('All set.');
        expect(summary).toContain('1 kept in Cloud');
        expect(summary).toContain('1 stays in your list under External');
        expect(summary).not.toContain('Direct');
        expect(summary).not.toMatch(/machine/i);

        await act(async () => {
            screen.pressByTestId('keep-or-let-go-done-primary');
        });
        // The foot reads its dismissal through the same owner the sheet writes to.
        const serverId = getActiveServerSnapshot().serverId;
        const dismissal = await renderHook(() => useLeavingFootDismissal(serverId));
        await vi.waitFor(() => expect(dismissal.getCurrent()?.leavingThrough).toBe((leavingPayload as { newestLeavesAt: number }).newestLeavesAt));
        await dismissal.unmount();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(serverWrites()).toHaveLength(1);
    });

    it('shows why Keep could not restore a Session to an occupied sandbox', async () => {
        const [id] = sessionIds(1);
        leavingPayload = seedSessions([id!]);
        keepResponse = () => Response.json({ error: SESSION_MANAGED_TARGET_BUSY_CODE }, { status: 409 });

        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();
        await screen.pressByTestIdAsync('keep-stack-keep');
        await flush();

        expect(serverWrites().map(({ url }) => new URL(url).pathname)).toEqual([`/v2/sessions/${id}/retention/keep`]);
        expect(screen.findByTestId(`keep-stack-card-${id}`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('The shared sandbox already has a Session');
    });

    it('returns the card with the limit when the pin is refused, offering Plus only where plans show', async () => {
        const ids = sessionIds(3);
        leavingPayload = seedSessions(ids);
        keepResponse = () => Response.json({ error: 'session-pin-limit-exceeded', details: { limit: 37 } }, { status: 409 });

        for (const plans of [false, true]) {
            plansEnabled = plans;
            resetServerFeaturesClientForTests();
            resetLeavingSessionsResourceForTests();
            const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
            await flush();
                await act(async () => {
                screen.pressByTestId('keep-stack-keep');
            });
            await flush();

            expect(screen.findByTestId(`keep-stack-card-${ids[0]}`)).not.toBeNull();
            expect(screen.findByTestId('keep-stack-refusal')).not.toBeNull();
            expect(screen.getTextContent()).toContain('37');
            expect(screen.findByTestId('keep-stack-refusal-action') !== null).toBe(plans);
            expect(storage.getState().sessionOrganizationPinsBySessionKey[
                buildSessionOrganizationSessionKey(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId), ids[0]!)
            ]).toBeUndefined();
            await screen.unmount();
        }
    });

    it('names an inactive leaving session the list holds only as a row, then reads its last words', async () => {
        const ids = sessionIds(1);
        leavingPayload = seedSessions(ids);
        // An inactive session from the list page: the store keeps its row projection, not the full session.
        const full = storage.getState().sessions[ids[0]!]!;
        storage.getState().mergeSessionListRowsForServerScope(getActiveServerSnapshot().serverId, [buildSessionListRenderableFromSession(full)]);
        storage.setState((state) => {
            const sessions = { ...state.sessions };
            delete sessions[ids[0]!];
            return { sessions };
        });

        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        expect(screen.getTextContent()).toContain(`Title of ${ids[0]}`);
        expect(screen.getTextContent()).not.toMatch(/\bunknown\b/i);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`What ${ids[0]} last said`), { timeout: 5_000 });
    });

    it("says where each leaving session's own copy stays, by whether its agent keeps one on the machine", async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids, (id) => (id === ids[0]
            ? { flavor: 'claude', claudeSessionId: 'claude-session-1', host: 'studio-mac', machineId: 'machine-studio' }
            : { flavor: 'gemini', host: 'studio-mac', machineId: 'machine-studio' }));
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        await showList(screen);
        const row = (id: string) => screen.findByTestId(`keep-stack-row-${id}`)!.findAll((node) => typeof node.type === 'string')
            .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string')).join(' ');
        expect(row(ids[0]!)).toContain('If the Agent log is still on studio-mac');
        expect(row(ids[1]!)).toContain('no local copy');
        expect(screen.getTextContent()).not.toContain('Direct');
    });

    it('says where the own copy stays for a session read from the Home', async () => {
        const ids = sessionIds(1);
        leavingPayload = seedSessions(ids, () => ({
            flavor: 'claude', claudeSessionId: 'native-leaving-id', host: 'studio-mac', machineId: 'machine-studio',
        }));
        // An old leaving session is in neither the store nor the list: the card reads it from the Home.
        storage.setState({ sessions: {} });
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Title of ${ids[0]}`));
        expect(screen.getTextContent()).toContain('If the Agent log is still on studio-mac');
        expect(screen.getTextContent()).not.toContain('no local copy');
    });

    it.each(['session', 'list row'] as const)('offers to keep the cloud copy for a %s when the Home withdraws its source Machine', async (view) => {
        const ids = sessionIds(1);
        const machine = createMachineFixture({
            id: 'leaving-source-machine', active: false, updatedAt: NOW, activeAt: NOW - DAY_MS,
        });
        leavingPayload = seedSessions(ids, () => ({
            flavor: 'claude', claudeSessionId: 'native-leaving-id', host: 'studio-mac', machineId: machine.id,
        }));
        const scope = { sourceServerId: getActiveServerSnapshot().serverId, sourceAccountId: 'account-a' };
        if (view === 'list row') {
            // The Home's answer has not arrived, so only the compact row is known.
            seeded.delete(ids[0]!);
            const full = storage.getState().sessions[ids[0]!]!;
            storage.getState().mergeSessionListRowsForServerScope(scope.sourceServerId, [buildSessionListRenderableFromSession(full)]);
            storage.setState((state) => {
                const sessions = { ...state.sessions };
                delete sessions[ids[0]!];
                return { sessions };
            });
        }
        storage.getState().applyMachines([machine], false, scope);
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        expect(screen.getTextContent().includes('If the Agent log is still on')).toBe(view === 'session');
        expect(screen.getTextContent()).not.toContain('no local copy');
        const readsBeforeRevocation = requests.length;

        await act(async () => {
            storage.getState().applyMachines([{
                ...machine, seq: machine.seq + 1, updatedAt: NOW + 1, revokedAt: NOW + 1,
            }], false, scope);
        });

        expect(screen.getTextContent()).toContain('no local copy: pin to keep');
        expect(screen.getTextContent()).not.toContain('If the Agent log is still on');
        expect(requests).toHaveLength(readsBeforeRevocation);
        expect(serverWrites()).toEqual([]);
    });

    it('opens a leaving session from its row and closes the sheet without writing anything', async () => {
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids);
        const onClose = vi.fn();
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={onClose} />);
        await flush();

        await act(async () => {
            screen.pressByTestId(`keep-stack-open-${ids[0]}`);
        });
        await flush();

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(serverWrites()).toEqual([]);
    });

    it('lists every leaving session at once, keeps any row with one pin, and lets the rest go on finish', async () => {
        const ids = sessionIds(4);
        leavingPayload = seedSessions(ids);
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        await showList(screen);
        // The list view shows every leaving session at once.
        for (const id of ids) expect(screen.findByTestId(`keep-stack-row-${id}`)).not.toBeNull();

        await act(async () => {
            screen.pressByTestId(`keep-stack-row-keep-${ids[2]}`);
        });
        await flush();
        expect(serverWrites().map(({ url }) => new URL(url).pathname)).toEqual([`/v2/sessions/${ids[2]}/retention/keep`]);

        await act(async () => {
            screen.pressByTestId('keep-stack-finish');
        });
        await flush();
        const summary = screen.getTextContent();
        expect(summary).toContain('1 kept in Cloud');
        expect(summary).toContain('3 stay in your list under External');
        expect(serverWrites()).toHaveLength(1);
    });

    it('draws no Open in a preview, whose sessions do not exist', async () => {
        const preview = {
            retentionDays: 60,
            sessions: [{ id: 'preview-a', title: 'Fix the relay reconnect', subtitle: null, leavesAt: NOW + 3 * DAY_MS }],
        };
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} preview={preview} />);
        await flush();

        expect(screen.getTextContent()).toContain('Fix the relay reconnect');
        expect(screen.findByTestId('keep-stack-open-preview-a')).toBeNull();
    });

    it('counts the batch in its head and moves the progress dashes with each decision', async () => {
        const preview = {
            retentionDays: 60,
            sessions: [
                { id: 'preview-a', title: 'Fix the relay reconnect', subtitle: null, leavesAt: NOW + 3 * DAY_MS },
                { id: 'preview-b', title: 'Draft the release notes', subtitle: null, leavesAt: NOW + 3 * DAY_MS },
            ],
        };
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} preview={preview} />);
        await flush();

        expect(sheetTitle).toContain('2 sessions leave Happier Cloud');
        const progress = () => screen.findByTestId('wizard-step-dots')!.props.accessibilityLabel as string;
        expect(progress()).toBe('Step 1 of 2');
        await act(async () => {
            screen.pressByTestId('keep-stack-keep');
        });
        await flush();
        expect(progress()).toBe('Step 2 of 2');
    });

    it('adds one plan subscriber to the footer and shares its HTTP read', async () => {
        leavingPayload = seedSessions(sessionIds(2));
        const subscriptions = vi.spyOn(serverRuntime, 'subscribeActiveServer');
        try {
            const withoutPlans = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
            await vi.waitFor(() => expect(withoutPlans.findByTestId('keep-or-let-go-export')).not.toBeNull());
            expect(planReads()).toBe(0);
            const baseline = subscriptions.mock.calls.length;
            await withoutPlans.unmount();

            subscriptions.mockClear();
            plansEnabled = true;
            resetServerFeaturesClientForTests();
            resetLeavingSessionsResourceForTests();
            const withPlans = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
            await vi.waitFor(() => expect(withPlans.getTextContent()).toContain('3 of 50 pins used'));
            expect(planReads()).toBe(1);
            // One plan reader follows which Home is active, whether its plan was withdrawn, and the plan itself.
            expect(subscriptions.mock.calls.length - baseline).toBe(3);
            await withPlans.unmount();
        } finally {
            subscriptions.mockRestore();
        }
    });

    it('shows the pins used under the walk and re-reads them after a Keep', async () => {
        plansEnabled = true;
        resetServerFeaturesClientForTests();
        const ids = sessionIds(2);
        leavingPayload = seedSessions(ids);
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();
        await flush();
        await flush();

        expect(screen.getTextContent()).toContain('3 of 50 pins used');
        const readsBefore = planReads();
        planUsage = 4;
        await act(async () => {
            screen.pressByTestId('keep-stack-keep');
        });
        await flush();
        await flush();
        expect(planReads()).toBeGreaterThan(readsBefore);
        expect(screen.getTextContent()).toContain('4 of 50 pins used');
    });

    it('offers the whole leaving batch as an export, and says which plan keeps these sessions longer', async () => {
        plansEnabled = true;
        resetServerFeaturesClientForTests();
        const plan = (id: string, name: string, sessionRetentionDays: number | null) => ({
            id, name, prices: [],
            limits: { sessionRetentionDays, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 50, artifactStorageBytes: null },
        });
        planOffers = { baseLimits: null, graceDays: 0, teams: null, supporter: null, portalUrl: null,
            plans: [plan('lite', 'Lite', 60), plan('plus', 'Plus', 365), plan('max', 'Max', null)] };
        leavingPayload = seedSessions(sessionIds(3));
        const screen = await renderScreen(
            <ModalProvider><LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider></ModalProvider>,
            { wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider> },
        );
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).not.toBeNull());
        await screen.pressByTestIdAsync('leaving-foot-review');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Plus keeps them for 1 year'));
        expect(screen.getTextContent()).toContain('3 of 50 pins used');
        expect(screen.getTextContent()).toContain('Export these 3');

        await screen.pressByTestIdAsync('keep-or-let-go-export');
        await vi.waitFor(() => expect(screen.findByTestId('export-sheet-choose')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Export 3 sessions');
        // The walk waits underneath; nothing was decided by opening the export.
        expect(screen.findByTestId('keep-stack-keep')).not.toBeNull();
        expect(serverWrites()).toEqual([]);
    });

    it('exports from a Home without plans, with no pins or plan line', async () => {
        leavingPayload = seedSessions(sessionIds(2));
        const screen = await renderSheet(<KeepOrLetGoSheet onClose={vi.fn()} />);
        await flush();

        expect(screen.getTextContent()).toContain('Export these 2');
        expect(screen.findByTestId('keep-or-let-go-pins')).toBeNull();
        expect(screen.findByTestId('keep-or-let-go-longer-history')).toBeNull();
    });
});
