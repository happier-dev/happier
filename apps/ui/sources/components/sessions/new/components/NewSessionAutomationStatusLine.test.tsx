import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { lightTheme } from '@/theme';
import { Icon } from '@/components/ui/icons/Icon';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { NewSessionAutomationStatusLine } from './NewSessionAutomationStatusLine';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({ theme: (await import('@/theme')).lightTheme }));

describe('New session automation status', () => {
    it('announces a failed automation in the danger colour and retries it', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<NewSessionAutomationStatusLine status={{ kind: 'failed', message: 'Could not save it' }} onRetry={retry} />);
        const line = screen.findByTestId('new-session-automation-status')!;
        expect(line.props.accessibilityRole).toBe('alert');
        expect(screen.getTextContent()).toContain('Could not save it');
        // The warning glyph leads the line.
        expect(line.findAllByType(Icon)[0]!.props.color).toBe(lightTheme.colors.state.danger.foreground);
        await screen.pressByTestIdAsync('new-session-automation-retry');
        expect(retry).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });

    it('offers the Machine picker before Create when there is no Machine', async () => {
        const choose = vi.fn();
        const screen = await renderScreen(<NewSessionAutomationStatusLine status={{ kind: 'needs', missing: 'placement_required' }}
            onRetry={vi.fn()} onChoosePlacement={choose} />);
        expect(screen.findByTestId('new-session-automation-status')!.props.accessibilityRole).not.toBe('alert');
        expect(screen.findByTestId('new-session-automation-retry')).toBeNull();
        await screen.pressByTestIdAsync('new-session-automation-choose-machine');
        expect(choose).toHaveBeenCalledWith('machine');
        await screen.unmount();
    });

    it('leads to the preset that must allow cloud runs', async () => {
        const open = vi.fn();
        const screen = await renderScreen(<NewSessionAutomationStatusLine status={{ kind: 'needs', missing: 'cloud_runs_required' }}
            onChoosePlacement={vi.fn()} onOpenPreset={open} />);
        expect(screen.findByTestId('new-session-automation-choose-machine')).toBeNull();
        await screen.pressByTestIdAsync('new-session-automation-open-preset');
        expect(open).toHaveBeenCalledOnce();
        await screen.unmount();
    });
});
