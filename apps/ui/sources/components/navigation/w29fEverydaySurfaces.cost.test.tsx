import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/settings/machines/m1' }).module;
});

vi.mock('@/components/navigation/ConnectionStatusControl', () => ({
    ConnectionStatusControl: (props: { renderTrigger: (state: unknown) => React.ReactNode }) =>
        React.createElement(React.Fragment, null, props.renderTrigger({
            open: false,
            activate: () => {},
            accessibilityLabel: 'Connected',
            homeLabel: 'Home',
            accountService: { kind: 'none' },
            statusDot: { tone: 'connected' },
        })),
}));

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: () => React.createElement('Avatar'),
}));

vi.mock('@/components/ui/overlays/DeferredAnchoredTooltip', () => ({
    DeferredAnchoredTooltip: () => null,
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: () => null,
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: () => null,
    ICON_SIZE: { sm: 16, md: 20, lg: 24 },
}));

const counters = vi.hoisted(() => ({ inboxWorkRowRenders: 0 }));

vi.mock('@/components/inbox/InboxWorkRow', () => ({
    InboxWorkRow: (props: { title: string }) => {
        counters.inboxWorkRowRenders += 1;
        return React.createElement('InboxWorkRow', { title: props.title });
    },
}));

vi.mock('@/components/inbox/InboxRowMenu', () => ({
    InboxDismissRowMenu: () => null,
}));

vi.mock('@/components/inbox/InboxRelativeTime', () => ({
    InboxRelativeTime: () => null,
}));

vi.mock('@/components/machines/machinePageTabIntent', () => ({
    beginMachinePageTabIntent: () => {},
}));

vi.mock('@/sync/engine/machines/useMachinePoolProjections', () => ({
    useMachinePoolProjections: () => [],
}));

const { getStorage } = await import('@/sync/domains/state/storageStore');
const { AppRailAccount } = await import('./shell/appRail/AppRailAccount');
const { PhoneAccountAvatarButton } = await import('./shell/PhoneAccountAvatarButton');
const { useHomeGreeting } = await import('@/components/hub/header/homeGreeting');
const { MachineVitalsNoticeInboxRow } = await import('@/components/inbox/cards/MachineVitalsNoticeInboxRow');
const { useWorkerDestinationLabel } = await import('@/components/projects/workers/useWorkerDestinationLabel');
const { useBackupVaultCheckoutEmailOffer } = await import('@/components/settings/plans/useBackupVaultCheckoutEmailOffer');

function makeMachine(id: string, name: string, activeAt: number): Machine {
    return {
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: activeAt,
        active: true,
        activeAt,
        metadata: {
            host: `${name}.local`,
            displayName: name,
            platform: 'darwin',
            happyCliVersion: '0.3.0',
            happyHomeDir: '/Users/dev/.happier',
            homeDir: '/Users/dev',
        },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
    };
}

describe('W29-F Everyday surfaces cost contracts', () => {
    const initialState = getStorage().getInitialState();

    beforeEach(() => {
        getStorage().setState(initialState, true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        getStorage().setState(initialState, true);
    });

    it('registers zero unscoped store subscriptions on always-mounted AppRailAccount, PhoneAccountAvatarButton, and HomeGreeting', async () => {
        const store = getStorage();
        const subscribeSpy = vi.spyOn(store, 'subscribe');

        let greetingRenders = 0;
        const GreetingProbe = React.memo(function GreetingProbe() {
            greetingRenders += 1;
            const text = useHomeGreeting();
            return React.createElement('Greeting', { text });
        });

        await renderScreen(
            <>
                <AppRailAccount />
                <PhoneAccountAvatarButton />
                <GreetingProbe />
            </>,
        );

        const unscopedCalls = subscribeSpy.mock.calls.filter(([, filter]) => filter === undefined);
        expect(unscopedCalls.length).toBe(0);

        // Emit 15 unrelated profile field updates (timestamp); HomeGreeting must not re-render.
        const rendersAfterMount = greetingRenders;
        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                store.setState((prev) => ({
                    ...prev,
                    profile: { ...prev.profile, timestamp: i + 1 },
                }));
            }
        });
        expect(greetingRenders).toBe(rendersAfterMount);
    });

    it('causes zero re-renders on MachineVitalsNoticeInboxRow and useWorkerDestinationLabel across 20 machine heartbeats', async () => {
        const store = getStorage();
        store.setState((prev) => ({
            ...prev,
            machines: { m1: makeMachine('m1', 'Studio Mac', 1000) },
        }));

        let labelRenders = 0;
        let lastLabel = '';
        const WorkerLabelProbe = React.memo(function WorkerLabelProbe() {
            labelRenders += 1;
            const res = useWorkerDestinationLabel(
                '',
                { kind: 'workers', destination: { kind: 'machine', machineId: 'm1' } },
                'm1',
            );
            lastLabel = res.name ?? '';
            return React.createElement('Label', { name: res.name });
        });

        const vitalsNotice = {
            v: 1,
            kind: 'memory_pressure',
            phase: 'raised',
            machineId: 'm1',
            at: 1000,
            evidence: { level: 'warning' },
        };
        const vitalsEntry = {
            artifact: { id: 'notice-1' },
            header: { status: 'open', notice: vitalsNotice },
            notice: vitalsNotice,
        } as never;
        const noopNav = () => {};
        const noopDismiss = async () => {};

        const VitalsWrapper = React.memo(function VitalsWrapper() {
            return (
                <MachineVitalsNoticeInboxRow
                    entry={vitalsEntry}
                    notice={vitalsNotice as never}
                    navigate={noopNav}
                    onDismiss={noopDismiss}
                    onSetReminder={noopDismiss}
                />
            );
        });

        const screen = await renderScreen(
            <>
                <WorkerLabelProbe />
                <VitalsWrapper />
            </>,
        );
        expect(lastLabel).toBe('Studio Mac');

        const baseLabelRenders = labelRenders;
        const baseVitalsRenders = counters.inboxWorkRowRenders;

        await act(async () => {
            for (let i = 1; i <= 20; i += 1) {
                store.setState((prev) => ({
                    ...prev,
                    machines: { m1: makeMachine('m1', 'Studio Mac', 1000 + i * 20_000) },
                }));
            }
        });
        expect(labelRenders).toBe(baseLabelRenders);
        expect(counters.inboxWorkRowRenders).toBe(baseVitalsRenders);
        expect(screen.root.findAllByType('InboxWorkRow' as never).length).toBe(1);

        // Real display-name change still propagates immediately.
        await act(async () => {
            store.setState((prev) => ({
                ...prev,
                machines: { m1: makeMachine('m1', 'Studio Mac Pro', 999_999) },
            }));
        });
        expect(lastLabel).toBe('Studio Mac Pro');
    });

    it('registers zero unscoped store subscriptions on useBackupVaultCheckoutEmailOffer (Settings)', async () => {
        const store = getStorage();
        const subscribeSpy = vi.spyOn(store, 'subscribe');

        let offerRenders = 0;
        const OfferProbe = React.memo(function OfferProbe() {
            offerRenders += 1;
            useBackupVaultCheckoutEmailOffer(undefined);
            return React.createElement('OfferProbe');
        });

        await renderScreen(<OfferProbe />);

        const unscopedCalls = subscribeSpy.mock.calls.filter(([, filter]) => filter === undefined);
        expect(unscopedCalls.length).toBe(0);

        const baseRenders = offerRenders;
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                store.setState((prev) => ({
                    ...prev,
                    profile: { ...prev.profile, timestamp: i + 1 },
                }));
            }
        });
        expect(offerRenders).toBe(baseRenders);
    });
});
