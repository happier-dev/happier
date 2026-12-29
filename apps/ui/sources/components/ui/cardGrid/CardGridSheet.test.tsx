import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { act, flattenTestStyle, invokeTestInstanceHandler } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({ rt: { fontScale: 1.7 } }));

const { CardGridSheet } = await import('./CardGridSheet');

afterEach(() => {
    standardCleanup();
});

describe('CardGridSheet', () => {
    it('widens Agents cells when status text is enlarged on a phone-width sheet', async () => {
        const screen = await renderScreen(
            <CardGridSheet testID="sheet" cells={[
                { key: 'a', testID: 'cell.a', title: 'Codex', state: { label: 'Needs sign-in' }, mark: null, onPress: () => {} },
            ]} />,
        );
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('sheet')!, 'onLayout', { nativeEvent: { layout: { width: 358 } } });
        });

        const cell = screen.findByTestId('cell.a')!;
        expect(cell.props.accessibilityLabel).toContain('Needs sign-in');
        expect(flattenTestStyle(cell.props.style).width).toBe('100%');
    });

    it('holds cells whose item is still arriving at a cell\'s size, unnamed and not pressable', async () => {
        const screen = await renderScreen(
            <CardGridSheet testID="sheet" cells={[{ key: 'a', testID: 'cell.a', title: 'Codex', mark: null, onPress: () => {} }]} waiting={2} />,
        );
        expect(screen.findByTestId('cell.a')).toBeTruthy();
        const waiting = screen.findAll((node) => node.props.testID === 'sheet.waiting');
        expect(waiting).toHaveLength(2);
        for (const cell of waiting) {
            expect(cell.props.onPress).toBeUndefined();
            expect(cell.props.accessibilityRole).toBeUndefined();
        }
        // A centred cell shrinks a bar to its content: each bar stands in a box with its own width, or it draws 0 px wide.
        for (const id of ['sheet.waiting.name', 'sheet.waiting.state']) {
            const boxes = screen.findAll((node) => node.props.testID === id);
            expect(boxes).toHaveLength(2);
            for (const box of boxes) {
                const width = flattenTestStyle(box.props.style).width;
                expect(typeof width === 'string' ? parseFloat(width) : width ?? 0).toBeGreaterThan(0);
            }
        }
    });
});
