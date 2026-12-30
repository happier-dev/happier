import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import {
    clearCachedMachineDoctorSnapshot,
    readCachedMachineDoctorSnapshot,
    writeCachedMachineDoctorSnapshot,
} from './machineDoctorSnapshotCache';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createMachineDiagnosticsFixture } from '@/dev/testkit/fixtures/machineFixtures';

const machineCollectBugReportDiagnosticsMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(machineCollectBugReportDiagnosticsMock);
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
// Collect the real operations graph once, outside timed cache/RPC contracts.
await import('./readMachineDoctorSnapshot');

describe('machine doctor snapshot helpers', () => {
    let srv1Id: string;

    beforeEach(async () => {
        await homes.reset();
        machineCollectBugReportDiagnosticsMock.mockReset();
        srv1Id = await homes.addHome({
            name: 'Doctor Home 1',
            serverUrl: 'https://srv-1.doctor.example.test',
            serverIdentityId: 'srv_1',
            accountId: 'acct_1',
            currentAccount: true,
        });
        clearCachedMachineDoctorSnapshot({ serverId: 'srv_1', machineId: 'machine_1' });
        clearCachedMachineDoctorSnapshot({ serverId: srv1Id, machineId: 'machine_1' });
        clearCachedMachineDoctorSnapshot({ serverId: 'srv_1', machineId: 'machine_2' });
        clearCachedMachineDoctorSnapshot({ serverId: 'srv_2', machineId: 'machine_1' });
    });

    afterEach(async () => {
        clearCachedMachineDoctorSnapshot({ serverId: srv1Id, machineId: 'machine_1' });
        await homes.reset();
    });

    it.each(['ignore', 'reject', 'deny', 'unbound'] as const)('handles the %s legacy Doctor scope case', async mode => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');
        const snapshot = {
            capturedAt: '2026-02-23T00:00:00.000Z',
            server: { activeServerId: 'srv_1', serverUrl: 'https://api.happier.dev',
                publicServerUrl: 'https://api.happier.dev', webappUrl: 'https://app.happier.dev' },
            accountId: null,
            settings: { activeServerId: 'srv_1', servers: [], knownAccountIds: [] },
        };
        machineCollectBugReportDiagnosticsMock.mockImplementation(async ({ method, payload }) => {
            if (method === RPC_METHODS.MACHINES_DOCTOR_SNAPSHOT) {
                if (mode === 'deny') throw Object.assign(new Error('Diagnostics request refused'), {
                    rpcErrorCode: 'filesystem_identity_custody_unavailable',
                });
                return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            if (payload.scope && mode !== 'ignore') {
                throw Object.assign(new Error('Diagnostics request refused'), {
                    rpcErrorCode: mode === 'deny' ? 'filesystem_identity_custody_unavailable' : 'invalid_parameters',
                });
            }
            return createMachineDiagnosticsFixture({ doctorSnapshot: snapshot });
        });
        if (mode === 'reject') {
            const { machineCollectLegacyDoctorDiagnostics } = await import('@/sync/ops/machines');
            await expect(machineCollectLegacyDoctorDiagnostics('machine_1', {
                serverId: srv1Id, accountId: 'acct_1', timeoutMs: 4_000,
            })).resolves.toEqual({
                status: 'ready', snapshot,
            });
            expect(machineCollectBugReportDiagnosticsMock.mock.calls.map(([request]) => request.accountId)).toEqual(['acct_1', 'acct_1']);
            expect(machineCollectBugReportDiagnosticsMock.mock.calls.map(([request]) => request.payload)).toEqual([{ scope: 'doctor' }, {}]);
            return;
        }
        const result = await fetchMachineDoctorSnapshot({ machineId: 'machine_1', serverId: srv1Id, timeoutMs: 4_000 });
        expect(result).toMatchObject(mode === 'ignore' ? { status: 'ready', snapshot } : { status: 'error' });
        expect(machineCollectBugReportDiagnosticsMock.mock.calls.map(([request]) => request.method))
            .toEqual([RPC_METHODS.MACHINES_DOCTOR_SNAPSHOT,
                ...(mode === 'deny' ? [] : [RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS])]);
    });

    it('reads cached snapshots and seeds ready state from cache', async () => {
        const {
            buildMachineDoctorSnapshotCollectionKey,
            readMachineDoctorSnapshot,
            seedMachineDoctorSnapshotState,
        } = await import('./readMachineDoctorSnapshot');

        writeCachedMachineDoctorSnapshot({
            serverId: 'srv_1',
            machineId: 'machine_1',
            cachedAt: 123,
            snapshot: {
                capturedAt: '2026-02-23T00:00:00.000Z',
                server: {
                    activeServerId: 'cloud',
                    serverUrl: 'https://api.happier.dev/',
                    publicServerUrl: 'https://api.happier.dev/',
                    webappUrl: 'https://app.happier.dev/',
                },
                accountId: 'acct_1',
                settings: {
                    activeServerId: 'cloud',
                    servers: [
                        {
                            id: 'cloud',
                            name: 'Happier Cloud',
                            serverUrl: 'https://api.happier.dev/',
                            webappUrl: 'https://app.happier.dev/',
                            createdAt: 0,
                            updatedAt: 0,
                            lastUsedAt: 0,
                        },
                    ],
                    knownAccountIds: ['acct_1'],
                },
            },
        });

        const cached = readMachineDoctorSnapshot({ serverId: 'srv_1', machineId: 'machine_1' });
        expect(cached).not.toBeNull();
        expect(cached?.cachedAt).toBe(123);
        expect(cached?.snapshot.server.serverUrl).toBe('https://api.happier.dev');

        const seeded = seedMachineDoctorSnapshotState([
            {
                key: buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_1', machineId: 'machine_1' }),
                serverId: 'srv_1',
                machineId: 'machine_1',
            },
            {
                key: buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_1', machineId: 'machine_2' }),
                serverId: 'srv_1',
                machineId: 'machine_2',
            },
        ]);
        expect(seeded).toEqual({
            [buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_1', machineId: 'machine_1' })]: {
                status: 'ready',
                cachedAt: 123,
                source: 'cache',
                snapshot: expect.objectContaining({
                    server: expect.objectContaining({
                        serverUrl: 'https://api.happier.dev',
                    }),
                }),
            },
        });
    });

    it('keeps cached snapshots distinct when the same machine id exists on multiple servers', async () => {
        const {
            buildMachineDoctorSnapshotCollectionKey,
            seedMachineDoctorSnapshotState,
        } = await import('./readMachineDoctorSnapshot');

        writeCachedMachineDoctorSnapshot({
            serverId: 'srv_1',
            machineId: 'machine_1',
            cachedAt: 123,
            snapshot: {
                capturedAt: '2026-02-23T00:00:00.000Z',
                server: {
                    activeServerId: 'srv_1',
                    serverUrl: 'https://api.happier.dev/',
                    publicServerUrl: 'https://api.happier.dev/',
                    webappUrl: 'https://app.happier.dev/',
                },
                accountId: 'acct_1',
                settings: {
                    activeServerId: 'srv_1',
                    servers: [],
                    knownAccountIds: ['acct_1'],
                },
            },
        });
        writeCachedMachineDoctorSnapshot({
            serverId: 'srv_2',
            machineId: 'machine_1',
            cachedAt: 456,
            snapshot: {
                capturedAt: '2026-02-23T00:00:00.000Z',
                server: {
                    activeServerId: 'srv_2',
                    serverUrl: 'https://api-b.happier.dev/',
                    publicServerUrl: 'https://api-b.happier.dev/',
                    webappUrl: 'https://app-b.happier.dev/',
                },
                accountId: 'acct_b',
                settings: {
                    activeServerId: 'srv_2',
                    servers: [],
                    knownAccountIds: ['acct_b'],
                },
            },
        });

        const seeded = seedMachineDoctorSnapshotState([
            {
                key: buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_1', machineId: 'machine_1' }),
                serverId: 'srv_1',
                machineId: 'machine_1',
            },
            {
                key: buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_2', machineId: 'machine_1' }),
                serverId: 'srv_2',
                machineId: 'machine_1',
            },
        ]);

        expect(seeded).toEqual({
            [buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_1', machineId: 'machine_1' })]: expect.objectContaining({
                cachedAt: 123,
                snapshot: expect.objectContaining({
                    server: expect.objectContaining({ serverUrl: 'https://api.happier.dev' }),
                }),
            }),
            [buildMachineDoctorSnapshotCollectionKey({ serverId: 'srv_2', machineId: 'machine_1' })]: expect.objectContaining({
                cachedAt: 456,
                snapshot: expect.objectContaining({
                    server: expect.objectContaining({ serverUrl: 'https://api-b.happier.dev' }),
                }),
            }),
        });
    });

    it('fetches a doctor snapshot, sanitizes it, and stores it in cache', async () => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');

        machineCollectBugReportDiagnosticsMock.mockResolvedValue({
            capturedAt: '2026-02-23T00:00:00.000Z',
            daemon: { running: true, healthy: true },
            backgroundService: null,
            doctorSnapshot: {
                capturedAt: '2026-02-23T00:00:00.000Z',
                server: {
                    activeServerId: 'cloud',
                    serverUrl: 'https://api.happier.dev/?token=secret',
                    publicServerUrl: 'https://api.happier.dev/?token=secret',
                    webappUrl: 'https://app.happier.dev/?token=secret',
                },
                accountId: 'acct_1',
                settings: {
                    activeServerId: 'cloud',
                    servers: [
                        {
                            id: 'cloud',
                            name: 'Happier Cloud',
                            serverUrl: 'https://api.happier.dev/?token=secret',
                            webappUrl: 'https://app.happier.dev/?token=secret',
                            createdAt: 0,
                            updatedAt: 0,
                            lastUsedAt: 0,
                        },
                    ],
                    knownAccountIds: ['acct_1'],
                },
            },
        });

        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(456);
        const result = await fetchMachineDoctorSnapshot({ machineId: 'machine_1', serverId: srv1Id, timeoutMs: 4_000 });
        nowSpy.mockRestore();

        expect(machineCollectBugReportDiagnosticsMock).toHaveBeenCalledTimes(1);
        expect(machineCollectBugReportDiagnosticsMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine_1',
            method: RPC_METHODS.MACHINES_DOCTOR_SNAPSHOT,
            payload: { machineId: 'machine_1', serverId: srv1Id, scope: 'doctor' },
            serverId: srv1Id,
            accountId: 'acct_1',
            signal: expect.any(AbortSignal),
        }));
        expect(result).toEqual({
            status: 'ready',
            cachedAt: 456,
            source: 'rpc',
            snapshot: expect.objectContaining({
                server: expect.objectContaining({
                    serverUrl: 'https://api.happier.dev',
                }),
            }),
        });

        const cached = readCachedMachineDoctorSnapshot({ serverId: srv1Id, machineId: 'machine_1' });
        expect(cached?.cachedAt).toBe(456);
        expect(cached?.snapshot.server.serverUrl).toBe('https://api.happier.dev');
    });

    it.each(['action', 'legacy'] as const)('reports an invalid %s Doctor snapshot and leaves cache empty', async (transport) => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');

        const invalid = {
            capturedAt: '2026-02-23T00:00:00.000Z',
            daemon: null,
            backgroundService: null,
            doctorSnapshot: { invalid: true },
        };
        if (transport === 'legacy') {
            machineCollectBugReportDiagnosticsMock.mockResolvedValueOnce({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        }
        machineCollectBugReportDiagnosticsMock.mockResolvedValueOnce(invalid);

        const result = await fetchMachineDoctorSnapshot({ machineId: 'machine_1', serverId: srv1Id, timeoutMs: 4_000 });

        expect(result).toEqual({
            status: 'error',
            detail: 'errors.invalidFormat',
        });
        expect(readCachedMachineDoctorSnapshot({ serverId: srv1Id, machineId: 'machine_1' })).toBeNull();
    });

    it('reports the Doctor read deadline when the transport is aborted', async () => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');
        machineCollectBugReportDiagnosticsMock.mockImplementation(({ signal }: { signal: AbortSignal }) =>
            new Promise((_, reject) => {
                if (signal.aborted) reject(signal.reason);
                else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }));

        await expect(fetchMachineDoctorSnapshot({ machineId: 'machine_1', serverId: srv1Id, timeoutMs: 50 }))
            .resolves.toEqual({ status: 'error', detail: 'errors.connectionTimeout' });
    });

    it('returns unavailable when diagnostics transport fails before a snapshot is returned', async () => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');

        machineCollectBugReportDiagnosticsMock.mockRejectedValue(new Error('Machine transport unavailable'));

        const result = await fetchMachineDoctorSnapshot({ machineId: 'machine_1', serverId: srv1Id, timeoutMs: 4_000 });

        expect(result).toEqual({
            status: 'error',
            detail: 'common.unavailable',
        });
        expect(readCachedMachineDoctorSnapshot({ serverId: 'srv_1', machineId: 'machine_1' })).toBeNull();
    });

    it('reuses the cached snapshot when rpc returns no usable doctor snapshot', async () => {
        const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');

        writeCachedMachineDoctorSnapshot({
            serverId: 'srv_1',
            machineId: 'machine_1',
            cachedAt: 789,
            snapshot: {
                capturedAt: '2026-02-23T00:00:00.000Z',
                server: {
                    activeServerId: 'cloud',
                    serverUrl: 'https://api.happier.dev/',
                    publicServerUrl: 'https://api.happier.dev/',
                    webappUrl: 'https://app.happier.dev/',
                },
                accountId: 'acct_1',
                settings: {
                    activeServerId: 'cloud',
                    servers: [],
                    knownAccountIds: ['acct_1'],
                },
            },
        });
        machineCollectBugReportDiagnosticsMock.mockResolvedValue(null);

        await expect(fetchMachineDoctorSnapshot({
            machineId: 'machine_1',
            serverId: 'srv_1',
            timeoutMs: 4_000,
        })).resolves.toEqual({
            status: 'ready',
            cachedAt: 789,
            source: 'cache',
            snapshot: expect.objectContaining({
                server: expect.objectContaining({
                    serverUrl: 'https://api.happier.dev',
                }),
            }),
        });
    });
});
