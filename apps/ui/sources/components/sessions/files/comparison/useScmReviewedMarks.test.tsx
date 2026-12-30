import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { applyScmReviewedKeysIntent, buildScmReviewedMarksKey } from '@happier-dev/protocol/scm/reviewedMarks';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { t } from '@/text';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const certificateStore = vi.hoisted(() => ({ bindingId: '' }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
    async prepareBinding() {
        return certificateStore.bindingId ? { status: 'ready', bindingId: certificateStore.bindingId } : { status: 'unbound' };
    },
    async startEndpoint(_origin: string, bindingId: string) {
        return { handle: bindingId, capability: bindingId, port: 0, direct: true };
    },
    async stopEndpoint() {},
    async isEndpointListening() { return true; },
} }));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { renderHook, act, createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { useScmReviewedMarks } = await import('./useScmReviewedMarks');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    certificateStore.bindingId = '';
});

describe('mounted reviewed marks Account identity', () => {
    it.each(['hostless', 'offline', 'disabled', 'keyed', 'certificate', 'unreachable'] as const)('keeps pushed Account marks readable while %s, refuses writes, and fences retired callbacks', async state => {
        const source = { repositoryRootPath: '/repo', source: { kind: 'workingTree' as const }, changeKeys: ['change-a', 'change-b'] };
        const scopeId = buildScmReviewScopeId(source);
        const key = buildScmReviewedMarksKey(scopeId);
        let record = applyScmReviewedKeysIntent(scopeId, null, [], true);
        let version = 1;
        let currentnessReads = 0;
        let currentnessUnavailable = false;
        let kvReads = 0;
        let kvWrites = 0;
        const kvCertificates: Array<string | null> = [];
        let connectedSocket: Socket | undefined;
        let releaseFirstRead!: () => void;
        const firstReadReleased = new Promise<void>(resolve => { releaseFirstRead = resolve; });
        const serverUrl = 'https://reviewed-marks-observation.example.test';
        const accountId = 'reviewed-marks-account';
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
        const currentness = createPlainAccountEncryptionCurrentnessFixture();
        setSocketInitialCurrentnessBoundary((url, token) =>
            url === serverUrl && token === credentials.token ? currentness : undefined);
        connection = await restoreServerAccountForTest({
            serverUrl, accountId, credentials,
            configureSocket: socket => { configureConnectedServerSocketBoundary(socket); connectedSocket = socket; },
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/account/encryption/currentness') {
                    currentnessReads++;
                    return currentnessUnavailable
                        ? Response.json({ error: 'unavailable' }, { status: 503 })
                        : Response.json(currentness);
                }
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: state === 'disabled' ? {
                    actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                        'scm.diffSummary.reviewed.mark': { disabledSurfaces: ['ui'] },
                        'scm.diffSummary.reviewed.unmark': { disabledSurfaces: ['ui'] },
                    } }),
                } : {} }, version: 1 });
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v2/sessions' || path === '/v2/sessions/active' || path === '/v2/sessions/query') return Response.json({
                    sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                });
                if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
                if (path === '/v1/friends') return Response.json({ friends: [] });
                if (path === '/v2/session-organization') return Response.json({ error: 'Not found' }, { status: 404 });
                if (path === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
                if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
                if (path === '/v1/kv' && init?.method === 'POST') {
                    const mutation = JSON.parse(String(init.body)).mutations[0];
                    expect(mutation.key).toBe(key);
                    expect(mutation.version).toBe(version);
                    const envelope = JSON.parse(new TextDecoder().decode(Buffer.from(mutation.value, 'base64')));
                    expect(envelope.t).toBe('plain');
                    record = envelope.v;
                    kvWrites++;
                    return Response.json({ success: true, results: [{ key, version: ++version }] });
                }
                if (path === '/v1/kv/bulk') {
                    if (kvReads === 0) await firstReadReleased;
                    kvCertificates.push(new Headers(init?.headers).get('x-happier-home-client-certificate-admission'));
                    kvReads++;
                    return Response.json({ values: [{ key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version }] });
                }
                if (path === '/v1/kv') return Response.json({ items: [] });
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
                return null;
            },
        });
        await waitForHomeGovernance(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(apiSocket.getAccountEncryptionObservationBinding(credentials)?.peek()?.mode).toBe('plain');
        });
        const { prepareHomeClientCertificateEndpoint } = await import('@/sync/runtime/homeClientCertificates/runtime');
        const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } = await import('@/sync/domains/server/serverRuntime');
        const certificateEndpoints: Array<NonNullable<Awaited<ReturnType<typeof prepareHomeClientCertificateEndpoint>>>> = [];
        const publishCertificate = async (bindingId: string) => {
            certificateStore.bindingId = bindingId;
            const prepared = await prepareHomeClientCertificateEndpoint(serverUrl, null);
            if (!prepared) throw new Error('Expected a prepared certificate');
            certificateEndpoints.push(prepared);
            expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(),
                leaseId: prepared.endpoint.leaseId, runtimeOrigin: serverUrl, carrier: 'https', certificateEndpoint: prepared })).toBe(true);
        };
        if (state === 'certificate') await publishCertificate('original');
        const warmReads = currentnessReads;
        if (state === 'unreachable') {
            currentnessUnavailable = true;
            const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
            invalidateAccountEncryptionModeCache({ serverId: connection.serverId });
            const { useHunkReviewController } = await import('@/components/workspaces/scm/review/hunkReview/useHunkReviewController');
            const review = await renderHook(() => useHunkReviewController({
                source: { kind: 'live', root: '/repo' }, path: 'a.ts',
                unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n', host: { machineId: 'review-machine' }, serverId: connection!.serverId,
            }), {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>,
            });
            try {
                await expect.poll(() => currentnessReads).toBeGreaterThan(warmReads);
                await expect.poll(() => {
                    const controller = review.getCurrent();
                    const change = controller.reviewUnits[0]!;
                    return controller.changeActionsForKey(change.key)?.disabledReason('keep');
                }).toBe(t('settingsPlugins.targetSelection.unreachableThisHome'));
                expect(kvReads).toBe(0);
            } finally {
                releaseFirstRead();
                await review.unmount();
            }
            return;
        }
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useScmReviewedMarks({ comparison: null, source, serverId: connection!.serverId,
            host: state === 'hostless' || state === 'keyed' ? null : { machineId: 'review-machine' },
            observation: state === 'keyed' ? 'keyed' : undefined,
            writeUnavailableReason: state === 'offline' ? 'Machine offline. Retry when connected.' : null });
        }, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            // Until the first read settles the marks are pending, never "unavailable": consumers reserve the fact's room.
            expect(hook.getCurrent().pending).toBe(true);
            releaseFirstRead();
            await expect.poll(() => hook.getCurrent().record).toEqual(record);
            expect(hook.getCurrent().pending).toBe(false);
            if (state === 'certificate') {
                record = applyScmReviewedKeysIntent(scopeId, null, ['change-b'], true);
                version++;
                await act(async () => { await publishCertificate('replacement'); });
                await expect.poll(() => hook.getCurrent().record).toEqual(record);
                expect(kvCertificates).toEqual(['original', 'replacement']);
                return;
            }
            counter.reset();
            for (const changeKeys of [['change-a'], ['change-a', 'change-b']]) {
                record = applyScmReviewedKeysIntent(scopeId, null, changeKeys, true);
                version++;
                const update = UpdateContainerSchema.parse({ id: `marks-${version}`, seq: version, createdAt: version,
                    body: { t: 'kv-batch-update', changes: [{ key, value: null, version }] } });
                expect(connectedSocket!.listenersAny().length).toBeGreaterThan(0);
                await act(async () => { for (const listener of connectedSocket!.listenersAny()) listener('update', update); });
                await expect.poll(() => hook.getCurrent().record).toEqual(record);
            }
            const readOnlyCurrentness = currentnessReads - warmReads;
            if (state === 'keyed') expect(counter.read()).toEqual({ renders: 0, commits: 0 });
            expect(kvReads).toBe(3);
            expect(hook.getCurrent().unavailableReason).toBe(state === 'disabled' ? null
                : state === 'offline' ? 'Machine offline. Retry when connected.' : 'reviewed_marks_unavailable');
            const beforeWrite = currentnessReads;
            await act(async () => { hook.getCurrent().setReviewedKeys(['change-b'], false); hook.getCurrent().clear(); });
            if (state === 'disabled') await expect.poll(() => hook.getCurrent().unavailableReason).toBe('action_disabled');
            else expect(hook.getCurrent().record?.reviewedChangeKeys).toEqual(['change-a', 'change-b']);
            const writeCurrentness = currentnessReads - beforeWrite;
            expect(kvWrites).toBe(0);
            const retained = hook.getCurrent();
            await connection.dispose();
            await hook.rerender();
            expect(hook.getCurrent().record).toBeNull();
            expect(hook.getCurrent().unavailableReason).toBe('reviewed_marks_unavailable');
            const retiredCounts = { currentnessReads, kvReads, kvWrites };
            await act(async () => { retained.clear(); retained.setReviewedKeys(['change-b'], true); });
            expect({ currentnessReads, kvReads, kvWrites }).toEqual(retiredCounts);
            expect(readOnlyCurrentness).toBe(0);
            expect(writeCurrentness).toBe(0);
        } finally {
            await hook.unmount();
            await Promise.all(certificateEndpoints.map(prepared => prepared.endpoint.release()));
        }
    });
});
