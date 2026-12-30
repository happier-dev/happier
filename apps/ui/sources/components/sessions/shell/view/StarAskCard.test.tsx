import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

// Reanimated runs on the native UI thread; the testkit engine settles each timing at once.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
});

const STAR = { kind: 'star', count: 2304, login: 'ada' } as const;

function textOf(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string): string {
    const node = screen.root.findAll((candidate) => candidate.props.testID === testID)[0]!;
    const parts: string[] = [];
    const walk = (value: unknown): void => {
        if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object' && 'children' in value) walk((value as { children: unknown }).children);
    };
    walk(node.findAll((candidate) => typeof candidate.type === 'string').map((host) => host.children));
    return parts.join(' ');
}

describe('StarAskCard', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('carries the star count inside the Star button, stars on press and closes from the ×', async () => {
        const { StarAskCard } = await import('./StarAskCard');
        const primary = vi.fn();
        const dismiss = vi.fn();
        const screen = await renderScreen(
            <StarAskCard presentation={STAR} state="ready" primary={primary} dismiss={dismiss} onThanksFinished={vi.fn()} />,
        );

        expect(textOf(screen, 'session-supporter-ask-star')).toContain('2,304');
        await act(async () => {
            screen.pressByTestId('session-supporter-ask-star');
        });
        expect(primary).toHaveBeenCalledTimes(1);

        await act(async () => {
            screen.pressByTestId('session-supporter-ask-close');
        });
        expect(dismiss).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['web', 'supporterAsk.openGithub'],
        ['pending', 'supporterAsk.starring'],
    ] as const)('announces the visible Star action in the %s state', async (state, label) => {
        const { StarAskCard } = await import('./StarAskCard');
        const { t } = await import('@/text');
        const screen = await renderScreen(
            <StarAskCard presentation={STAR} state={state} primary={vi.fn()} dismiss={vi.fn()} onThanksFinished={vi.fn()} />,
        );
        expect(screen.findHostByTestId('session-supporter-ask-star')?.props.accessibilityLabel).toContain(t(label));
    });

    it.each([
        ['star', STAR],
        ['supporter prompt', { kind: 'supporter_prompt' }],
    ] as const)('offers Not now beside the ask on the %s card, closing it like the ×', async (_name, presentation) => {
        const { StarAskCard } = await import('./StarAskCard');
        const dismiss = vi.fn();
        const screen = await renderScreen(
            <StarAskCard presentation={presentation} state="ready" primary={vi.fn()} dismiss={dismiss} onThanksFinished={vi.fn()} />,
        );

        await act(async () => {
            screen.pressByTestId('session-supporter-ask-not-now');
        });
        expect(dismiss).toHaveBeenCalledTimes(1);
    });

    it('turns the button into the thanks with the count one higher, then leaves', async () => {
        vi.useFakeTimers();
        const { StarAskCard } = await import('./StarAskCard');
        const onThanksFinished = vi.fn();
        const screen = await renderScreen(
            <StarAskCard presentation={STAR} state="done" primary={vi.fn()} dismiss={vi.fn()} onThanksFinished={onThanksFinished} />,
        );

        expect(screen.root.findAll((node) => node.props.testID === 'session-supporter-ask-star')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'session-supporter-ask-close')).toHaveLength(0);
        expect(textOf(screen, 'session-supporter-ask-thanks')).toContain('2,305');
        expect(onThanksFinished).not.toHaveBeenCalled();

        await act(async () => {
            vi.advanceTimersByTime(3_000);
        });
        expect(onThanksFinished).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['gh', 'supporterAsk.starringAs'],
        ['github', 'supporterAsk.starringAsConnected'],
    ] as const)('names where the GitHub account comes from (%s)', async (source, key) => {
        const { StarAskCard } = await import('./StarAskCard');
        const { t } = await import('@/text');
        const screen = await renderScreen(
            <StarAskCard presentation={{ ...STAR, source }} state="ready" primary={vi.fn()} dismiss={vi.fn()} onThanksFinished={vi.fn()} />,
        );
        expect(textOf(screen, 'session-supporter-ask-account')).toBe(t(key, { login: 'ada' }));
    });
});
