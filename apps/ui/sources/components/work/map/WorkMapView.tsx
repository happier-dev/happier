import * as React from 'react';
import type { GestureResponderEvent } from 'react-native';
import {
    HappierWorkMapView,
    type HappierWorkHost,
    type HappierWorkMapNode,
    type HappierWorkMapViewProps,
} from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';

/**
 * Happier core's binding of the shared Work primitives (`@happier-dev/plugin-ui/presentation`, the
 * same owners a plugin's Work-style surface draws with): the Work theme projected from the app theme,
 * core's text host, and the one Work map renderer. The map renderer, its grammar slots, geometry and
 * connectors, the Work section, row shell and summary leaf all live in the shared package; this file
 * only supplies core's theme and text owner. `WorkSection`, `WorkRowShell` and
 * `SessionAgentActivitySummary` bind through `useWorkTheme` and `WORK_HOST`.
 */

export type WorkMapViewProps<TNode extends HappierWorkMapNode> = Omit<
    HappierWorkMapViewProps<TNode>,
    'theme' | 'host' | 'onOpen'
> & Readonly<{
    /** Opening forwards the node; the press event lets callers restore focus. */
    onOpen?: (node: TNode, event: GestureResponderEvent) => void;
}>;

/** The one Work map renderer (`HappierWorkMapView`) in core's theme and text. */
export function WorkMapView<TNode extends HappierWorkMapNode>(props: WorkMapViewProps<TNode>): React.ReactElement {
    const theme = useWorkTheme();
    // The map decides when a name drops under its mark in text widths, so it reads the size core's text draws at.
    const textScale = useLocalSetting('uiFontScale');
    const host = React.useMemo<HappierWorkHost>(() => Object.freeze({ ...WORK_HOST, textScale }), [textScale]);
    const { onOpen, ...mapProps } = props;
    // The shared renderer forwards React Native's own press event; its portable type only narrows
    // what a plugin author may read.
    const handleOpen = React.useMemo<HappierWorkMapViewProps<TNode>['onOpen']>(
        () => (onOpen ? (node, event) => onOpen(node, event as GestureResponderEvent) : undefined),
        [onOpen],
    );
    return <HappierWorkMapView<TNode> {...mapProps} onOpen={handleOpen} theme={theme} host={host} />;
}
