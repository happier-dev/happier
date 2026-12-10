import { FeaturesResponseSchema, type FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { observeMachinePresenceForTest, publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import { setActiveServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { invalidateCachedTransferRoutesForServer } from '@/sync/domains/transfers/runtime/transferRouteCache';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

const homes = createHomeGovernanceHarness();

export const TRANSFER_ENDPOINT = { endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test'] };

export function transferFeatures(overrides: Partial<FeaturesResponse['features']['machines']> = {}): FeaturesResponse {
    return FeaturesResponseSchema.parse({ features: { machines: {
        enabled: true,
        transfer: { enabled: true, directPeer: { enabled: true }, serverRouted: { enabled: false } },
        peerMediation: { enabled: true },
        ...overrides,
    } }, capabilities: { machines: { transfer: { serverRouted: { maxBytes: 128 } } } } });
}

export function transferMachine(overrides: Partial<Machine> = {}): Machine {
    return createMachineFixture({
        kind: 'persistent', revokedAt: null, activeAt: Date.now(),
        operationProtocolCapabilities: { finiteTransferRpc: { protocolVersions: [1] }, irohMachineEndpoint: { protocolVersions: [1], ...TRANSFER_ENDPOINT } },
        operationProtocolCapabilitiesRevision: 1,
        daemonState: MachinePublishedDaemonStateV1Schema.parse({ status: 'running', transfer: {
            supported: { import: true, export: true },
            listenerClasses: {
                // Iroh finite transfers require the daemon's declared loopback
                // application, even while its lazy listener is inactive.
                loopback_http: { enabled: true, configured: true, active: false },
                tailscale_serve_https: { enabled: false, configured: false, active: false },
            },
            lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
        } }),
        ...overrides,
    });
}

/** Real server/store/projection owners; callers substitute only host and transport boundaries. */
export async function resetTransferFixture(): Promise<void> {
    await homes.reset();
    clearMachineRequestReachabilityForTest();
    resetServerFeaturesClientForTests();
    for (const serverId of ['server-1', 'server-a', 'server-b', 'server-explicit']) {
        // A profile's id is derived from its host, so `https://server-1` is the profile `server-1` that the
        // sessions, machine lists and active selection below name. (A stable identity must be `srv_…`, so
        // it cannot stand in for these ids.)
        // Reachability resolves the exact Home's real credential Account, not
        // the display-only profileScope seeded below.
        await homes.addHome({ name: serverId, serverUrl: `https://${serverId}`, accountId: 'alice', active: false });
        invalidateCachedTransferRoutesForServer({ serverId });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: transferFeatures() } });
    }
    await setActiveServer({ serverId: 'server-1' });
    storage.setState({
        sessions: {}, machines: {}, machineListByServerId: {}, machineListStatusByServerId: {}, sessionListRowsByServerId: {},
        ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {}, sessionListIndexByServerId: {},
        profileScope: { serverId: 'server-1', accountId: 'alice' },
    });
}

export async function disposeTransferFixture(): Promise<void> {
    standardCleanup();
    clearMachineRequestReachabilityForTest();
    await homes.reset();
    resetRuntimeFetch();
}

export function installTransferProjection(input: Readonly<{
    serverId?: string;
    accountId?: string;
    sessionId?: string;
    session?: Session | null;
    machine?: Machine | null;
    globalMachine?: Machine | null;
    features?: FeaturesResponse;
}> = {}): void {
    const serverId = input.serverId ?? 'server-1';
    const accountId = input.accountId ?? 'alice';
    const sessionId = input.sessionId ?? input.session?.id ?? 's1';
    const machine = input.machine === undefined ? transferMachine() : input.machine;
    const session = input.session === undefined
        ? createSessionFixture({ id: sessionId, serverId, active: true, metadata: { machineId: machine?.id ?? 'machine-1', path: '/repo', host: 'tester.local' } })
        : input.session;
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: input.features ?? transferFeatures() } });
    if (machine) publishMachineActivityForTest([machine]);
    storage.setState((state) => ({
        sessions: session ? { [sessionId]: session } : {},
        machines: input.globalMachine ? { [input.globalMachine.id]: input.globalMachine } : machine ? { [machine.id]: machine } : {},
        machineListByServerId: { ...state.machineListByServerId, [serverId]: machine ? [machine] : null },
        // A settled Home inventory wins over the active display-map fallback.
        machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
        profileScope: { serverId, accountId },
    }));
    observeMachinePresenceForTest({ serverId, accountId }, machine ? [machine.id] : []);
}
