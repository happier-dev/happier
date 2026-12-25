import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
afterEach(standardCleanup);

const { InlineTextField } = await import('./InlineTextField');

describe('InlineTextField web geometry', () => {
    it('keeps rapid title typing local while its writer republishes normalized values without update-depth warnings', async () => {
        const warnings = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            function Title() {
                const [value, setValue] = React.useState('');
                return <InlineTextField editor={{ value, placeholder: 'Name', accessibilityLabel: 'Name',
                    onChangeText: next => setValue(next.trim()), testID: 'rapid-title' }} style={{}} />;
            }
            const screen = await renderScreen(<Title />);
            const field = () => screen.findHostByTestId('rapid-title')!;
            await act(async () => field().props.onFocus());
            const title = 'Bakery launch plan r17 ';
            for (let length = 1; length <= title.length; length += 1) {
                await act(async () => field().props.onChangeText(title.slice(0, length)));
                expect(field().props.value).toBe(title.slice(0, length));
            }
            await act(async () => field().props.onBlur());
            expect(field().props.value).toBe(title.trim());
            expect(warnings.mock.calls.filter(args => args.some(value => String(value).includes('Maximum update depth')))).toHaveLength(0);
        } finally { warnings.mockRestore(); }
    });

    it('shows a value that changed elsewhere while it has focus, and types on from there', async () => {
        const written: string[] = [];
        let changeElsewhere!: (next: string) => void;
        function Title() {
            const [value, setValue] = React.useState('Weekly note');
            changeElsewhere = setValue;
            return <InlineTextField editor={{ value, placeholder: 'Name', accessibilityLabel: 'Name',
                onChangeText: next => { written.push(next); setValue(next); }, testID: 'title' }} style={{}} />;
        }
        const screen = await renderScreen(<Title />);
        const field = () => screen.findHostByTestId('title')!;
        await act(async () => field().props.onFocus());
        await act(async () => field().props.onChangeText('Weekly note A'));
        await act(async () => changeElsewhere('Monthly note'));
        expect(field().props.value).toBe('Monthly note');
        // Escape goes back to that value, not to the one it replaced.
        await act(async () => field().props.onChangeText('Monthly note B'));
        await act(async () => field().props.onKeyPress({ nativeEvent: { key: 'Escape' } }));
        expect(written.at(-1)).toBe('Monthly note');
    });

    it('uses the initial content-size event without forcing another textarea layout', async () => {
        let measurements = 0;
        const input = { style: { height: '64px' }, get scrollHeight() { measurements += 1; return 64; } };
        const screen = await renderScreen(<InlineTextField editor={{ value: 'A wrapped title', placeholder: 'Name',
            accessibilityLabel: 'Name', onChangeText: () => {}, testID: 'title' }} style={{ fontSize: 24 }} />,
        { createNodeMock: () => input });
        const field = () => screen.findHostByTestId('title')!;
        await act(async () => {
            field().props.onContentSizeChange({ nativeEvent: { contentSize: { height: 64 } } });
            field().props.onLayout?.({ nativeEvent: { layout: { width: 220 } } });
        });
        const { StyleSheet } = await import('react-native');
        expect(StyleSheet.flatten(field().props.style).height).toBe(64);
        expect(measurements).toBe(0);
    });

    it('shrinks a wrapped title when its available width increases without changing its text', async () => {
        // DOM layout is the system boundary; the real field owns its measured height.
        let scrollHeight = 64;
        const input = { style: { height: '64px' }, get scrollHeight() { return scrollHeight; }, focus: vi.fn(), blur: vi.fn() };
        const screen = await renderScreen(<InlineTextField editor={{ value: 'A long workflow name', placeholder: 'Name',
            accessibilityLabel: 'Name', onChangeText: () => {}, testID: 'title' }} style={{ fontSize: 24 }} />,
        { createNodeMock: () => input });
        const field = () => screen.findHostByTestId('title')!;
        await act(async () => field().props.onContentSizeChange({ nativeEvent: { contentSize: { height: 64 } } }));
        await act(async () => field().props.onLayout?.({ nativeEvent: { layout: { width: 220, height: 64, x: 0, y: 0 } } }));
        scrollHeight = 32;
        await act(async () => field().props.onLayout?.({ nativeEvent: { layout: { width: 500, height: 64, x: 0, y: 0 } } }));
        const { StyleSheet } = await import('react-native');
        expect(StyleSheet.flatten(field().props.style).height).toBe(32);
        expect(field().props.value).toBe('A long workflow name');
    });

    it('at rest shows a long title clamped to its resting lines, keeps the full value editable, and opens it on focus', async () => {
        const long = 'Run the shell command: sleep 1500 (wait for it to finish; do not touch any file). Then reply.';
        const screen = await renderScreen(<InlineTextField editor={{ value: long, placeholder: 'Name',
            accessibilityLabel: 'Name', onChangeText: () => {}, testID: 'title' }} style={{ fontSize: 24 }} restingLines={2} />);
        const resting = () => screen.findHostByTestId('title-resting');
        const input = screen.findHostByTestId('title')!;
        expect(resting()?.props.numberOfLines).toBe(2);
        // The field itself still carries the whole title, so a click places the caret and readers hear all of it.
        expect(screen.findHostByTestId('title')!.props.value).toBe(long);
        await act(async () => screen.findHostByTestId('title')!.props.onFocus());
        expect(resting()).toBeNull();
        expect(screen.findHostByTestId('title') === input).toBe(true);
        await act(async () => input.props.onChangeText('A renamed title '));
        expect(screen.findHostByTestId('title') === input).toBe(true);
        expect(input.props.value).toBe('A renamed title ');
        await act(async () => input.props.onBlur());
        expect(screen.findHostByTestId('title') === input).toBe(true);
        expect(resting()?.props.numberOfLines).toBe(2);
    });

    it('stays on one line while a long title is edited in a bar that holds one', async () => {
        const long = 'Run this exact shell command once, wait until it ends, then say its output';
        const screen = await renderScreen(<InlineTextField editor={{ value: long, placeholder: 'Name',
            accessibilityLabel: 'Name', onChangeText: () => {}, testID: 'title' }} style={{ fontSize: 15 }} oneLine />);
        const input = screen.findHostByTestId('title')!;
        expect(screen.findHostByTestId('title-resting')?.props.numberOfLines).toBe(1);
        expect(input.props.multiline).toBe(false);
        await act(async () => input.props.onFocus());
        // The words it covers keep its place in the bar; the field shows its own.
        expect(screen.findHostByTestId('title-resting')?.props.numberOfLines).toBe(1);
        const { StyleSheet } = await import('react-native');
        expect(StyleSheet.flatten(screen.findHostByTestId('title')!.props.style).opacity).not.toBe(0);
        expect(screen.findHostByTestId('title') === input).toBe(true);
    });

    it('keeps the same input when an initially empty clamped title receives its first value', async () => {
        function Title() {
            const [value, setValue] = React.useState('');
            return <InlineTextField editor={{ value, placeholder: 'Name', accessibilityLabel: 'Name',
                onChangeText: setValue, testID: 'title' }} style={{}} restingLines={2} />;
        }
        const screen = await renderScreen(<Title />);
        const input = screen.findHostByTestId('title')!;
        await act(async () => input.props.onFocus());
        await act(async () => input.props.onChangeText('First title'));
        await act(async () => input.props.onBlur());
        expect(screen.findHostByTestId('title') === input).toBe(true);
        expect(input.props.value).toBe('First title');
        expect(screen.findHostByTestId('title-resting')?.props.children).toBe('First title');
    });
});
