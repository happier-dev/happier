import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('reanimated-color-picker', async () => {
    const { createReanimatedColorPickerMock } = await import('@/dev/testkit/mocks/reanimatedColorPicker');
    return createReanimatedColorPickerMock();
});

describe('ThemeColorPicker', () => {
    it('opens the picker surface from the swatch instead of rendering it in every row', async () => {
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                addEventListener: () => {},
                removeEventListener: () => {},
                innerWidth: 1024,
                innerHeight: 768,
            },
        });
        const { ThemeColorPicker } = await import('./ThemeColorPicker');

        const screen = await renderScreen(
            <ThemeColorPicker
                value="#123456"
                onChange={() => {}}
                inputTestID="theme-color-input"
                previewTestID="theme-color-preview"
                pickerTestID="theme-color-picker"
            />,
        );

        expect(screen.findByTestId('theme-color-input')).not.toBeNull();
        expect(screen.findByTestId('theme-color-preview')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker')).toBeNull();

        await screen.pressByTestIdAsync('theme-color-preview-button');

        expect(screen.findByTestId('theme-color-picker')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker:panel')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker:hue')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker:opacity')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker:swatches')).not.toBeNull();
    });

    it('toggles the picker surface closed from the swatch', async () => {
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                addEventListener: () => {},
                removeEventListener: () => {},
                innerWidth: 1024,
                innerHeight: 768,
            },
        });
        const { ThemeColorPicker } = await import('./ThemeColorPicker');

        const screen = await renderScreen(
            <ThemeColorPicker
                value="#123456"
                onChange={() => {}}
                inputTestID="theme-color-input"
                previewTestID="theme-color-preview"
                pickerTestID="theme-color-picker"
            />,
        );

        await screen.pressByTestIdAsync('theme-color-preview-button');
        expect(screen.findByTestId('theme-color-picker')).not.toBeNull();

        await screen.pressByTestIdAsync('theme-color-preview-button');
        expect(screen.findByTestId('theme-color-picker')).toBeNull();
    });

    it('lets a person type all six digits through valid shorthand and normalizes on blur', async () => {
        const { ThemeColorPicker } = await import('./ThemeColorPicker');
        function Harness() {
            const [value, setValue] = React.useState('#123456');
            const [invalidText, setInvalidText] = React.useState<string>();
            return <ThemeColorPicker value={value} onChange={setValue} invalidText={invalidText}
                onInvalidTextChange={setInvalidText} allowAlpha={false} inline inputTestID="color-input" />;
        }
        const screen = await renderScreen(<Harness />);
        const input = () => screen.findByTestId('color-input')!;
        await act(async () => input().props.onFocus());
        for (const draft of ['#A', '#A1', '#A1B', '#A1B2', '#A1B2C', '#A1B2C3']) {
            await act(async () => input().props.onChangeText(draft));
            expect(input().props.value).toBe(draft);
        }
        await act(async () => input().props.onChangeText('#a1b'));
        expect(input().props.value).toBe('#a1b');
        await act(async () => input().props.onBlur());
        expect(input().props.value).toBe('#AA11BB');
    });

    it('can present an always-open opaque picker that only commits opaque hex colours', async () => {
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: { addEventListener: () => {}, removeEventListener: () => {}, innerWidth: 1024, innerHeight: 768 },
        });
        const { ThemeColorPicker } = await import('./ThemeColorPicker');
        const onChange = vi.fn();
        const onValidityChange = vi.fn();

        const screen = await renderScreen(
            <ThemeColorPicker
                value="#123456"
                onChange={onChange}
                onValidityChange={onValidityChange}
                inline
                allowAlpha={false}
                inputTestID="theme-color-input"
                pickerTestID="theme-color-picker"
            />,
        );

        expect(screen.findByTestId('theme-color-picker:panel')).not.toBeNull();
        expect(screen.findByTestId('theme-color-picker:opacity')).toBeNull();

        const input = screen.findByTestId('theme-color-input') as any;
        await act(async () => {
            input.props.onChangeText('rgba(1, 2, 3, 0.5)');
        });
        expect(onValidityChange).toHaveBeenLastCalledWith(false);
        expect(onChange).not.toHaveBeenCalled();

        await act(async () => {
            input.props.onChangeText('#abc');
        });
        expect(onValidityChange).toHaveBeenLastCalledWith(true);
        expect(onChange).toHaveBeenLastCalledWith('#AABBCC');
    });
});
