import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { useSessionWorkUsed } from '@/components/sessions/stayInCharge/SessionWorkUsed';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { storage } from '@/sync/domains/state/storage';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { SessionWorkSourcesProvider, useSessionWorkSources, useSessionWorkSourcesOwner } from './sessionWorkSources';
import { useWorkStops } from './workStops';
import { useSessionArchivedReports } from './useSessionArchivedReports';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => standardCleanup());

it('ends the archived reports wait when signed Features answers for another Home', async () => {
    const home = await createSessionListQuerySourceHarness({ serverIdentityId: 'srv_archived_reports_home' });
    const serverId = home.serverIds[0]!;
    try {
        await home.http.selectHomes([serverId]);
        home.http.answer(serverId, '/v1/features/authenticated', {
            body: createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_wrong_archived_reports_home' } },
                features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            }),
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.origin(serverId), { serverId });
        if (!credentials) throw new Error('Expected the signed test Home credentials');
        expect(await refreshAuthenticatedServerFeaturesSnapshot({ serverId, credentials, force: true }))
            .toMatchObject({ status: 'error', reason: 'identity_conflict' });
        const reports = await renderHook(() => useSessionArchivedReports({ enabled: true, serverId, sessionId: 'lead' }));
        try {
            await waitForSessionListQueryState(() => expect(reports.getCurrent().loading).toBe(false));
            expect(reports.getCurrent()).toMatchObject({
                identityConflictServerId: serverId, readingMembership: false, coverageComplete: false,
            });
            expect(home.queryRequests).toHaveLength(0);
        } finally {
            await reports.unmount();
        }
    } finally {
        await home.dispose();
    }
});

it('waits for the continuation and reports incomplete membership when that page fails', async () => {
    const home = await createSessionListQuerySourceHarness();
    const serverId = home.serverIds[0]!;
    let releasePage!: () => void;
    const secondPage = new Promise<void>(resolve => { releasePage = resolve; });
    const requestedCursors: (string | null)[] = [];
    let failPage = true;
    const archived = (id: string, managerId: string) => ({
        ...createPlainSessionCurrentProjectionRecordFixture({ id, archivedAt: 2, manager: { sessionId: managerId } }),
        viewer: createSessionOwnerViewerFixture(createSessionFixture({ id })),
    });
    try {
        await home.http.selectHomes([serverId]);
        home.http.answer(serverId, '/v2/sessions/query', { select(input) {
            const cursor = input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string'
                ? input.cursor : null;
            requestedCursors.push(cursor);
            if (cursor && failPage) return { body: {}, status: 503, respondAfter: secondPage };
            return { body: {
                sessions: cursor ? [archived('descendant', 'helper')] : [archived('helper', 'lead')],
                nextCursor: cursor ? null : 'archive-page-2', hasNext: cursor === null,
                attentionNextCursor: null, attentionHasNext: false,
            } };
        } });
        const scope = { serverId, accountId: home.accountId(serverId) };
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const reports = await renderHook(() => {
            const address = { serverId, sessionId: 'lead' };
            const archivedReports = useSessionArchivedReports({ ...address, enabled: true });
            const agentActivity = useSessionAgentActivity(address);
            const sources = useSessionWorkSourcesOwner({ ...address, accountScope: scope, agentActivity, ownerMetadata: null });
            const { action } = useSessionWorkUsed({
                sessionId: address.sessionId, agentId: 'claude', reportIds: sources.reportIds,
                recordingPrivacyWithheld: sources.recordingPrivacyWithheld === true, archivedReports, lifetime,
            });
            return { archivedReports, action, reportIds: sources.reportIds };
        });
        try {
            await waitForSessionListQueryState(() => expect(requestedCursors).toEqual([null, 'archive-page-2']));
            expect(reports.getCurrent()).toMatchObject({
                action: null, archivedReports: { readingMembership: true, coverageComplete: false }, reportIds: ['helper'],
            });
            releasePage();
            await waitForSessionListQueryState(() => expect(reports.getCurrent()).toMatchObject({
                action: { id: 'work.used' }, archivedReports: {
                    readingMembership: false, coverageComplete: false, failure: expect.anything(),
                }, reportIds: ['helper'],
            }));
            failPage = false;
            await act(async () => { await reports.getCurrent().archivedReports.retry(); });
            await waitForSessionListQueryState(() => expect(reports.getCurrent()).toMatchObject({
                action: { id: 'work.used' }, archivedReports: { readingMembership: false, coverageComplete: true, failure: null },
                reportIds: ['helper', 'descendant'],
            }));
            expect(requestedCursors).toEqual([null, 'archive-page-2', 'archive-page-2']);
        } finally {
            await reports.unmount();
        }
    } finally {
        releasePage();
        await home.dispose();
    }
});

it('knows the helpers the ordinary list has not loaded, page by page, and says when it does not', async () => {
    const home = await createSessionListQuerySourceHarness();
    const serverId = home.serverIds[0]!;
    let failPage = false;
    const helper = (id: string) => ({
        ...createPlainSessionCurrentProjectionRecordFixture({ id, active: true, manager: { sessionId: 'lead' } }),
        viewer: createSessionOwnerViewerFixture(createSessionFixture({ id })),
    });
    const managedSessions = { total: 3, working: 3, needsYou: 0, stalled: 0, finished: 0, attentionPrimary: null };
    try {
        await home.http.selectHomes([serverId]);
        home.http.answer(serverId, '/v2/sessions/query', { select(input) {
            const cursor = input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string' ? input.cursor : null;
            if (cursor && failPage) return { body: {}, status: 503 };
            return { body: {
                sessions: cursor ? [helper('codes'), helper('tests')] : [helper('page')],
                nextCursor: cursor ? null : 'helpers-page-2', hasNext: cursor === null, attentionNextCursor: null, attentionHasNext: false,
            } };
        } });
        storage.setState(state => ({ sessions: { ...state.sessions, lead: createSessionFixture({ id: 'lead', serverId, active: true, managedSessions }) } }));
        const seen: { helpers: string; sessions: readonly string[] }[] = [];
        function Seen() {
            const sources = useSessionWorkSources();
            const { helpers } = useWorkStops();
            // Each of them carries what a Stop all needs.
            const sessions = (sources?.projection.sessions ?? []).filter(item => item.stopAddress).map(item => item.key).sort();
            React.useEffect(() => { seen.push({ helpers, sessions }); });
            return null;
        }
        function Lead() {
            const address = { serverId, sessionId: 'lead' };
            const sources = useSessionWorkSourcesOwner({ ...address, accountScope: { serverId, accountId: home.accountId(serverId) },
                agentActivity: useSessionAgentActivity(address), ownerMetadata: null });
            return <SessionWorkSourcesProvider value={sources}><Seen /></SessionWorkSourcesProvider>;
        }
        failPage = true;
        const failed = await renderScreen(<Lead />);
        try {
            await waitForSessionListQueryState(() => expect(seen.at(-1)).toEqual({ helpers: 'unknown', sessions: ['session:page'] }));
        } finally { await failed.unmount(); }
        failPage = false;
        seen.length = 0;
        const work = await renderScreen(<Lead />);
        try {
            const all = ['session:codes', 'session:page', 'session:tests'];
            await waitForSessionListQueryState(() => expect(seen.at(-1)).toEqual({ helpers: 'known', sessions: all }));
            // Said only once they are all here: a Stop all ends its wait for late ones then.
            expect(seen.filter(({ helpers }) => helpers === 'known').every(({ sessions }) => sessions.length === all.length)).toBe(true);
        } finally { await work.unmount(); }
    } finally { await home.dispose(); }
});
