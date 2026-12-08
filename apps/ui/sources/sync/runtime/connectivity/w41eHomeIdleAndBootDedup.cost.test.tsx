import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    peekServerReachabilityState,
    resetServerReachabilitySupervisors,
    startServerReachabilitySupervisor,
    subscribeServerReachabilityState,
    type ServerReachabilityLease,
} from './serverReachabilitySupervisorPool';
import { createEndpointReadinessProbe } from './createEndpointReadinessProbe';
import { probeIrohHomeTunnelOrigin } from '@/sync/runtime/nativeIrohTunnels/probe';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
    }),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);

afterEach(async () => {
    await standardCleanup();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
    await resetServerReachabilitySupervisors();
    vi.restoreAllMocks();
});

describe('W41-E cold-boot dedup and idle root-observer cost contracts', () => {
    it('hands off the verified carrier readiness lease so cold boot issues 1 /v1/auth/ping instead of 2', async () => {
        const serverUrl = 'https://w41e-boot.example.test';
        const serverIdentityId = 'srv_w41e_boot';
        const token = 'w41e-boot-token';
        const features = createRootLayoutFeaturesResponse();
        const featuresBody = {
            ...features,
            capabilities: {
                ...features.capabilities,
                serverIdentity: { serverIdentityId },
            },
        };
        const pingUrls: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return Response.json(featuresBody);
            }
            if (url.endsWith('/v1/auth/ping')) {
                pingUrls.push(url);
                return Response.json({ ok: true });
            }
            throw new Error(`Unexpected request: ${url}`);
        });

        let handoffLease: ServerReachabilityLease | null = null;
        const probeResult = await probeIrohHomeTunnelOrigin(
            serverUrl,
            {
                remoteHostId: serverIdentityId,
                homeServerIdentityId: serverIdentityId,
                canonicalServerUrl: serverUrl,
                verification: { kind: 'authenticated', token },
            },
            {
                onReadyLease: (lease) => {
                    handoffLease = lease;
                },
            },
        );
        expect(probeResult).toEqual({ ok: true });
        expect(pingUrls).toHaveLength(1);
        expect(handoffLease).not.toBeNull();
        expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online');

        // Immediately afterwards, apiSocket attaches to the same (serverUrl, token) supervisor.
        const unsubscribe = subscribeServerReachabilityState(serverUrl, () => {}, token);
        try {
            await startServerReachabilitySupervisor({
                serverUrl,
                token,
                runtimeOrigin: serverUrl,
                homeCarrier: null,
            });
            expect(pingUrls).toHaveLength(1);
            await handoffLease!.release();
            expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online');
        } finally {
            unsubscribe();
        }
    });

    it('still releases and evicts the reachability supervisor immediately when createEndpointReadinessProbe has no handoff consumer', async () => {
        const serverUrl = 'https://w41e-ephemeral.example.test';
        const token = 'w41e-ephemeral-token';
        setRuntimeFetch(async () => Response.json({ ok: true }));

        const probe = createEndpointReadinessProbe({
            endpoint: serverUrl,
            token,
            purpose: 'home_carrier_admission',
        });
        await expect(probe()).resolves.toMatchObject({ status: 'ready' });
        await vi.waitFor(() => {
            expect(peekServerReachabilityState(serverUrl, token)).toBeNull();
        });
    });

    it('keeps ThemeTryBarHost and ThemeProfileRuntimeSync inert at idle (0 ThemeTryBar renders and 0 parent-cascade renders)', async () => {
        const { ThemeTryBarHost } = await import('@/theme/ThemeTryBarHost');
        const { ThemeProfileRuntimeSync } = await import('@/theme/ThemeProfileRuntimeSync');
        const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
        const { getBuiltInThemeProfileDocument } = await import('@/theme/profiles/builtInThemeProfiles');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const previousScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: { serverId: 'srv_w41e_theme', accountId: 'acct_w41e_theme' } });

        const owner = getThemeTryOnOwner();
        const readPresentationSpy = vi.spyOn(owner, 'readGlobalPresentation');

        let tick!: React.Dispatch<React.SetStateAction<number>>;
        function RootParent() {
            const [count, setCount] = React.useState(0);
            tick = setCount;
            return (
                <React.Fragment key="root">
                    <span data-count={count} />
                    <ThemeTryBarHost />
                    <ThemeProfileRuntimeSync enabled={false} />
                </React.Fragment>
            );
        }

        const screen = await renderScreen(<RootParent />);
        try {
            expect(screen.findAllByTestId('theme.tryBar')).toHaveLength(0);
            expect((ThemeTryBarHost as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
            expect((ThemeProfileRuntimeSync as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));

            const readsAfterMount = readPresentationSpy.mock.calls.length;
            // Parent re-renders at idle must NOT re-render ThemeTryBarHost or mount ThemeTryBar.
            await act(async () => { tick(1); });
            await act(async () => { tick(2); });
            await act(async () => { tick(3); });
            expect(readPresentationSpy.mock.calls.length).toBe(readsAfterMount);
            expect(screen.findAllByTestId('theme.tryBar')).toHaveLength(0);

            // Starting a real preview still mounts ThemeTryBar cleanly, and reverting restores idle cleanly.
            const doc = getBuiltInThemeProfileDocument('premiumDark');
            expect(doc).not.toBeNull();
            let receipt!: ReturnType<typeof owner.begin>;
            await act(async () => {
                receipt = owner.begin({
                    document: doc!,
                    selection: { kind: 'built-in', presetId: 'premiumDark' },
                    mode: 'dark',
                    origin: { kind: 'editor' },
                });
            });
            expect(screen.findAllByTestId('theme.tryBar').length).toBeGreaterThan(0);
            await act(async () => {
                owner.revert(receipt.previewRef);
            });
        } finally {
            await screen.unmount();
            storage.setState({ settingsScope: previousScope });
        }
    });
});
