import * as React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it } from 'vitest';
import { HAPPIER_BUTTON_DISABLED_OPACITY } from '@happier-dev/plugin-ui/presentation';

import { renderScreen } from '@/dev/testkit';

import { ModalBackButton } from './ModalBackButton';

function drawnOpacity(screen: Awaited<ReturnType<typeof renderScreen>>): number | undefined {
    const node = screen.findAllByTestId('modal-card-back').find((candidate) => typeof candidate.props.style === 'function')
        ?? screen.findAllByTestId('modal-card-back')[0]!;
    const style = typeof node.props.style === 'function' ? node.props.style({ pressed: false, hovered: false }) : node.props.style;
    return StyleSheet.flatten(style)?.opacity as number | undefined;
}

describe('ModalBackButton', () => {
    it('reads as held while disabled (a sheet step running), in the shared disabled ink', async () => {
        const idle = await renderScreen(<ModalBackButton onPress={() => {}} presentation="flow" />);
        expect(drawnOpacity(idle)).toBe(1);
        await idle.unmount();
        const held = await renderScreen(<ModalBackButton onPress={() => {}} presentation="flow" disabled />);
        expect(drawnOpacity(held)).toBe(HAPPIER_BUTTON_DISABLED_OPACITY);
        await held.unmount();
    });
});
