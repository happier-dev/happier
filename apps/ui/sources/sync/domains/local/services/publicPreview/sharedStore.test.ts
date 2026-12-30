import type {
    LocalServicePublicExposureV1,
    LocalServicePublicPreviewSnapshotV1,
} from '@happier-dev/protocol/local/services/public/v1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoWallClockPolling } from '../noPollingTestHelpers';
import { LocalServicePublicPreviewSnapshotV1Schema } from '@happier-dev/protocol/local/services/public/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createDeferred, flushHookEffects } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
// Daemon RPC is the boundary; subscription lifecycle, request codec and response validation stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});
import {
    getLocalServicePublicPreviewState,
    invalidateLocalServicePublicPreviewStore,
    publishLocalServicePublicPreviewCreation,
    publishLocalServicePublicPreviewSnapshot,
    resetLocalServicePublicPreviewStoreForTests,
    subscribeLocalServicePublicPreviewStore,
} from './sharedStore';
import { selectLocalServicePublicPreviewRows } from './store';
import { createLocalServicesRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createLocalServicePublicPreviewExposureViaMachineRpc } from './machineRpc';
import { handleEphemeralSocketUpdate } from '@/sync/engine/socket/socket';
import { clearMachineRequestReachabilityForMachine } from '@/sync/domains/machines/reachability/machineReachability';

const exposure = {
    exposureId: 'public_preview_1',
    previewId: 'preview_1',
    sessionId: 'session_1',
    machineId: 'machine_1',
    mode: 'secret_link',
    state: 'active',
    publicUrl: 'https://preview.example.test/s/public_preview_1',
    issuedAt: 1_000,
    expiresAt: 601_000,
    rateLimitProfileId: 'default',
} satisfies LocalServicePublicExposureV1;

const { rateLimitProfileId: _homePolicy, ...binding } = exposure;
const nativeExposure = { ...binding, exposureId: 'native_share', mode: 'tailnet',
    publicUrl: 'https://machine.fixture.ts.net/', issuedAt: 3_000,
    temporaryRoute: { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false },
} satisfies LocalServicePublicExposureV1;

function snapshot(input: Readonly<{
    exposures?: readonly LocalServicePublicExposureV1[];
    sessionId?: string;
    previewId?: string;
    exposureId?: string;
    generatedAt?: number;
}> = {}): LocalServicePublicPreviewSnapshotV1 {
    return LocalServicePublicPreviewSnapshotV1Schema.parse({
        v: 1,
        machineId: 'machine_1',
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.previewId ? { previewId: input.previewId } : {}),
        generatedAt: input.generatedAt ?? 2_000,
        refreshState: 'idle',
        policy: {
            enabled: true,
            allowedModes: ['secret_link'],
            maxTtlMs: 600_000,
            maxConcurrentExposures: 1,
            dnsTlsRequired: true,
            auditRequired: true,
            rateLimitProfileIds: ['default'],
        },
        exposures: input.exposureId
            ? (input.exposures ?? [exposure]).filter((row) => row.exposureId === input.exposureId)
            : [...(input.exposures ?? [exposure])],
        diagnostics: [],
    });
}

async function flushMicrotasks(): Promise<void> {
    await flushHookEffects();
}

describe('shared local-service public-preview store', () => {
    it('keeps exposure snapshots separate for two Accounts using the same Home and Machine', async () => {
        const first = { machineId: 'machine_1', serverId: 'server_1', accountId: 'account_1' };
        const second = { ...first, accountId: 'account_2' };
        rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot() })
            .mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot({ exposures: [] }) });
        const releaseFirst = subscribeLocalServicePublicPreviewStore(first, () => {});
        await flushMicrotasks();
        const releaseSecond = subscribeLocalServicePublicPreviewStore(second, () => {});
        try {
            await flushMicrotasks();
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(first))).toEqual([exposure]);
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(second))).toEqual([]);
        } finally { releaseFirst(); releaseSecond(); }
    });
    it('recovers a failed mounted Share read when its Machine reconnects on the same Home', async () => {
        const key = { machineId: 'machine_1', serverId: 'server_1', accountId: 'account_1' };
        rpc.machine.mockRejectedValueOnce(new Error('Machine unavailable'))
            .mockResolvedValue({ protocolVersion: 1, snapshot: snapshot({ exposures: [] }) });
        const release = subscribeLocalServicePublicPreviewStore(key, () => {});
        try {
            await vi.waitFor(() => expect(getLocalServicePublicPreviewState(key).refreshState).toBe('error'));
            expect(getLocalServicePublicPreviewState(key).generatedAt).toBeNull();
            clearMachineRequestReachabilityForMachine({ ...key, accountId: 'other_account' }, key.machineId);
            clearMachineRequestReachabilityForMachine(key, 'other_machine');
            await flushMicrotasks();
            expect(rpc.machine).toHaveBeenCalledTimes(1);

            clearMachineRequestReachabilityForMachine(key, key.machineId);
            await flushMicrotasks();
            expect(rpc.machine).toHaveBeenCalledTimes(2);
            expect(getLocalServicePublicPreviewState(key)).toMatchObject({
                refreshState: 'idle', generatedAt: 2_000, policy: { enabled: true },
            });
        } finally { release(); }
    });

    it.each([exposure, nativeExposure])('reconciles an external revoke push for $mode once in the matching Home and Account', async (activeExposure) => {
        const key = { machineId: 'machine_1', serverId: 'server_1', accountId: 'account_1',
            previewId: activeExposure.previewId, exposureId: activeExposure.exposureId };
        rpc.machine.mockResolvedValue({ protocolVersion: 1, snapshot: snapshot({ previewId: key.previewId, exposures: [activeExposure] }) });
        const release = subscribeLocalServicePublicPreviewStore(key, () => {});
        await flushMicrotasks();
        const push = (update: unknown, sourceServerId = key.serverId, sourceAccountId = key.accountId) =>
            handleEphemeralSocketUpdate({ update, sourceServerId, sourceAccountId,
                addActivityUpdate: () => {}, addMachineActivityUpdate: () => {}, getSessionEncryption: () => null,
                getSession: () => undefined, applyMessages: () => {} });
        const change = { type: 'local-service-public-preview-changed', machineId: key.machineId,
            previewId: key.previewId, exposureId: key.exposureId };
        const initialReads = rpc.machine.mock.calls.length;
        try {
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([activeExposure]);
            for (let index = 0; index < 10; index++) {
                await push({ ...change, machineId: 'other_machine' });
                await push(change, 'other_home');
                await push(change, key.serverId, 'other_account');
                await push({ ...change, previewId: 'other_preview' });
                await push({ ...change, exposureId: 'other_exposure' });
            }
            await flushMicrotasks();
            expect(rpc.machine).toHaveBeenCalledTimes(initialReads);
            rpc.machine.mockResolvedValue({ protocolVersion: 1, snapshot: snapshot({ generatedAt: 4_000, previewId: key.previewId,
                exposures: [{ ...activeExposure, state: 'revoked', revokedAt: 4_000 }] }) });
            await push(change);
            await flushMicrotasks();
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([
                { ...activeExposure, state: 'revoked', revokedAt: 4_000 },
            ]);
            expect(rpc.machine).toHaveBeenCalledTimes(initialReads + 1);
        } finally { release(); }
        await push(change);
        await flushMicrotasks();
        expect(rpc.machine).toHaveBeenCalledTimes(initialReads + 1);
    });
    it('publishes nothing for equal receipts and retains unchanged collections when policy or expiry changes', async () => {
        const initial = snapshot();
        rpc.machine.mockResolvedValue({ protocolVersion: 1, snapshot: initial });
        const key = { machineId: 'machine_1' };
        const listener = vi.fn();
        const release = subscribeLocalServicePublicPreviewStore(key, listener);
        try {
            await flushMicrotasks();
            const ready = getLocalServicePublicPreviewState(key);
            listener.mockClear();
            for (let receipt = 0; receipt < 10; receipt++) {
                publishLocalServicePublicPreviewSnapshot(key, structuredClone(initial));
            }
            expect(listener).toHaveBeenCalledTimes(0);
            expect(getLocalServicePublicPreviewState(key)).toBe(ready);

            publishLocalServicePublicPreviewSnapshot(key, { ...initial, generatedAt: 3_000 });
            const newer = getLocalServicePublicPreviewState(key);
            expect(listener).toHaveBeenCalledTimes(1);
            expect(newer.generatedAt).toBe(3_000);
            expect(newer.exposureIds).toBe(ready.exposureIds);
            expect(newer.exposuresById).toBe(ready.exposuresById);
            expect(newer.policy).toBe(ready.policy);
            expect(newer.diagnostics).toBe(ready.diagnostics);

            publishLocalServicePublicPreviewSnapshot(key, { ...initial, generatedAt: 3_000,
                exposures: [{ ...exposure, expiresAt: 900_000 }] });
            const changed = getLocalServicePublicPreviewState(key);
            expect(listener).toHaveBeenCalledTimes(2);
            expect(changed.exposureIds).toBe(ready.exposureIds);
            expect(changed.exposuresById.get(exposure.exposureId)?.expiresAt).toBe(900_000);
            expect(changed.policy).toBe(ready.policy);

            publishLocalServicePublicPreviewSnapshot(key, { ...initial, generatedAt: 4_000,
                refreshState: 'error', policy: { ...initial.policy!, enabled: false },
                diagnostics: [{ v: 1, code: 'public_preview_expired', severity: 'warning', scope: 'publicPreview', details: {} }] });
            expect(listener).toHaveBeenCalledTimes(3);
            expect(getLocalServicePublicPreviewState(key)).toMatchObject({ refreshState: 'error',
                policy: { enabled: false }, diagnostics: [expect.objectContaining({ code: 'public_preview_expired' })] });
        } finally { release(); }
    });
    it.each(['snapshot', 'failure', 'rejection'] as const)('preserves a newer publication when an older read settles with %s', async (outcome) => {
        const pending = createDeferred<unknown>();
        rpc.machine.mockImplementation(async () => {
            const response = await pending.promise;
            if (outcome === 'rejection') throw new Error('transport failed');
            return response;
        });
        const key = { machineId: 'machine_1' };
        const release = subscribeLocalServicePublicPreviewStore(key, () => {});
        await flushMicrotasks();
        expect(rpc.machine).toHaveBeenCalledTimes(1);
        publishLocalServicePublicPreviewSnapshot(key, snapshot({ generatedAt: 3_000, exposures: [] }));
        const published = getLocalServicePublicPreviewState(key);
        if (outcome === 'snapshot') pending.resolve({ protocolVersion: 1, snapshot: snapshot() });
        else if (outcome === 'failure') pending.resolve({ ok: false, error: 'request_failed' });
        else pending.resolve(undefined);
        await flushMicrotasks();
        expect(getLocalServicePublicPreviewState(key)).toBe(published);
        release();
    });
    beforeEach(() => {
        rpc.machine.mockReset();
        const observation = { status: 'ready' as const,
            features: createRootLayoutFeaturesResponse({ features: { localServices: { publicPreview: { enabled: true }, temporaryPreview: { enabled: true, quickTunnel: { enabled: false } } } } }),
        };
        primeServerFeaturesSnapshot({ snapshot: observation });
        primeServerFeaturesSnapshot({ serverId: 'server_1', snapshot: observation });
    });
    afterEach(() => {
        resetLocalServicePublicPreviewStoreForTests();
        resetServerFeaturesClientForTests();
    });

    it('fetches once for a public-preview key regardless of how many panes subscribe', async () => {
        const statusClient = rpc.machine.mockResolvedValue({
            protocolVersion: 1,
            snapshot: snapshot({ sessionId: 'session_1' }),
        });
        const key = { machineId: 'machine_1', sessionId: 'session_1', serverId: 'server_1' };

        const unsubA = subscribeLocalServicePublicPreviewStore(key, () => {});
        const unsubB = subscribeLocalServicePublicPreviewStore(key, () => {});
        await flushMicrotasks();

        expect(statusClient).toHaveBeenCalledTimes(1);
        expect(statusClient).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS,
            payload: {
                machineId: 'machine_1',
                sessionId: 'session_1',
            },
            serverId: 'server_1',
        }));
        expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([exposure]);

        unsubA();
        unsubB();
    });

    it('settles a native Share receipt in mounted scopes without replacing a Home sibling or rereading status', async () => {
        const key = { machineId: exposure.machineId, serverId: 'server_1' };
        const pinnedKey = { ...key, previewId: exposure.previewId, exposureId: 'native_share' };
        const otherKey = { ...key, previewId: 'different_preview' };
        rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot() })
            .mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot({ previewId: exposure.previewId, exposures: [] }) })
            .mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot({ previewId: otherKey.previewId, exposures: [] }) });

        const release = [key, pinnedKey, otherKey].map(scope => subscribeLocalServicePublicPreviewStore(scope, () => {}));
        try {
            await flushMicrotasks();
            const home = selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))[0];
            expect(home).toEqual(exposure);
            rpc.machine.mockClear().mockResolvedValueOnce({ protocolVersion: 1, exposure: nativeExposure });

            const execute = createLocalServicesRuntimeActionExecutor({
                resolveMachineId: () => exposure.machineId,
                createPublicPreviewExposure: createLocalServicePublicPreviewExposureViaMachineRpc,
            });
            await expect(execute({
                actionId: 'localServices.publicPreview.create',
                input: { machineId: exposure.machineId, sessionId: exposure.sessionId, previewId: exposure.previewId,
                    temporaryProvider: 'tailscaleServe', mode: 'tailnet', ttlMs: 600_000, confirmation: { acknowledged: true } },
                context: { surface: 'ui', serverId: key.serverId },
            })).resolves.toEqual({ protocolVersion: 1, exposure: nativeExposure });

            const rows = selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key));
            expect(rows).toEqual([home, nativeExposure]);
            expect(rows[0]).toBe(home);
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(pinnedKey))).toEqual([nativeExposure]);
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(otherKey))).toEqual([]);
            await flushMicrotasks();
            expect(rpc.machine.mock.calls.map(([call]) => call.method)).toEqual([RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE]);
        } finally {
            for (const unsubscribe of release) unsubscribe();
        }
    });

    it('keeps a Share created during a status read until a later read can retire it', async () => {
        const key = { machineId: exposure.machineId, serverId: 'server_1' };
        const pending = createDeferred<unknown>();
        rpc.machine.mockReturnValueOnce(pending.promise);
        const unsubscribe = subscribeLocalServicePublicPreviewStore(key, () => {});
        try {
            await flushMicrotasks();
            expect(rpc.machine).toHaveBeenCalledTimes(1);
            publishLocalServicePublicPreviewCreation(key, nativeExposure);
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([nativeExposure]);

            pending.resolve({ protocolVersion: 1, snapshot: snapshot() });
            await flushMicrotasks();
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([exposure, nativeExposure]);
            expect(rpc.machine).toHaveBeenCalledTimes(1);

            rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, snapshot: snapshot({ generatedAt: 4_000 }) });
            invalidateLocalServicePublicPreviewStore(key);
            await flushMicrotasks();
            expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([exposure]);
        } finally {
            unsubscribe();
        }
    });

    it('publishes exact public-preview snapshots without waiting for a poll', async () => {
        const statusClient = rpc.machine.mockResolvedValue({
            protocolVersion: 1,
            snapshot: snapshot({ sessionId: 'session_1', previewId: 'preview_1', exposures: [] }),
        });
        const key = {
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            serverId: 'server_1',
        };
        const listener = vi.fn();

        const unsub = subscribeLocalServicePublicPreviewStore(key, listener);
        await flushMicrotasks();
        listener.mockClear();

        publishLocalServicePublicPreviewSnapshot(key, snapshot({
            sessionId: 'session_1',
            previewId: 'preview_1',
            generatedAt: 3_000,
        }));

        expect(listener).toHaveBeenCalled();
        expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([exposure]);
        expect(statusClient).toHaveBeenCalledTimes(1);

        unsub();
    });

    it('invalidates broader public-preview subscribers when a preview-scoped action snapshot cannot cover them', async () => {
        const statusClient = rpc.machine.mockResolvedValue({
            protocolVersion: 1,
            snapshot: snapshot({ sessionId: 'session_1', generatedAt: 4_000 }),
        });
        const broadKey = { machineId: 'machine_1', sessionId: 'session_1', serverId: 'server_1' };

        const unsub = subscribeLocalServicePublicPreviewStore(broadKey, () => {});
        await flushMicrotasks();
        expect(statusClient).toHaveBeenCalledTimes(1);

        publishLocalServicePublicPreviewSnapshot({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            serverId: 'server_1',
        }, snapshot({
            sessionId: 'session_1',
            previewId: 'preview_1',
            generatedAt: 5_000,
        }));
        await flushMicrotasks();

        expect(statusClient).toHaveBeenCalledTimes(2);
        expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(broadKey))).toEqual([exposure]);

        unsub();
    });

    it('invalidation re-fetches for a live public-preview key only', async () => {
        const statusClient = rpc.machine.mockResolvedValue({
            protocolVersion: 1,
            snapshot: snapshot({ sessionId: 'session_1' }),
        });
        const key = { machineId: 'machine_1', sessionId: 'session_1' };

        invalidateLocalServicePublicPreviewStore(key);
        expect(statusClient).not.toHaveBeenCalled();

        const unsub = subscribeLocalServicePublicPreviewStore(key, () => {});
        await flushMicrotasks();
        expect(statusClient).toHaveBeenCalledTimes(1);

        invalidateLocalServicePublicPreviewStore(key);
        await flushMicrotasks();
        expect(statusClient).toHaveBeenCalledTimes(2);
        expect(selectLocalServicePublicPreviewRows(getLocalServicePublicPreviewState(key))).toEqual([exposure]);

        unsub();
    });

    it('does not re-fetch the public-preview status on a wall clock while subscribed', async () => {
        const statusClient = rpc.machine.mockResolvedValue({
            protocolVersion: 1,
            snapshot: snapshot({ sessionId: 'session_1' }),
        });
        const key = { machineId: 'machine_1', sessionId: 'session_1', serverId: 'server_1' };

        await expectNoWallClockPolling({
            subscribe: () => subscribeLocalServicePublicPreviewStore(key, () => {}),
            fetchSpy: statusClient,
        });
    });

    it('registers Home connection demand only when serverId is present and skips dead unscoped subscriptions', async () => {
        const homeAccountChange = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { subscribeLocalServicePublicPreviewChanges } = await import('./changes');
        const subscribeSpy = vi.spyOn(homeAccountChange, 'subscribeHomeAccountChange');
        try {
            const releaseUnscoped = subscribeLocalServicePublicPreviewChanges({ machineId: 'machine_1' }, () => {});
            try {
                expect(subscribeSpy).not.toHaveBeenCalled();
            } finally {
                releaseUnscoped();
            }

            const releaseScoped = subscribeLocalServicePublicPreviewChanges({ machineId: 'machine_1', serverId: 'preview-demand-home' }, () => {});
            try {
                expect(subscribeSpy).toHaveBeenCalledTimes(1);
                expect(homeAccountChange.getHomeAccountChangeDemandedServerIds()).toContain('preview-demand-home');
            } finally {
                releaseScoped();
            }
            expect(homeAccountChange.getHomeAccountChangeDemandedServerIds()).not.toContain('preview-demand-home');
        } finally {
            subscribeSpy.mockRestore();
        }
    });
});
