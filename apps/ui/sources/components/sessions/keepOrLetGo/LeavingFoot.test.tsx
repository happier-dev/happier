import * as React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { createRootLayoutFeaturesResponse, renderScreen } from '@/dev/testkit';
import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountActionAdmissionHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { alwaysOnAccountPlanFixture } from '@/dev/testkit/fixtures/alwaysOnAccountPlan';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import {
    getLeavingSessionsEntry,
    refreshLeavingSessions,
    resetLeavingSessionsResourceForTests,
    retireLeavingSessions,
} from '@/sync/domains/session/retention/leavingSessionsResource';
import { storage } from '@/sync/domains/state/storage';
import { getAppliedActiveServerSnapshot, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';

import { LeavingFoot } from './LeavingFoot';
import { LeavingSessionsProvider } from './leavingSessionsView';

const DAY_MS = 86_400_000;
let homeNumber = 0;
const NOW = Date.now();
const RULE = { retentionDays: 60, noticeDays: 7, floorAt: NOW - DAY_MS };

function leavingRow(id: string, daysUntilLeaving: number) {
    return { id, leavesAt: NOW + daysUntilLeaving * DAY_MS };
}

function leavingPage(rows: ReturnType<typeof leavingRow>[]) {
    const newest = Math.max(...rows.map((row) => row.leavesAt));
    return { rule: RULE, count: rows.length, newestLeavesAt: newest, sessions: rows, nextCursor: null };
}

const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
});

type Reads = { leaving: number; features: number; plan: number; other: number };

describe('LeavingFoot', () => {
    let reads: Reads;
    let leavingResponse: () => Response | Promise<Response>;
    let readBatch: ((sessionIds: string[]) => Response) | undefined;
    let featuresPayload: unknown;
    let planPeriod: number;
    let disposeAccount: (() => Promise<void>) | undefined;

    beforeEach(async () => {
        resetLeavingSessionsResourceForTests();
        resetServerFeaturesClientForTests();
        resetAccountPlanResourceForTests();
        reads = { leaving: 0, features: 0, plan: 0, other: 0 };
        planPeriod = 30;
        featuresPayload = retentionFeatures(NOW - DAY_MS, RULE.retentionDays);
        leavingResponse = () => new Response(JSON.stringify(leavingPage([leavingRow('s1', 3), leavingRow('s2', 5)])), { status: 200 });
        readBatch = undefined;
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.includes('/v2/sessions/leaving')) {
                reads.leaving += 1;
                return leavingResponse();
            }
            if (url.includes('/v1/features')) {
                reads.features += 1;
                return new Response(JSON.stringify(featuresPayload), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            if (url.endsWith('/health')) return new Response('{}', { status: 200 });
            const pathname = new URL(url).pathname;
            if (pathname === '/v2/sessions/read-batch' && readBatch) {
                const batch = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                return readBatch(batch.sessionIds);
            }
            if (pathname === '/v1/account/plan') {
                reads.plan += 1;
                const plan = alwaysOnAccountPlanFixture(planPeriod === 30 ? 'free' : 'proAtLimit');
                return Response.json({ ...plan, limits: { ...plan.limits, sessionRetentionDays: planPeriod } });
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            const admission = createPlainAccountActionAdmissionHttpResponse(pathname);
            if (admission) return admission;
            reads.other += 1;
            return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
        });
        await upsertAndActivateServer({ serverUrl: `http://leaving-${++homeNumber}.example.test` });
    });

    afterEach(async () => {
        await disposeAccount?.();
        disposeAccount = undefined;
        setPreferredLanguageFromSettings(null);
        resetRuntimeFetch();
        resetLeavingSessionsResourceForTests();
    });

    async function signInForDismissal() {
        const locks = installWebLockManagerMock();
        disposeAccount = async () => locks.restore();
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const accountId = 'leaving-foot-account';
        const stored = await TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, { serverId }, {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
        });
        expect(stored).not.toBeNull();
        const binding = await activateStorageAccountScope({ accountId, serverId });
        // The fixture applies a placeholder address; an Action reads the sign-in of the Home's own one.
        const applied = getAppliedActiveServerSnapshot();
        publishAppliedActiveServerSnapshot({ ...applied, serverUrl, generation: applied.generation + 1 });
        const previousSettingsScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: { accountId, serverId } });
        disposeAccount = async () => {
            binding.dispose();
            storage.setState({ settingsScope: previousSettingsScope });
            try {
                await stored?.rollback();
            } finally {
                locks.restore();
            }
        };
    }

    it('remembers the Direct copy dismissal for the current Account on a shared Home', async () => {
        const { serverId } = getActiveServerSnapshot();
        const accountA = { serverId, accountId: 'direct-copy-a' };
        const accountB = { serverId, accountId: 'direct-copy-b' };
        const binding = await activateStorageAccountScope(accountA);
        const previousRows = storage.getState().sessionListRowsByServerId;
        const showAccount = async (account: typeof accountA) => act(async () => {
            const row = createSessionListRenderableSessionFixture({
                id: account.accountId,
                currentStorageState: 'hosted',
                metadata: { path: '/project', externalSessionV1: {
                    v: 1, agentId: 'opencode', machineId: 'machine-1', remoteSessionId: account.accountId,
                    linkedAtMs: 1, source: { kind: 'opencodeServer', directory: '/project' },
                } },
            });
            storage.setState({
                profileScope: account,
                sessionListRowsByServerId: { ...previousRows, [serverId]: { [row.id]: row } },
            });
        });
        try {
            await showAccount(accountA);
            const screen = await renderScreen(<LeavingSessionsProvider enabled={false}><LeavingFoot /></LeavingSessionsProvider>);
            expect(screen.findByTestId('home-copies-foot')).not.toBeNull();
            await act(async () => screen.pressByTestId('home-copies-foot-dismiss'));
            expect(screen.findByTestId('home-copies-foot')).toBeNull();

            await showAccount(accountB);
            expect(screen.findByTestId('home-copies-foot')).not.toBeNull();

            await showAccount(accountA);
            expect(screen.findByTestId('home-copies-foot')).toBeNull();
            await screen.unmount();
        } finally {
            binding.dispose();
            storage.setState({ sessionListRowsByServerId: previousRows });
        }
    });

    it('ignores a retired settings dismissal and keeps an explicit dismissal until a newer batch', async () => {
        await signInForDismissal();
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();

        const home = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
        await act(async () => {
            storage.setState({ localSettings: localSettingsParse({
                leavingFootDismissals: { [home]: { leavingThrough: NOW + 100 * DAY_MS } },
            }) });
        });
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();

        await act(async () => {
            screen.pressByTestId('leaving-foot-dismiss');
        });
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).toBeNull());
        await screen.unmount();

        resetLeavingSessionsResourceForTests();
        const remounted = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(remounted.findByTestId('leaving-foot')).toBeNull();

        // A session that crossed into the window since: a newer batch asks again.
        leavingResponse = () => new Response(
            JSON.stringify(leavingPage([leavingRow('s1', 3), leavingRow('s2', 5), leavingRow('s3', 6)])),
            { status: 200 },
        );
        await act(async () => {
            await refreshLeavingSessions();
        });
        expect(remounted.findByTestId('leaving-foot')).not.toBeNull();
        expect(remounted.getTextContent()).toContain('3 sessions leaving');
    });

    it('shows a new signed cohort at the same deadline after dismissing the previous one', async () => {
        await signInForDismissal();
        const head = Array.from({ length: 200 }, (_, index) => leavingRow('head-' + index, 3));
        const latest = NOW + 5 * DAY_MS;
        let batchId = 'initial-cohort';
        readBatch = sessionIds => Response.json({
            results: sessionIds.map(id => ({ sessionId: id, detail: { status: 200, body: {
                session: createPlainSessionCurrentProjectionRecordFixture({ id }),
            } } })),
        });
        leavingResponse = () => Response.json({
            rule: RULE, count: 203, newestLeavesAt: latest, batchId, sessions: head, nextCursor: 'tail',
        });
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();
        await act(async () => screen.pressByTestId('leaving-foot-dismiss'));
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).toBeNull());
        await act(async () => { await refreshLeavingSessions(); });
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).toBeNull());

        batchId = 'replacement-cohort';
        await act(async () => { await refreshLeavingSessions(); });
        expect(screen.getTextContent()).toContain('203 sessions leaving');
        expect(reads.leaving).toBe(3);
    });

    it('uses the Leaving list Action result to dismiss exactly the reviewed batch', async () => {
        await signInForDismissal();
        const page = leavingPage([leavingRow('first-session', 3)]);
        let batchId = 'initial-cohort';
        readBatch = sessionIds => Response.json({
            results: sessionIds.map(id => ({ sessionId: id, detail: { status: 200, body: {
                session: createPlainSessionCurrentProjectionRecordFixture({ id }),
            } } })),
        });
        leavingResponse = () => Response.json({ ...page, batchId });
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();

        const execute = createFrontDoorActionExecute();
        const context = { surface: 'cli' as const, serverId: getActiveServerSnapshot().serverId };
        const listed = await execute('session.retention.leaving.list', {}, context);
        expect(listed).toMatchObject({
            ok: true,
            result: {
                count: 1,
                dismissal: { through: page.newestLeavesAt, batchId },
            },
        });
        if (!listed.ok) throw new Error('The Leaving list Action failed');
        const dismissal = readRecord(listed.result).dismissal;
        await act(async () => {
            await expect(execute(SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1, dismissal, context))
                .resolves.toMatchObject({ ok: true, result: { dismissed: true } });
        });
        await vi.waitFor(() => expect(screen.findByTestId('leaving-foot')).toBeNull());

        batchId = 'replacement-cohort';
        await act(async () => { await refreshLeavingSessions(); });
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();
    });

    it('keeps the Home total when the whole first page gets pinned', async () => {
        const head = Array.from({ length: 200 }, (_, index) => leavingRow(`head-${index}`, 3));
        const newestLeavesAt = NOW + 5 * DAY_MS;
        leavingResponse = () => Response.json({ rule: RULE, count: 201, newestLeavesAt, sessions: head, nextCursor: 'tail' });
        const serverId = getActiveServerSnapshot().serverId;
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.getTextContent()).toContain('201 sessions leaving');

        const previousPins = storage.getState().sessionOrganizationPinsBySessionKey;
        try {
            await act(async () => storage.setState({ sessionOrganizationPinsBySessionKey: {
                ...previousPins,
                ...Object.fromEntries(head.map(({ id }) => [buildSessionOrganizationServerKey(serverId, id), {
                    sessionId: id, listPinned: true, railPinned: false, sortKey: id, pinnedAt: NOW,
                }])),
            } }));
            expect(reads.leaving).toBe(1);
            expect(screen.getTextContent()).toContain('1 session leaving');
            expect(screen.findByTestId('leaving-foot-review')).not.toBeNull();
        } finally {
            await screen.unmount();
            storage.setState({ sessionOrganizationPinsBySessionKey: previousPins });
        }
    });

    it('retires leaving rows on logout even if an old response arrives after a new read', async () => {
        await getServerFeaturesSnapshot();
        await refreshLeavingSessions();
        expect(getLeavingSessionsEntry().data?.count).toBe(2);
        let replyToOldRead: (response: Response) => void = () => {};
        leavingResponse = () => new Promise((resolve) => { replyToOldRead = resolve; });
        const oldRead = refreshLeavingSessions();
        await flush();

        // Logout: the sync engine retires the leaving rows through the resource's own owner.
        retireLeavingSessions();
        expect(getLeavingSessionsEntry().data).toBeNull();
        leavingResponse = () => new Response(JSON.stringify(leavingPage([leavingRow('current', 2)])), { status: 200 });
        await refreshLeavingSessions();
        replyToOldRead(new Response(JSON.stringify(leavingPage([leavingRow('old', 4)])), { status: 200 }));
        await oldRead;
        expect(getLeavingSessionsEntry().data?.sessions.map((session) => session.id)).toEqual(['current']);
    });

    it('reads once per mount and re-renders nothing on list arrivals or an unchanged re-read', async () => {
        let footCommits = 0;
        let arrive: () => void = () => {};
        // The list re-renders on every arrival; the foot is a stable child below it, as in the wrapper.
        function ListShell(props: Readonly<{ children: React.ReactNode }>) {
            const [arrivals, setArrivals] = React.useState(0);
            arrive = () => setArrivals((value) => value + 1);
            return (
                <>
                    <React.Fragment key={arrivals} />
                    {props.children}
                </>
            );
        }
        const screen = await renderScreen(
            <LeavingSessionsProvider enabled>
                <ListShell>
                    <React.Profiler id="foot" onRender={() => { footCommits += 1; }}>
                        <LeavingFoot />
                    </React.Profiler>
                </ListShell>
            </LeavingSessionsProvider>,
        );
        await flush();
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();
        expect(reads.leaving).toBe(1);
        const settledCommits = footCommits;

        for (let arrival = 0; arrival < 5; arrival += 1) {
            await act(async () => {
                arrive();
                storage.setState({});
            });
        }
        expect(reads.leaving).toBe(1);
        expect(footCommits).toBe(settledCommits);

        await act(async () => {
            await refreshLeavingSessions();
        });
        expect(reads.leaving).toBe(2);
        expect(footCommits).toBe(settledCommits);
    });

    it.each([
        { language: 'en', keepForever: false, inactivityDays: 1, duration: '1 day after' },
        { language: 'en', keepForever: false, inactivityDays: 30, duration: '30 days after' },
        { language: 'de', keepForever: false, inactivityDays: 1, duration: '1 Tag nach' },
        { language: 'en', keepForever: true, inactivityDays: 30, duration: null },
    ] as const)('announces future session retention before the leaving window ($language, $inactivityDays days, keep forever: $keepForever)', async ({ language, keepForever, inactivityDays, duration }) => {
        await preloadTranslations(language);
        setPreferredLanguageFromSettings(language);
        leavingResponse = () => new Response(JSON.stringify({ error: 'Retention notice unavailable' }), { status: 404 });
        leavingResponse = () => Response.json({ error: 'closed' }, { status: 404 });

        if (!keepForever) await signInForDismissal();
        featuresPayload = retentionFeatures(NOW + 30 * DAY_MS, inactivityDays, keepForever);
        expect((await getServerFeaturesSnapshot()).status).toBe('ready');
        const featureReadsBefore = reads.features;
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.findByTestId('leaving-foot')).toBeNull();
        if (keepForever) {
            expect(screen.findByTestId('leaving-foot-policy')).toBeNull();
        } else {
            expect(screen.findByTestId('leaving-foot-policy')).not.toBeNull();
            expect(screen.getTextContent()).toContain(duration);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui', serverId: getActiveServerSnapshot().serverId } as const;
            await act(async () => {
                expect(await executor.execute(SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1,
                    { policyStartsAt: NOW + 30 * DAY_MS }, context)).toMatchObject({ ok: true, result: { dismissed: true } });
            });
            expect(screen.findByTestId('leaving-foot-policy')).toBeNull();
        }
        expect(reads.features).toBe(featureReadsBefore);
        expect(reads.other).toBe(0);
    });

    it('stands above the phone tab bar, so its controls stay reachable', async () => {
        const bottomMargin = async (tabBarHeight: number) => {
            const screen = await renderScreen(
                <SessionCockpitBottomChromeHeightContext.Provider value={tabBarHeight}>
                    <LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>
                </SessionCockpitBottomChromeHeightContext.Provider>,
            );
            await flush();
            const margin = StyleSheet.flatten(screen.findByTestId('leaving-foot')?.props.style).marginBottom as number;
            await screen.unmount();
            return margin;
        };
        expect(await bottomMargin(83) - await bottomMargin(0)).toBe(83);
    });

    it.each([30, 60])('shows the signed %s-day Account period before the due window', async (days) => {
        await signInForDismissal();
        planPeriod = days;
        featuresPayload = retentionFeatures(NOW + 30 * DAY_MS, 14, false, true);
        leavingResponse = () => Response.json({ error: 'closed' }, { status: 404 });
        await getServerFeaturesSnapshot();
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        try {
            await vi.waitFor(() => {
                expect(reads.plan).toBe(1);
                expect(screen.getTextContent()).toContain(`${days} days after`);
            }, { timeout: 1_000 });
            expect(screen.getTextContent()).not.toContain('14 days after');
            expect(reads.leaving).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('lets the Home open the notice at the next foreground of the same list', async () => {
        const previousPlatform = Platform.OS;
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        Platform.OS = 'web';
        vi.stubGlobal('document', documentBoundary);
        try {
            featuresPayload = retentionFeatures(NOW + 7 * DAY_MS + 60_000, RULE.retentionDays);
            leavingResponse = () => Response.json({ error: 'closed' }, { status: 404 });
            await getServerFeaturesSnapshot();
            const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
            try {
                await flush();
                expect(reads.leaving).toBe(1);
                expect(screen.findByTestId('leaving-foot')).toBeNull();

                leavingResponse = () => Response.json(leavingPage([leavingRow('newly-due', 3)]));
                await act(async () => {
                    for (const visibilityState of ['hidden', 'visible']) {
                        documentBoundary.visibilityState = visibilityState;
                        documentBoundary.dispatchEvent(new Event('visibilitychange'));
                    }
                });
                await flush();
                expect(reads.leaving).toBe(2);
                expect(screen.findByTestId('leaving-foot')).not.toBeNull();
            } finally {
                await screen.unmount();
            }
        } finally {
            Platform.OS = previousPlatform;
            vi.unstubAllGlobals();
        }
    });

    it.each(['ready', 'off'] as const)('refreshes a warm %s entry when reconnect publishes a new policy', async initial => {
        if (initial === 'off') leavingResponse = () => new Response(null, { status: 404 });
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        try {
            await vi.waitFor(() => expect(getLeavingSessionsEntry().status).toBe(initial));
            expect(reads.leaving).toBe(1);

            // Only the inactivity window changes. This is still the same Home and foreground.
            featuresPayload = retentionFeatures(NOW - DAY_MS, 30);
            leavingResponse = () => Response.json({
                ...leavingPage([leavingRow('updated', 4)]), rule: { ...RULE, retentionDays: 30 },
            });
            await act(async () => {
                await getServerFeaturesSnapshot({ force: true });
            });
            await vi.waitFor(() => expect(getLeavingSessionsEntry().data?.rule.retentionDays).toBe(30));
            expect(screen.findByTestId('leaving-foot')).not.toBeNull();
            expect(reads.leaving).toBe(2);

            await act(async () => {
                await getServerFeaturesSnapshot({ force: true });
            });
            expect(reads.leaving).toBe(2);
        } finally {
            await screen.unmount();
        }
    });

    it('never requests Leaving for a Home without a retention policy, including on foreground', async () => {
        const previousPlatform = Platform.OS;
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        Platform.OS = 'web';
        vi.stubGlobal('document', documentBoundary);
        try {
            featuresPayload = createRootLayoutFeaturesResponse();
            expect((await getServerFeaturesSnapshot()).status).toBe('ready');
            const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
            await flush();
            expect(reads.leaving).toBe(0);
            for (const visibilityState of ['hidden', 'visible']) {
                documentBoundary.visibilityState = visibilityState;
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            }
            await flush();
            expect(reads.leaving).toBe(0);
            expect(screen.findByTestId('leaving-foot')).toBeNull();
            await screen.unmount();
        } finally {
            Platform.OS = previousPlatform;
            vi.unstubAllGlobals();
        }
    });

    it('hides previously loaded notices after an offline or failed read', async () => {
        const screen = await renderScreen(<LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider>);
        await flush();
        expect(screen.findByTestId('leaving-foot')).not.toBeNull();

        leavingResponse = () => Response.json({ error: 'unavailable' }, { status: 503 });
        await act(async () => {
            await refreshLeavingSessions();
        });
        expect(screen.findByTestId('leaving-foot')).toBeNull();
    });
});
