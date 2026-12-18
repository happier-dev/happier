import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { MachineTelemetryBadges } from './MachineTelemetryBadges';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                text: { secondary: 'gray' },
                status: { connected: 'green' },
            },
        },
    });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown>) => React.createElement('Text', props, props.children as React.ReactNode),
}));

function daemonState(sleepInhibition: Record<string, unknown>) {
    return {
        telemetryV1: {
            v: 1,
            sampledAtMs: Date.now(),
            cpuPercent: null,
            lastInteractionAtMs: null,
            sleepInhibition,
        },
    };
}

describe('MachineTelemetryBadges sleep inhibition', () => {
    it('shows the remaining minutes of an explicit keep-awake window', async () => {
        const screen = await renderScreen(React.createElement(MachineTelemetryBadges, {
            daemonState: daemonState({
                active: true,
                provider: 'caffeinate',
                startedAtMs: Date.now(),
                expiresAtMs: Date.now() + 5 * 60_000,
            }),
        }));

        expect(screen.findAll((node) => (
            String(node.type) === 'View'
            && node.props.accessibilityLabel === 'machine.notifications.telemetrySleepRemaining'
        )).length).toBeGreaterThan(0);
        expect(screen.findAll((node) => (
            String(node.type) === 'Text'
            && Array.isArray(node.props.children)
            && node.props.children.join('') === '5m'
        )).length).toBeGreaterThan(0);
    });

    it('reports an elapsed window as no guarantee while keeping inhibition active', async () => {
        const screen = await renderScreen(React.createElement(MachineTelemetryBadges, {
            daemonState: daemonState({
                active: true,
                provider: 'caffeinate',
                startedAtMs: Date.now() - 120 * 60_000,
                expiresAtMs: Date.now() - 60 * 60_000,
            }),
        }));

        expect(screen.findAll((node) => (
            String(node.type) === 'View'
            && node.props.accessibilityLabel === 'machine.notifications.telemetrySleepExpired'
        )).length).toBeGreaterThan(0);
        expect(screen.findAll((node) => (
            String(node.type) === 'View'
            && node.props.accessibilityLabel === 'machine.notifications.telemetrySleepRemaining'
        )).length).toBe(0);
    });
});
