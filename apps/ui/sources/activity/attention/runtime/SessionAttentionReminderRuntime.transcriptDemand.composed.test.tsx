import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// A due reminder refreshes only on a connected Home.
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');

it('refreshes a due reminder\'s Session without reading a transcript nobody opened', async () => {
    const { SessionAttentionReminderRuntime } = await import('./SessionAttentionReminderRuntime');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const record = createPlainSessionWithDisplayRecordFixture({
        id: 'reminder-due-session', metadataVersion: 7,
        metadata: { name: 'Reminder due', path: '/reminder/due', host: 'owner-host' },
    });
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    persisted.replaceSession(record.id, record);
    const transport = createSessionReadBatchHttpBoundary(request => {
        if (request.path === '/v2/session-organization') return Response.json({ snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [],
            tagAssignments: [], orderEntries: [], labels: [],
            // Due long ago: the runtime refreshes this Session as soon as its Home is connected.
            attentionStandings: [{ sessionId: record.id, standing: true, remindAt: 1, updatedAt: 1 }],
        } });
        if (request.path === '/v2/sessions') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
        return persisted.handle(request.url, { method: request.method, headers: request.headers })
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    const account = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://reminder-transcript-demand.test',
        accountId: 'reminder-transcript-demand', currentAccount: true }], route: request => transport.handle(request) });
    try {
        await account.restoreActiveConnection();
        const refreshes = () => account.httpRequests.filter(request => request.path === '/v2/sessions/read-batch' && request.method === 'POST'
            && SessionReadBatchRequestV1Schema.parse(request.body).sessionIds.includes(record.id));
        const transcriptReads = () => account.httpRequests.filter(request => request.path === `/v1/sessions/${record.id}/messages`);
        const before = refreshes().length;
        const screen = await renderScreen(React.createElement(SessionAttentionReminderRuntime));
        try {
            // The due reminder's forced refresh reads the Session and publishes it.
            await vi.waitFor(() => {
                expect(refreshes().length).toBeGreaterThan(before);
                expect(storage.getState().sessions[record.id]?.id).toBe(record.id);
            });
            // A transcript read queued by that refresh leaves within these turns.
            for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setTimeout(resolve, 0));
            expect(transcriptReads()).toEqual([]);
        } finally { await screen.unmount(); }
    } finally { await account.dispose(); }
});
