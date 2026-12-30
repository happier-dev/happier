import * as React from 'react';
import { Dimensions } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

import { publishPresentationNotice, readPresentationNotice, retirePresentationNotice } from './presentationNotices';
import { PresentationNoticeHost } from './PresentationNoticeHost';
import { SessionCockpitChromeRegistryProvider, useReportSessionCockpitComposerChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
    retirePresentationNotice();
    standardCleanup();
});

describe('PresentationNoticeHost', () => {
    it('starts the addressed repository only when the person presses its ready notice', async () => {
        const run = vi.fn();
        publishPresentationNotice({ key: 'repo-ready', message: 'Example is ready', severity: 'info',
            action: { label: 'Start on Example', run } });
        const screen = await renderScreen(<PresentationNoticeHost />);
        expect(run).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('current-session-presentation-notice-action');
        expect(run).toHaveBeenCalledOnce();
        expect(readPresentationNotice()).toBeNull();
    });

    it('offers to open what was just made beside undoing it, and either one ends the notice', async () => {
        const undo = vi.fn();
        const open = vi.fn();
        const notice = { key: 'made', message: 'Made a task', severity: 'info',
            undo: { label: 'Undo', run: undo }, action: { label: 'Open', run: open } } as const;
        publishPresentationNotice(notice);
        const screen = await renderScreen(<PresentationNoticeHost />);
        await screen.pressByTestIdAsync('current-session-presentation-notice-action');
        expect([undo.mock.calls.length, open.mock.calls.length]).toEqual([0, 1]);
        expect(readPresentationNotice()).toBeNull();
        await React.act(async () => { publishPresentationNotice({ ...notice, key: 'made-again' }); });
        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        expect([undo.mock.calls.length, open.mock.calls.length]).toEqual([1, 1]);
        expect(readPresentationNotice()).toBeNull();
    });

    it('keeps a sticky inverse until exact retirement or replacement, then resumes transient expiry', async () => {
        vi.useFakeTimers();
        try {
            publishPresentationNotice({ key: 'sticky', message: 'Version replaced', severity: 'info', sticky: true,
                undo: { label: 'Undo', run: () => {} } });
            await renderScreen(<PresentationNoticeHost />);
            await React.act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
            expect(readPresentationNotice()?.key).toBe('sticky');
            await React.act(async () => {
                publishPresentationNotice({ key: 'newer', message: 'Saved', severity: 'info' });
                retirePresentationNotice('sticky');
            });
            expect(readPresentationNotice()?.key).toBe('newer');
            await React.act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
            expect(readPresentationNotice()).toBeNull();
        } finally { vi.useRealTimers(); }
    });

    it('shows independent transient messages together and expires them on their own lifetimes', async () => {
        const screen = await renderScreen(<PresentationNoticeHost />);
        vi.useFakeTimers();
        try {
            await React.act(async () => {
                publishPresentationNotice({ key: 'first', message: 'Saved the first change', severity: 'info' });
            });
            await React.act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            await React.act(async () => {
                publishPresentationNotice({ key: 'second', message: 'The second change failed', severity: 'error' });
            });
            expect(screen.findAllByTestId('current-session-presentation-notice')).toHaveLength(2);

            await React.act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
            expect(screen.findAllByTestId('current-session-presentation-notice')).toHaveLength(1);
            expect(screen.getTextContent()).toContain('The second change failed');

            await React.act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(screen.findAllByTestId('current-session-presentation-notice')).toHaveLength(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('retains the action until both keyboard focus and pointer hover leave', async () => {
        vi.useFakeTimers();
        try {
            publishPresentationNotice({ key: 'saved', message: 'Saved', severity: 'info',
                undo: { label: 'Undo', run: () => {} } });
            const screen = await renderScreen(<PresentationNoticeHost />);
            const control = screen.findAllByTestId('current-session-presentation-notice-undo')
                .find(node => typeof node.props.onHoverIn === 'function' && typeof node.props.onFocus === 'function');
            if (!control) throw new Error('Expected the notice action to receive focus and hover events');

            await React.act(async () => { control.props.onFocus({}); });
            await React.act(async () => { control.props.onHoverIn({}); });
            await React.act(async () => { control.props.onHoverOut(); });
            await React.act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
            expect(readPresentationNotice()?.key).toBe('saved');

            // Taking something back stays offered for longer than a plain notice stands.
            await React.act(async () => { control.props.onBlur(); });
            await React.act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
            expect(readPresentationNotice()?.key).toBe('saved');
            await React.act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(readPresentationNotice()).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('stays out of the way of touches while its one control stays reachable', async () => {
        const run = vi.fn();
        publishPresentationNotice({
            key: 'notice-undo',
            message: 'Added to Companion',
            severity: 'info',
            undo: { label: 'Undo', run },
        });

        const screen = await renderScreen(<PresentationNoticeHost />);

        // Empty space beside the card must pass touches through to whatever the
        // app is showing, while the card's own control stays hit-testable. The
        // overlay owner picks the channel per platform — the React Native prop
        // on native, the style cascade on web — so read whichever it used. A
        // plain `none` on either channel would take Undo out of hit testing.
        const host = screen.findByTestId('current-session-presentation-notice');
        expect(host?.props.pointerEvents ?? flattenTestStyle(host?.props.style).pointerEvents)
            .toBe('box-none');
        expect(screen.findByTestId('current-session-presentation-notice-undo')?.props.accessibilityLabel)
            .toBe('Undo');

        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        expect(run).toHaveBeenCalledOnce();
        // A used Undo retires its notice instead of lingering for the timeout.
        expect(screen.findByTestId('current-session-presentation-notice')).toBeNull();
    });

    it('lets a sticky notice be dismissed without running its inverse, and gives a transient notice no dismiss', async () => {
        const run = vi.fn();
        publishPresentationNotice({ key: 'set-aside', message: 'Your edits were set aside', severity: 'info', sticky: true,
            undo: { label: 'Undo', run } });
        const screen = await renderScreen(<PresentationNoticeHost />);
        await screen.pressByTestIdAsync('current-session-presentation-notice-dismiss');
        expect(run).not.toHaveBeenCalled();
        expect(readPresentationNotice()).toBeNull();
        await React.act(async () => { publishPresentationNotice({ key: 'saved', message: 'Saved', severity: 'info' }); });
        expect(screen.findByTestId('current-session-presentation-notice-dismiss')).toBeNull();
    });

    it.each([
        { card: 'stands on the bottom edge', bottomGap: 12, cleared: true },
        { card: 'was moved up, away from the notice', bottomGap: 500, cleared: false },
    ])('keeps off a docked New session card that $card', async ({ bottomGap, cleared }) => {
        const height = 160;
        const y = Dimensions.get('window').height - bottomGap - height;
        function DockedCard() {
            const report = useReportSessionCockpitComposerChromeHeight(true);
            React.useEffect(() => { report(0, 0, 0, { x: 200, y, width: 700, height, centred: false }); }, [report]);
            return null;
        }
        publishPresentationNotice({ key: 'first-use', message: 'Runs on another Machine', severity: 'info', sticky: true });
        const screen = await renderScreen(<SessionCockpitChromeRegistryProvider><DockedCard /><PresentationNoticeHost /></SessionCockpitChromeRegistryProvider>);
        const { bottom } = flattenTestStyle(screen.findByTestId('presentation-notice-stack')?.props.style);
        if (cleared) expect(bottom).toBeGreaterThan(bottomGap + height);
        else expect(bottom).toBeLessThan(bottomGap);
    });
});
