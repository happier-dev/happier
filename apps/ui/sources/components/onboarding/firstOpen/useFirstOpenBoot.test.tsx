/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { onboardingAuthHistoryState, onboardingHistoryState, readOpeningSeenAt, recordOpeningSeen } from '@/sync/domains/state/onboardingUiState';

import { resolveFirstOpen } from './resolveFirstOpen';
import { useFirstOpenBoot } from './useFirstOpenBoot';

const loads = vi.hoisted(() => ({ host: 0, scene: 0, holdHost: Promise.resolve() }));
// Observe the loader boundary while still evaluating and returning the real exports.
vi.mock('./FirstOpenHost', async importOriginal => {
    loads.host++;
    await loads.holdHost;
    return importOriginal();
});
vi.mock('./FirstOpenScene', async importOriginal => {
    loads.scene++;
    return importOriginal();
});

it('loads neither opening module on a rejected desktop candidate or a later launch', async () => {
    replacePersistentUiStateForTest(onboardingHistoryState, {});
    replacePersistentUiStateForTest(onboardingAuthHistoryState, {});
    setReducedMotionPreferenceOverride(false);
    try {
        const segments = ['(app)', 'index'];
        async function launch(accountRestored: boolean, desktopCandidate?: 'overlay') {
            function Boot() {
                const { admitOpening } = useFirstOpenBoot();
                React.useEffect(() => admitOpening(resolveFirstOpen({ accountRestored, desktopCandidate, segments }), desktopCandidate), [admitOpening]);
                return <View testID="destination" />;
            }
            const screen = await renderScreen(<Boot />);
            expect(screen.findByTestId('destination')).toBeTruthy();
            await vi.dynamicImportSettled();
            await screen.unmount();
            return { host: loads.host, scene: loads.scene };
        }
        const rejected = await launch(true, 'overlay');
        recordOpeningSeen(1000);
        const later = await launch(false);
        expect({ rejected, later }).toEqual({ rejected: { host: 0, scene: 0 }, later: { host: 0, scene: 0 } });
    } finally {
        standardCleanup();
        setReducedMotionPreferenceOverride(null);
    }
});

it('keeps the normal first layout when the admitted host module arrives after boot', async () => {
    replacePersistentUiStateForTest(onboardingHistoryState, {});
    let finishImport: () => void = () => {};
    loads.holdHost = new Promise<void>(resolve => { finishImport = resolve; });
    const firstLayout = { nativeEvent: { layout: { x: 0, y: 0, width: 450, height: 550 } } };
    let finishBoot = () => {};
    function Boot() {
        const { admitOpening, finishPreparingHost, Host, opening } = useFirstOpenBoot();
        React.useEffect(() => admitOpening('overlay-eligible'), [admitOpening]);
        finishBoot = finishPreparingHost;
        return <View testID={Host ? 'opening' : 'destination'} onLayout={opening?.recordLayout} />;
    }
    try {
        const screen = await renderScreen(<Boot />);
        await vi.waitFor(() => expect(loads.host).toBe(1));
        await act(async () => finishBoot());
        expect(screen.findByTestId('destination')).toBeTruthy();
        expect(screen.findByTestId('opening')).toBeNull();

        await act(async () => {
            finishImport();
            await vi.dynamicImportSettled();
        });
        expect(screen.findByTestId('opening')).toBeNull();
        await act(async () => screen.findByTestId('destination')?.props.onLayout?.(firstLayout));
        expect(readOpeningSeenAt()).toEqual(expect.any(Number));
        await screen.unmount();
    } finally {
        standardCleanup();
        finishImport();
    }
});
