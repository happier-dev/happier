import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { UsageMeterRow as PresentationUsageMeterRow } from '@happier-dev/plugin-ui/presentation';
import { UsageMeterRow, UsageMeterStack } from './UsageMeterRow';

const NOW = Date.UTC(2026, 8, 30, 10, 40);
const MIN = 60_000;

function texts(screen: Awaited<ReturnType<typeof renderScreen>>): string {
    return screen.getTextContent();
}

describe('UsageMeterRow (lab csvc MT, the one meter)', () => {
    it('schedules one visible pace expiry even without a reset countdown', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        try {
            const pace = { evenPaceRemainingFraction: 0.5, projectedRemainingFraction: 0,
                depletesAtMs: NOW + 15 * MIN, freshUntilMs: NOW + 30 * MIN };
            const screen = await renderScreen(<UsageMeterStack>
                <UsageMeterRow testID="monthly" label="Monthly" remainingPct={20} resetsAt={null}
                    resetText="Monthly" tone="neutral" pace={pace} />
                <UsageMeterRow testID="weekly" label="Weekly" remainingPct={20} resetsAt={NOW + 60 * MIN}
                    resetText="Weekly" tone="neutral" pace={pace} />
            </UsageMeterStack>);
            expect(screen.findHostByTestId('monthly:bar-even-pace')).toBeTruthy();
            expect(screen.findHostByTestId('weekly:bar-even-pace')).toBeTruthy();
            expect(vi.getTimerCount()).toBe(1);
            await act(async () => { vi.advanceTimersByTime(30 * MIN); });
            expect(screen.findHostByTestId('monthly:bar-even-pace')).toBeFalsy();
            expect(screen.findHostByTestId('weekly:bar-even-pace')).toBeFalsy();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('shares one wake for visible live deadlines and stops after they pass', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        try {
            const row = (label: string, resetsAt: number | null) =>
                <UsageMeterRow label={label} remainingPct={42} resetsAt={resetsAt} tone="neutral" />;
            const screen = await renderScreen(<UsageMeterStack>
                {row('5-hour', NOW + 2_000)}
                {row('Weekly', NOW + 2_000)}
                {row('No deadline', null)}
            </UsageMeterStack>);
            expect(texts(screen)).toContain('in 2 s');
            expect(vi.getTimerCount()).toBe(1);
            await act(async () => { vi.advanceTimersByTime(1_000); });
            expect(texts(screen)).toContain('in 1 s');
            await act(async () => { vi.advanceTimersByTime(1_000); });
            expect(texts(screen)).toContain('left now');
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(texts(screen)).toContain('Outdated');
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('lines a stack up as one table: every name takes the widest name, so each bar starts on one x (owner 11-01)', async () => {
        const screen = await renderScreen(
            <UsageMeterStack>
                <UsageMeterRow label="Weekly" remainingPct={87} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} size="card" />
                <UsageMeterRow label="Weekly (all models)" remainingPct={87} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} size="card" />
            </UsageMeterStack>,
        );
        const name = (label: string) => screen.root.findAll((node) => typeof node.type === 'string'
            && node.props.children === label && typeof node.props.onLayout === 'function')[0]!;
        // The name's column: the nearest box around the name that holds a minimum width.
        const columnWidth = (label: string) => {
            for (let node = name(label).parent; node; node = node.parent) {
                const style = [node.props.style].flat(Infinity).reduce((all: Record<string, unknown>, part) => ({ ...all, ...(part ?? {}) }), {});
                if (typeof style.minWidth === 'number' && style.minWidth > 0) return style.minWidth;
            }
            return undefined;
        };
        act(() => name('Weekly').props.onLayout({ nativeEvent: { layout: { width: 44, height: 16, x: 0, y: 0 } } }));
        act(() => name('Weekly (all models)').props.onLayout({ nativeEvent: { layout: { width: 121.4, height: 16, x: 0, y: 0 } } }));
        expect(columnWidth('Weekly')).toBe(122);
        expect(columnWidth('Weekly (all models)')).toBe(122);
    });

    it('drops the redundant clock time when a wide meter is measured in a narrow pane', async () => {
        const screen = await renderScreen(<UsageMeterRow testID="meter" label="5-hour" remainingPct={42} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} size="wide" />);
        const at = new Date(NOW + 135 * MIN).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        act(() => screen.findHostByTestId('meter')?.props.onLayout?.({ nativeEvent: { layout: { width: 320, height: 20, x: 0, y: 0 } } }));
        expect(texts(screen)).toContain('in 2h 15m');
        expect(texts(screen)).not.toContain(`· ${at}`);
    });
    it('says when the window comes back as a countdown, and adds the clock time only on wide surfaces', async () => {
        const row = await renderScreen(
            <UsageMeterRow testID="default-meter" label="5-hour" remainingPct={42} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} />,
        );
        act(() => row.findHostByTestId('default-meter')?.props.onLayout?.({ nativeEvent: { layout: { width: 320, height: 20, x: 0, y: 0 } } }));
        expect(texts(row)).toContain('5-hour');
        expect(texts(row)).toContain('42% left');
        expect(texts(row)).toContain('in 2h 15m');

        const card = await renderScreen(
            <UsageMeterRow testID="card-meter" label="Weekly · Sonnet" remainingPct={42} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} size="card" />,
        );
        act(() => card.findHostByTestId('card-meter')?.props.onLayout?.({ nativeEvent: { layout: { width: 280, height: 20, x: 0, y: 0 } } }));
        expect(texts(card)).toContain('Weekly · Sonnet');
        expect(texts(card)).toContain('42% left');

        const wide = await renderScreen(
            <UsageMeterRow label="5-hour" remainingPct={42} resetsAt={NOW + 135 * MIN} tone="neutral" now={NOW} size="wide" />,
        );
        const at = new Date(NOW + 135 * MIN).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        expect(texts(wide)).toContain(`in 2h 15m · ${at}`);
    });

    it('says a reset that has already passed as the bare word, never "in Outdated"', async () => {
        const row = await renderScreen(
            <UsageMeterRow label="5-hour" remainingPct={100} resetsAt={NOW - 5 * MIN} tone="neutral" now={NOW} />,
        );
        expect(texts(row)).toContain('Outdated');
        expect(texts(row)).not.toMatch(/\bin Outdated/);
        const pool = await renderScreen(
            <UsageMeterRow label="5-hour" remainingPct={100} resetsAt={NOW - 5 * MIN} tone="neutral" now={NOW} resetPrefix="next" />,
        );
        expect(texts(pool)).not.toMatch(/\bin Outdated/);
    });

    it('reads a pool aggregate as the next reset, and lets a window without a countdown name its period', async () => {
        const pool = await renderScreen(
            <UsageMeterRow label="5-hour" remainingPct={48} resetsAt={NOW + 23 * MIN} tone="neutral" now={NOW} resetPrefix="next" />,
        );
        expect(texts(pool)).toContain('next in 23m');

        const monthly = await renderScreen(
            <UsageMeterRow label="Extra usage" remainingPct={76} resetsAt={null} tone="neutral" now={NOW} resetText="monthly" />,
        );
        expect(texts(monthly)).toContain('monthly');
    });

    it('says when a used-up window came without a reset time, and only then', async () => {
        const usedUp = await renderScreen(
            <UsageMeterRow label="Weekly" remainingPct={0} resetsAt={null} tone="danger" now={NOW} />,
        );
        expect(texts(usedUp)).toContain(t('usage.board.plans.resetNotGiven'));
        for (const row of [
            <UsageMeterRow label="Weekly" remainingPct={0} resetsAt={NOW + 23 * MIN} tone="danger" now={NOW} />,
            <UsageMeterRow label="Weekly" remainingPct={0} resetsAt={null} resetText="monthly" tone="danger" now={NOW} />,
            <UsageMeterRow label="Weekly" remainingPct={40} resetsAt={null} tone="neutral" now={NOW} />,
        ]) expect(texts(await renderScreen(row))).not.toContain(t('usage.board.plans.resetNotGiven'));
    });

    it('preserves a useful reset when the percentage is unavailable', async () => {
        const row = await renderScreen(
            <UsageMeterRow testID="reset-only" label="Weekly" remainingPct={null} resetsAt={NOW + MIN} tone="neutral" now={NOW} />,
        );
        expect(texts(row)).toContain('Unavailable');
        expect(texts(row)).toContain('in 1m');
        expect(row.findHostByTestId('reset-only')?.props.accessibilityLabel).toContain('in 1m');
    });

    it('keeps the row for a window the provider did not report, and marks an estimate', async () => {
        const unknown = await renderScreen(
            <UsageMeterRow label="Weekly · Sonnet" remainingPct={null} resetsAt={null} tone="neutral" now={NOW} />,
        );
        expect(texts(unknown)).toContain('Unavailable');

        const estimated = await renderScreen(
            <UsageMeterRow label="5-hour" remainingPct={58} resetsAt={NOW + 70 * MIN} tone="neutral" now={NOW} estimated />,
        );
        expect(texts(estimated)).toContain('~58% left');
    });

    it('marks even pace and what this pace leaves at the reset, and says both to assistive technology', async () => {
        const row = await renderScreen(
            <UsageMeterRow testID="paced" label="Weekly" remainingPct={36} resetsAt={NOW + 3 * 24 * 60 * MIN} tone="neutral" now={NOW}
                pace={{ evenPaceRemainingFraction: 3 / 7, projectedRemainingFraction: 0.03 }} />,
        );
        const label = String(row.findHostByTestId('paced')?.props.accessibilityLabel);
        expect(label).toContain('43%');
        expect(label).toContain('3%');
        expect(row.findHostByTestId('paced:bar-even-pace')).toBeTruthy();
        expect(row.findHostByTestId('paced:bar-projected-fill')).toBeTruthy();
        // Without pace facts the bar draws no tick and no projection of its own.
        const plain = await renderScreen(<UsageMeterRow testID="plain" label="Weekly" remainingPct={36} resetsAt={null} tone="neutral" now={NOW} />);
        expect(plain.findHostByTestId('plain:bar-even-pace')).toBeFalsy();
    });
    it('shows the depletion forecast only while its witnessed window is current', async () => {
        const resetsAt = NOW + 60 * MIN;
        const pace = { evenPaceRemainingFraction: 0.5, projectedRemainingFraction: 0,
            depletesAtMs: NOW + 15 * MIN, freshUntilMs: NOW + 30 * MIN };
        const row = (testID: string, now: number, depletesAtMs: number | null) => (
            <UsageMeterRow key={testID} testID={testID} label={testID} remainingPct={20} resetsAt={resetsAt}
                tone="neutral" now={now} pace={{ ...pace, depletesAtMs }} />
        );
        const screen = await renderScreen(<UsageMeterStack>
            {row('over-pace', NOW, pace.depletesAtMs)}
            {row('on-pace', NOW, null)}
            {row('stale-pace', NOW + 31 * MIN, pace.depletesAtMs)}
        </UsageMeterStack>);
        expect(screen.findHostByTestId('over-pace:bar-even-pace')).toBeTruthy();
        expect(screen.findHostByTestId('on-pace:bar-even-pace')).toBeTruthy();
        expect(screen.findHostByTestId('stale-pace:bar-even-pace')).toBeFalsy();
        expect(screen.findByTestId('over-pace:depletion')).toBeTruthy();
        expect(texts(screen)).toContain('45m before reset');
        expect(screen.findByTestId('on-pace:depletion')).toBeFalsy();
        expect(screen.findByTestId('stale-pace:depletion')).toBeFalsy();
    });
    it('says a run-out in the verdict column where a list keeps one row anatomy (D308-3)', async () => {
        const pace = { evenPaceRemainingFraction: 0.5, projectedRemainingFraction: 0,
            depletesAtMs: NOW + 15 * MIN, freshUntilMs: NOW + 30 * MIN };
        const screen = await renderScreen(<UsageMeterStack>
            <UsageMeterRow testID="runs-out" label="Weekly" remainingPct={20} resetsAt={NOW + 60 * MIN} tone="neutral" now={NOW}
                hideRemaining resetText="" depletion="column" pace={pace} />
            <UsageMeterRow testID="lands" label="Four-hour" remainingPct={60} resetsAt={NOW + 60 * MIN} tone="neutral" now={NOW}
                hideRemaining resetText="~52% left at reset" depletion="column" pace={{ ...pace, depletesAtMs: null, projectedRemainingFraction: 0.52 }} />
        </UsageMeterStack>);
        // The verdict is the row's reset-column text, as its neighbour's "~52% left at reset" is: no line under the bar.
        expect(screen.findByTestId('runs-out:depletion')).toBeFalsy();
        const rows = screen.findAllByType(PresentationUsageMeterRow);
        expect(rows[0]!.props.resetText).toContain('runs out');
        expect(rows[0]!.props.resetTone).toBe('warning');
        expect(rows[1]!.props.resetText).toBe('~52% left at reset');
        expect(rows[1]!.props.resetTone).toBeUndefined();
    });
    it('shows a reported amount in place of a percentage, and draws no bar for an amount without a cap', async () => {
        const spent = await renderScreen(<UsageMeterRow testID="spent" label="Today" remainingPct={null} amount="$1.25" resetsAt={null} tone="neutral" now={NOW} />);
        expect(texts(spent)).toContain('$1.25');
        expect(texts(spent)).not.toContain('Unavailable');
        expect(spent.findHostByTestId('spent:bar')).toBeFalsy();
        expect(spent.findHostByTestId('spent')?.props.accessibilityLabel).toBe('Today, $1.25');
        // An unknown amount reads unknown, never as an empty (exhausted-looking) bar.
        const unknown = await renderScreen(<UsageMeterRow testID="unknown" label="Allowance" remainingPct={null} amount={null} resetsAt={null} tone="neutral" now={NOW} />);
        expect(texts(unknown)).toContain('Unavailable');
        expect(unknown.findHostByTestId('unknown:bar')).toBeFalsy();
        // A capped amount keeps the bar the provider's own cap gives it.
        const capped = await renderScreen(<UsageMeterRow testID="capped" label="Allowance" remainingPct={70} amount="$7.00 of $10.00 left" resetsAt={null} tone="neutral" now={NOW} />);
        expect(texts(capped)).toContain('$7.00 of $10.00 left');
        expect(texts(capped)).not.toContain('70% left');
        expect(capped.findHostByTestId('capped:bar')).toBeTruthy();
    });
});
