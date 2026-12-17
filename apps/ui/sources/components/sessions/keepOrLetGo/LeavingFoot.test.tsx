import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { createRootLayoutFeaturesResponse, renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountActionAdmissionHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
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
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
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

type Reads = { leaving: number; features: number; other: number };

describe('LeavingFoot', () => {
    let reads: Reads;
    let leavingResponse: () => Response | Promise<Response>;
    let featuresPayload: unknown;
    let disposeAccount: (() => Promise<void>) | undefined;

    beforeEach(async () => {
        resetLeavingSessionsResourceForTests();
        resetServerFeaturesClientForTests();
        reads = { leaving: 0, features: 0, other: 0 };
        featuresPayload = createRootLayoutFeaturesResponse();
        leavingResponse = () => new Response(JSON.stringify(leavingPage([leavingRow('s1', 3), leavingRow('s2', 5)])), { status: 200 });
        setRuntimeFetch(async (input) => {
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
        if (keepForever) {
            leavingResponse = () => Response.json({ ...leavingPage([]), newestLeavesAt: null });
        }
        const withRetention = (startsAt: number) => {
            const base = createRootLayoutFeaturesResponse() as { capabilities: { server: Record<string, unknown> } };
            return {
                ...base,
                capabilities: {
                    ...base.capabilities,
                    server: {
                        ...base.capabilities.server,
                        retention: {
                            policyVersion: 1,
                            startsAt,
                            noticeDays: 7,
                            enabled: true,
                            sessions: keepForever ? { mode: 'keep_forever' } : { mode: 'remove_cloud_copy', inactivityDays },
                            accountChanges: { mode: 'keep_forever' },
                            voiceSessionLeases: { mode: 'keep_forever' },
                            userFeedItems: { mode: 'keep_forever' },
                            sessionShareAccessLogs: { mode: 'keep_forever' },
                            publicShareAccessLogs: { mode: 'keep_forever' },
                            terminalAuthRequests: { mode: 'keep_forever' },
                            accountAuthRequests: { mode: 'keep_forever' },
                            authPairingSessions: { mode: 'keep_forever' },
                            repeatKeys: { mode: 'keep_forever' },
                            globalLocks: { mode: 'keep_forever' },
                            automationRuns: { mode: 'keep_forever' },
                            automationRunEvents: { mode: 'keep_forever' },
                        },
                    },
                },
            };
        };

        if (!keepForever) await signInForDismissal();
        featuresPayload = withRetention(NOW + 30 * DAY_MS);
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
