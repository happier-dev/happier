import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const deviceState = vi.hoisted(() => ({ type: 'phone' as 'phone' | 'tablet' }));

vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: {} }).module,
    Redirect: (props: { href: string }) => React.createElement('Redirect', props),
}));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => deviceState.type,
}));
vi.mock('@/components/navigation/ConnectionStatusControl', () => ({
    ConnectionStatusControl: () => React.createElement('ConnectionStatusControl'),
}));

const { AccountAndHomesScreen } = await import('./AccountAndHomesScreen');

describe('AccountAndHomesScreen', () => {
    it('keeps the Account & Homes menu page on a phone', async () => {
        deviceState.type = 'phone';
        const screen = await renderScreen(<AccountAndHomesScreen />);
        expect(screen.findAllByType('ConnectionStatusControl' as never)).toHaveLength(1);
        expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);
    });

    it('opens the Homes page that Manage Homes opens in a wide window, instead of the stretched phone menu', async () => {
        deviceState.type = 'tablet';
        const screen = await renderScreen(<AccountAndHomesScreen />);
        expect(screen.findAllByType('Redirect' as never).map((node) => node.props.href)).toEqual(['/settings/server']);
        expect(screen.findAllByType('ConnectionStatusControl' as never)).toHaveLength(0);
    });
});
