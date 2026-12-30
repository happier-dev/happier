// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred, renderScreen } from '@/dev/testkit';

import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from './SurfaceFreshnessLine';

const accessibility = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios', announce: vi.fn() }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const base = await createReactNativeWebMock({ View: 'View' });
    return { ...base,
        AccessibilityInfo: { ...base.AccessibilityInfo, announceForAccessibility: accessibility.announce },
        Platform: { ...base.Platform, get OS() { return accessibility.os; } },
    };
});

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
    return typeof style === 'object' && style !== null ? style as Record<string, unknown> : {};
}

describe('SurfaceFreshnessLine content', () => {
    it('speaks incomplete and failed readings once each on iOS', async () => {
        accessibility.os = 'ios';
        accessibility.announce.mockClear();
        const screen = await renderScreen(<SurfaceFreshnessLine reason="Reading usage" busy />);
        try {
            expect(accessibility.announce).not.toHaveBeenCalled();
            await screen.update(<SurfaceFreshnessLine reason="Usage is incomplete" />);
            await screen.update(<SurfaceFreshnessLine reason="Could not refresh usage" />);
            await screen.update(<SurfaceFreshnessLine reason="Could not refresh usage" action={{ label: 'Retry', onPress: () => {} }} />);
            await screen.update(<SurfaceFreshnessLine asOf={Date.UTC(2026, 0, 1, 10, 42)} reason="Could not refresh usage" />);
            expect(accessibility.announce.mock.calls).toEqual([['Usage is incomplete'], ['Could not refresh usage']]);
        } finally {
            await screen.unmount();
            accessibility.os = 'web';
        }
    });

    it('announces one Machine outage and one localized retry while both surfaces keep their consequences', async () => {
        const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
        const previousLanguage = getPreferredLanguage();
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        const retry = vi.fn();
        const outage = { name: 'studio', retry };
        const page = { machineUnreachable: outage };
        const terminal = { machineUnreachable: { ...outage, announced: true } };
        try {
            const screen = await renderScreen(<>
                <SurfaceFreshnessLine testID="project-outage" reason="" {...page} />
                <SurfaceFreshnessLine testID="terminal-outage" reason="Die Befehle laufen weiter." {...terminal} />
            </>);
            try {
                const reason = t('projects.checkouts.outOfReach', { machine: outage.name });
                const label = t('common.retry');
                expect(screen.findByTestId('project-outage-text')?.props.children).toBe(reason);
                expect(screen.findByTestId('terminal-outage-text')?.props.children).toBe('Die Befehle laufen weiter.');
                expect(screen.findByTestId('project-outage-action')?.props.accessibilityLabel).toBe(label);
                expect(screen.findByTestId('terminal-outage-action')).toBeNull();
                await screen.pressByTestIdAsync('project-outage-action');
                expect(retry).toHaveBeenCalledOnce();
            } finally {
                await screen.unmount();
            }
        } finally {
            setPreferredLanguageFromSettings(previousLanguage);
        }
    });

    it('keeps content honest: as of when, why, and one retry', async () => {
        const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
        const retry = vi.fn();
        const asOf = Date.now() - 60_000;
        const screen = await renderScreen(
            <SurfaceFreshnessLine
                testID="fresh"
                asOf={asOf}
                reason="devbox isn’t answering"
                action={{ label: 'Retry', onPress: retry }}
            />,
        );
        expect(screen.getTextContent()).toContain(`As of ${formatAsOfTime(asOf)}`);
        expect(screen.getTextContent()).toContain('devbox isn’t answering');
        await act(async () => {
            screen.pressByTestId('fresh-action');
        });
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('never cuts its reason short beside two recoveries, with or without a time', async () => {
        const reason = 'Input delivery is uncertain. Copy your input and check the terminal before sending it again.';
        for (const asOf of [undefined, Date.now() - 60_000]) {
            const screen = await renderScreen(
                <SurfaceFreshnessLine testID="uncertain" tone="warning" reason={reason} {...(asOf ? { asOf } : {})}
                    actions={[{ label: 'Copy', onPress: () => {} }, { label: 'Discard', onPress: () => {} }]} />,
            );
            const clamped = screen.root.findAll((node) => typeof node.props.numberOfLines === 'number'
                && JSON.stringify(node.props.children ?? '').includes('uncertain'));
            expect(clamped).toHaveLength(0);
            expect(screen.getTextContent()).toContain(reason);
            await screen.unmount();
        }
    });

    it('moves two recoveries below the words on a cold phone and after resize, and keeps one inline', async () => {
        let width = 390;
        const getWindow = vi.spyOn(Dimensions, 'get').mockImplementation(() => ({ width, height: 844, scale: 2, fontScale: 1 }));
        const listeners = new Set<() => void>();
        const subscribe = Dimensions.addEventListener.bind(Dimensions);
        const events = vi.spyOn(Dimensions, 'addEventListener').mockImplementation((event, listener) => {
            const notify = () => listener({ window: Dimensions.get('window'), screen: Dimensions.get('screen') });
            listeners.add(notify);
            const subscription = subscribe(event, listener);
            const remove = subscription.remove.bind(subscription);
            subscription.remove = () => {
                listeners.delete(notify);
                remove();
            };
            return subscription;
        });
        const actions = [{ label: 'Copy', onPress: vi.fn() }, { label: 'Discard', onPress: vi.fn() }];
        const screen = await renderScreen(<>
            <SurfaceFreshnessLine testID="two" reason="Save your changes" actions={actions} />
            <SurfaceFreshnessLine testID="one" reason="Read failed" action={actions[0]} />
        </>);
        const actionTakesWholeRow = (id: string) => {
            const line = screen.findHostByTestId(id)!;
            const children = line.findAll(node => typeof node.type === 'string' && node.parent === line);
            const actionRow = children.at(-1)!;
            expect(actionRow.findAll(node => node.props.testID === id + '-action').length).toBeGreaterThan(0);
            return flattenStyle(actionRow.props.style).flexBasis === '100%';
        };
        const resize = async (next: number) => {
            width = next;
            await act(async () => { listeners.forEach(listener => listener()); });
        };
        try {
            expect(actionTakesWholeRow('two')).toBe(true);
            expect(actionTakesWholeRow('one')).toBe(false);
            await resize(1440);
            expect(actionTakesWholeRow('two')).toBe(false);
            await resize(390);
            expect(actionTakesWholeRow('two')).toBe(true);
            expect(actionTakesWholeRow('one')).toBe(false);
        } finally {
            await screen.unmount();
            events.mockRestore();
            getWindow.mockRestore();
        }
    });

    it('shows a working ring on the line while it reconnects', async () => {
        const screen = await renderScreen(<SurfaceFreshnessLine testID="fresh" reason="Reconnecting to MacBook Pro…" busy />);
        expect(screen.findByTestId('fresh-spinner')).not.toBeNull();
    });
});

describe('SurfaceFreshnessLine recovery', () => {
    it('keeps Retry keyboard-visible and prevents reentry while its async action is pending', async () => {
        const deferred = createDeferred<void>();
        const retry = vi.fn(() => deferred.promise);
        const screen = await renderScreen(<SurfaceFreshnessLine testID="stale" reason="Refresh failed" action={{ label: 'Retry', onPress: retry }} />);
        const action = screen.findByTestId('stale-action')!;
        const target = { matches: (selector: string) => selector === ':focus-visible' };
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await act(async () => { action.props.onFocus({ target }); });
        expect(flattenStyle(screen.findByTestId('stale-action')!.props.style({ pressed: false })).outlineStyle).toBeUndefined();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { action.props.onFocus({ target }); });
        expect(flattenStyle(screen.findByTestId('stale-action')!.props.style({ pressed: false })))
            .toMatchObject({ outlineStyle: 'solid', outlineWidth: 2 });
        let pending: unknown;
        await act(async () => {
            pending = action.props.onPress();
            action.props.onPress();
        });
        expect(retry).toHaveBeenCalledOnce();
        expect(screen.findByTestId('stale-action')!.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
        await act(async () => { deferred.resolve(); await pending; });
        expect(screen.findByTestId('stale-action')!.props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    });
});

describe('SurfaceFreshnessLine placement', () => {
    it('is an inset rounded box under a pane header (never a full-bleed band), and a plain line on a sheet that already draws the surface', async () => {
        const strip = await renderScreen(<SurfaceFreshnessLine testID="line" reason="Still reading" />);
        const box = flattenStyle(strip.findByTestId('line')!.props.style);
        expect(box.backgroundColor).not.toBe('transparent');
        expect(box.borderWidth).toBeGreaterThan(0);
        expect(box.borderRadius).toBeGreaterThan(0);
        expect(box.marginHorizontal).toBeGreaterThan(0);

        const onSheet = await renderScreen(
            <SurfaceFreshnessOnSheetProvider><SurfaceFreshnessLine testID="line" reason="Still reading" /></SurfaceFreshnessOnSheetProvider>,
        );
        const style = flattenStyle(onSheet.findByTestId('line')!.props.style);
        expect(style.backgroundColor).toBe('transparent');
        expect(style.borderWidth ?? 0).toBe(0);
        expect(style.marginHorizontal ?? 0).toBe(0);
        expect(style.paddingLeft).toBe(0);
    });
});


describe('SurfaceFreshnessLine with its recovery after the sentence', () => {
    it('keeps the whole sentence, wrapping instead of cutting it, and its recovery in one run with it', async () => {
        const reason = 'Uses your choices from 12 December';
        const onPress = vi.fn();
        const screen = await renderScreen(<SurfaceFreshnessLine testID="line" actionPlacement="after" reason={reason}
            action={{ label: 'Update', onPress, testID: 'line-update' }} />);
        const text = screen.findByTestId('line-text')!;
        expect(text.props.numberOfLines).toBeUndefined();
        const run = screen.root.findAll(node => typeof node.type === 'string' && flattenStyle(node.props.style).flexWrap === 'wrap'
            && node.props.testID !== 'line' && node.findAll(child => child.props?.testID === 'line-text').length > 0
            && node.findAll(child => child.props?.testID === 'line-update').length > 0);
        expect(run.length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('line-update');
        expect(onPress).toHaveBeenCalledTimes(1);
    });
});

describe('SurfaceFreshnessLine inline', () => {
    it('reads as a header facts line: no strip, no block height, its Retry right after the words with reach in its hit area (R139)', async () => {
        const screen = await renderScreen(<SurfaceFreshnessLine testID="line" presentation="inline" asOf={Date.now()}
            reason="Pull requests and branches aren't available right now." action={{ label: 'Retry', onPress: () => {}, testID: 'line-retry' }} />);
        const style = flattenStyle(screen.findByTestId('line')!.props.style);
        expect(style.backgroundColor).toBe('transparent');
        expect(style.minHeight ?? 0).toBe(0);
        expect(style.paddingTop ?? style.paddingVertical ?? 0).toBe(0);
        const retry = screen.findByTestId('line-retry')!;
        // Drawn at the words' height; the finger reaches past it through the hit area (SurfaceFreshnessLine.touch.test).
        expect(flattenStyle(retry.props.style({ pressed: false, focused: false })).minHeight ?? 0).toBe(0);
    });
});

describe('SurfaceFreshnessLine inline one line', () => {
    it('keeps a page header\'s facts line one line tall whatever the reason, the whole sentence still spoken (R139, D23)', async () => {
        const reason = 'Still reading pull requests and branches, activity, plans and quotas';
        const screen = await renderScreen(<SurfaceFreshnessLine testID="line" presentation="inline" asOf={Date.now()} reason={reason} busy />);
        const text = screen.findByTestId('line-text')!;
        // One text run, clamped to a line: a reason that grows or shrinks while reads land never re-flows the header.
        expect(text.props.numberOfLines).toBe(1);
        // Its glyph, words and recovery share that one row: nothing wraps beneath (native measured the sentence at its
        // full width and stacked glyph / words / Retry on three lines).
        expect(flattenStyle(screen.findByTestId('line')!.props.style).flexWrap ?? 'nowrap').toBe('nowrap');
        const spoken = screen.root.findAll(node => typeof node.props?.accessibilityLabel === 'string'
            && node.props.accessibilityLabel.includes(reason));
        expect(spoken.length).toBeGreaterThan(0);
    });
});

describe('SurfaceFreshnessLine chip', () => {
    it('is an inline status (no strip) whose steady, checking and behind states share the line\'s recovery', async () => {
        const live = await renderScreen(<SurfaceFreshnessLine testID="chip" presentation="chip" signal="live" lead="Sampled while you look" reason="Live" />);
        const liveStyle = flattenStyle(live.findByTestId('chip')!.props.style);
        expect(liveStyle.backgroundColor).toBe('transparent');
        expect(liveStyle.borderTopWidth ?? 0).toBe(0);
        expect(liveStyle.paddingLeft).toBe(0);
        expect(live.findByTestId('chip-signal')).not.toBeNull();
        expect(live.findByTestId('chip-lead')).not.toBeNull();
        expect(live.findByTestId('chip-spinner')).toBeNull();

        const checking = await renderScreen(<SurfaceFreshnessLine testID="chip" presentation="chip" busy asOf={Date.now()} reason="Checking…" />);
        expect(checking.findByTestId('chip')!.props['aria-busy']).toBe(true);
        expect(checking.findByTestId('chip-spinner')).not.toBeNull();
        expect(checking.findByTestId('chip-signal')).toBeNull();

        const deferred = createDeferred<void>();
        const retry = vi.fn(() => deferred.promise);
        const behind = await renderScreen(
            <SurfaceFreshnessLine testID="chip" presentation="chip" asOf={Date.now()} reason="" action={{ label: 'Retry', onPress: retry, testID: 'chip-retry' }} />,
        );
        const action = behind.findByTestId('chip-retry')!;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { action.props.onFocus({ target: { matches: (selector: string) => selector === ':focus-visible' } }); });
        expect(flattenStyle(behind.findByTestId('chip-retry')!.props.style({ pressed: false })))
            .toMatchObject({ outlineStyle: 'solid', outlineWidth: 2 });
        await act(async () => { action.props.onPress(); action.props.onPress(); });
        expect(retry).toHaveBeenCalledOnce();
        await act(async () => { deferred.resolve(); });
    });
});
