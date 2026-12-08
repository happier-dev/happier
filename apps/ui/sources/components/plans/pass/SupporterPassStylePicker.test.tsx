import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute:
        (await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary')).createFrontDoorActionExecuteForVitest(original) };
});
vi.mock('@/components/qr', () => ({ QRCode: () => null }));

describe('SupporterPassStylePicker', () => {
    afterEach(() => {
        standardCleanup();
        resetServerFeaturesClientForTests();
    });
    it('offers the seven pass arts in a dark or light finish, starts on dark glyphs, and keeps both picks on this device', async () => {
        await loadSyncSingletonForTests();
        primeServerFeaturesSnapshot({
            serverId: getActiveServerSnapshot().serverId,
            snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } }) },
        });
        const { SupporterPassStylePicker } = await import('./SupporterPassStylePicker');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(
            <AuthProvider initialCredentials={null}><SupporterPassStylePicker /></AuthProvider>,
        );
        const radios = () => screen.root.findAll((node) => node.props.accessibilityRole === 'radio' && typeof node.props.onPress === 'function');
        const options = () => radios().filter((node) => typeof node.type === 'string' && String(node.props.testID).startsWith('supporter-pass-style:'));
        const finishes = () => radios().filter((node) => String(node.props.testID).startsWith('supporter-pass-finish:'));
        const selectedFinish = () => [...new Set(finishes().filter((node) => node.props.accessibilityState?.checked).map((node) => node.props.testID))];

        // Dark is the default finish whatever the app theme.
        expect(selectedFinish()).toEqual(['supporter-pass-finish:dark']);
        await screen.pressByTestIdAsync('supporter-pass-finish:light');
        await vi.waitFor(() => expect(storage.getState().localSettings.supporterPassFinish).toBe('light'));
        expect(selectedFinish()).toEqual(['supporter-pass-finish:light']);

        expect(options().map((node) => node.props.testID)).toEqual([
            'supporter-pass-style:glyph-number',
            'supporter-pass-style:glyph-sunrise',
            'supporter-pass-style:smile-planet',
            'supporter-pass-style:dawn-halftone',
            'supporter-pass-style:holo-foil',
            'supporter-pass-style:star-chart',
            'supporter-pass-style:embossed-number',
        ]);
        const selected = () => options().filter((node) => node.props.accessibilityState?.selected).map((node) => node.props.testID);
        expect(selected()).toEqual(['supporter-pass-style:glyph-number']);

        await screen.pressByTestIdAsync('supporter-pass-style:holo-foil');
        await vi.waitFor(() => expect(storage.getState().localSettings.supporterPassStyle).toBe('holo-foil'));
        expect(selected()).toEqual(['supporter-pass-style:holo-foil']);
    });
});
