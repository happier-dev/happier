import * as React from 'react';
import { View } from 'react-native';
import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useCurrentUiContextMountEligibility } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextRevealTarget } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t, usePreferredLanguage } from '@/text';
import type { HappierDiffViewerRequest } from '@happier-dev/plugin-ui/presentation';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { resolveInlineDiffVirtualization } from '@/components/ui/code/diff/resolveInlineDiffVirtualization';
import { resolveInlineDiffVirtualizedMaxHeight } from '@/components/ui/code/diff/resolveInlineDiffVirtualizedMaxHeight';
import { useInlineDiffViewportStyle } from '@/components/ui/code/diff/useInlineDiffViewportStyle';
import { useInlineDiffVirtualizationThresholds } from '@/components/ui/code/diff/useInlineDiffVirtualizationThresholds';
import { usePresentationWindowDimensions } from '@/utils/platform/responsive';
import { useSetting } from '@/sync/store/settingsReadHooks';

/**
 * Thin plugin-surface adapter over the incumbent app DiffViewer. It deliberately
 * owns no parser, cache, or review state: current user settings and the existing
 * inline virtualization policy remain the only decisions.
 */
/** A filling diff takes the height its panel gives it. */
const FILL_DIFF_STYLE = Object.freeze({ flex: 1, minHeight: 0 });

export function PluginUiPrivateDiffViewer(props: Extract<HappierDiffViewerRequest, { unifiedDiff: string }>): React.ReactElement {
    const configuredWrapLines = useSetting('wrapLinesInDiffs');
    const configuredLineNumbers = useSetting('showLineNumbers');
    const thresholds = useInlineDiffVirtualizationThresholds();
    const { height: windowHeight } = usePresentationWindowDimensions();
    // A filling diff is its panel's one scroller, so it is always the list (QB-55/81): never a capped box nested
    // in another scroller. An inline diff keeps the existing threshold and its capped viewport.
    const fill = props.fill === true;
    const virtualized = fill || resolveInlineDiffVirtualization({
        unifiedDiff: props.unifiedDiff,
        oldText: null,
        newText: null,
        lineThreshold: thresholds.lineThreshold,
        byteThreshold: thresholds.byteThreshold,
    });
    // In a List row's disclosed body the List is the one vertical scroller and the diff windows against it (QB-81).
    const viewport = useInlineDiffViewportStyle(virtualized && !fill, resolveInlineDiffVirtualizedMaxHeight(windowHeight));

    const eligible = useCurrentUiContextMountEligibility();
    const hostRef = React.useRef<View>(null);
    const scrollSourceRef = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    usePreferredLanguage();
    const revealTarget = React.useMemo<CurrentUiContextRevealTarget>(() => ({
        kind: 'hostReveal',
        reveal: () => revealInScrollSource(hostRef.current, scrollSourceRef, { reducedMotion }),
    }), [props.filePath, scrollSourceRef, reducedMotion]);
    useCurrentUiContextMountedCommand(eligible ? revealTarget : null, t('files.pane.page.changes'));

    return (
        <View ref={hostRef} testID={props.testID === undefined ? undefined : `${props.testID}:reveal`}
            style={fill ? FILL_DIFF_STYLE : viewport ?? undefined}>
            <DiffViewer
                mode="unified"
                unifiedDiff={props.unifiedDiff}
                filePath={props.filePath}
                wrapLines={configuredWrapLines !== false}
                showLineNumbers={configuredLineNumbers !== false}
                virtualized={virtualized}
                {...(props.leadingContent === undefined ? {} : { leadingContent: props.leadingContent })}
                testID={props.testID}
            />
        </View>
    );
}

