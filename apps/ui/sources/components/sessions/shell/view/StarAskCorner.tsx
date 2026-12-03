import * as React from 'react';
import { View } from 'react-native';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';

import type { StarAskPresentation } from './StarAskCard';

/**
 * The card's width per ask: each is sized so its subtitle sets as a clean block beside the button,
 * with no dead zone and no orphan word. Narrower surfaces shrink it to their width less both insets.
 */
const CORNER_CARD_MAX_PX = { star: 490, supporter_prompt: 580 } as const satisfies Record<StarAskPresentation['kind'], number>;
const CORNER_INSET_PX = 24;

/**
 * Pins a Star Ask card to the bottom-right corner of the surface it is placed in (the session pane,
 * or the window for the developer preview), clear of the safe area. Only the card takes touches;
 * the rest of the surface stays interactive.
 */
export function StarAskCorner(props: Readonly<{
    kind: StarAskPresentation['kind'];
    /** Width of the surface the corner belongs to. */
    availableWidth: number;
    children: React.ReactNode;
}>): React.ReactElement {
    const insets = useChromeSafeAreaInsets();
    const width = Math.max(0, Math.min(CORNER_CARD_MAX_PX[props.kind], props.availableWidth - CORNER_INSET_PX * 2));
    return (
        <View
            pointerEvents="box-none"
            style={{
                position: 'absolute',
                width,
                right: insets.right + CORNER_INSET_PX,
                bottom: insets.bottom + CORNER_INSET_PX,
            }}
        >
            {props.children}
        </View>
    );
}
