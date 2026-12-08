import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HappierChevron } from '@happier-dev/plugin-ui/presentation';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { lightTheme } from '@/theme';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Popover positioning is a window/DOM boundary; render popover content inline.
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { PolicyValueSelect } = await import('./PolicyValueSelect');
const { describeReminderLeadTime } = await import('@/components/settings/machines/managed/MachineDefaultsView');

afterEach(standardCleanup);

async function flushScheduledFrame(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
    });
}

describe('PolicyValueSelect', () => {
    it('renders the open policy menu on a solid opaque theme surface instead of translucent glass', async () => {
        const screen = await renderScreen(
            <PolicyValueSelect
                testID="policy-reminder"
                label="Remind me before deletion"
                value="2 days"
                choices={[
                    { id: '3600000', title: '1 hour' },
                    { id: '172800000', title: '2 days' },
                ]}
                selectedId="172800000"
                onSelect={vi.fn()}
            />,
        );

        await act(async () => {
            screen.pressByTestId('policy-reminder.trigger');
        });
        await flushScheduledFrame();

        const overlay = screen.tree.root.find(
            (node) => node.props?.themeSurface?.surface === 'menu' && node.props?.surfaceChrome === 'theme',
        );
        expect(overlay.props.solidSurface).toBe(true);
        const surface = overlay.find(
            (node) => node.props?.surfaceGroup === 'floating' && node.props?.themeSurface?.surface === 'menu',
        );
        expect(surface.props.enabled).toBe(false);
        expect(surface.props.solidColor).toBe(lightTheme.colors.edge.floatingFill);
    });

    it('keeps the trigger chevron direction synchronized with open, select, and disabled transitions', async () => {
        const onSelect = vi.fn();
        const renderProps = (disabled = false) => (
            <PolicyValueSelect
                testID="policy-sync"
                label="Remind me before deletion"
                value="2 days"
                choices={[
                    { id: '3600000', title: '1 hour' },
                    { id: '172800000', title: '2 days' },
                ]}
                selectedId="172800000"
                onSelect={onSelect}
                disabled={disabled}
            />
        );
        const screen = await renderScreen(renderProps(false));

        const chevronDirection = () => screen.tree.root.findByType(HappierChevron).props.direction;
        const triggerExpanded = () => screen.findByTestId('policy-sync.trigger')!.props.accessibilityState?.expanded;

        expect(chevronDirection()).toBe('down');
        expect(triggerExpanded()).toBe(false);

        await act(async () => {
            screen.pressByTestId('policy-sync.trigger');
        });
        await flushScheduledFrame();
        expect(chevronDirection()).toBe('up');
        expect(triggerExpanded()).toBe(true);

        await act(async () => {
            screen.pressByTestId('policy-sync:3600000');
        });
        await flushScheduledFrame();
        expect(onSelect).toHaveBeenCalledWith('3600000');
        expect(chevronDirection()).toBe('down');
        expect(triggerExpanded()).toBe(false);

        await act(async () => {
            screen.pressByTestId('policy-sync.trigger');
        });
        await flushScheduledFrame();
        expect(chevronDirection()).toBe('up');
        expect(triggerExpanded()).toBe(true);

        await act(async () => {
            screen.tree.update(renderProps(true));
        });
        expect(chevronDirection()).toBe('down');
        expect(triggerExpanded()).toBe(false);
    });

    it('expands deletion reminder duration labels consistently ("1 hour", "1 day", "2 days", "7 days")', () => {
        expect(describeReminderLeadTime(0)).toBe('At deletion time');
        expect(describeReminderLeadTime(3_600_000)).toBe('1 hour');
        expect(describeReminderLeadTime(86_400_000)).toBe('1 day');
        expect(describeReminderLeadTime(172_800_000)).toBe('2 days');
        expect(describeReminderLeadTime(604_800_000)).toBe('7 days');
    });
});
