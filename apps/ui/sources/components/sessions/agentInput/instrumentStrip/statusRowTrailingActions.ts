import * as React from 'react';
import { useWindowDimensions } from 'react-native';

/** Phone-sized status rows use icon actions, including a narrow pane on a wide window. */
const COMPACT_ACTIONS_MAX_WIDTH = 560;

export const StatusRowCompactActionsContext = React.createContext<boolean | null>(null);

export function shouldCompactStatusRowActions(width: number): boolean {
    return width < COMPACT_ACTIONS_MAX_WIDTH;
}

export function useCompactStatusRowActions(): boolean {
    const measuredCompact = React.useContext(StatusRowCompactActionsContext);
    const { width } = useWindowDimensions();
    return measuredCompact ?? shouldCompactStatusRowActions(width);
}
