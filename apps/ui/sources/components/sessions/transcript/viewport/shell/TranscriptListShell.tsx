import * as React from 'react';
import { Platform, View } from 'react-native';
import {
    PageCollectionVirtualizer, useOptionalPluginUiScrollActivityTracker,
    type CollectionVirtualizerRequest, type PageCollectionGeometry,
} from '@happier-dev/plugin-ui/advanced';
import type { CollectionVirtualizerHandle } from '@happier-dev/plugin-ui/components';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { measureWindowBounds, type WindowBounds } from '@/components/ui/treeDragDrop';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { RetainedPresentationViewportContext, useOptionalRetainedPresentationSlotsStore } from '@/components/ui/presentation/retainedPresentationSlots';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { MarkdownCodeBlockWrapStateProvider } from '@/components/markdown/MarkdownCodeBlockWrapState';
import { useTranscriptCornerClearance } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { ComposerKeyboardFloatingInset } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardFloatingInset';
import { JumpToBottomButton } from '@/components/sessions/transcript/scroll/JumpToBottomButton';

import { resolveTranscriptListRenderer } from './renderer/resolveTranscriptListRenderer';
import type {
    TranscriptListShellProps,
    TranscriptListShellRef,
    TranscriptRendererAtEndState,
} from './renderer/types';

export type {
    TranscriptListShellPlatformInteractionProps,
    TranscriptListShellProps,
    TranscriptListShellRef,
    TranscriptRendererAtEndState,
} from './renderer/types';

// The corner control makes room for what stands there in one calm move.
const JUMP_TRANSITION_STYLE = Platform.OS === 'web'
    ? ({
        transitionProperty: 'bottom',
        transitionDuration: `${motionTokens.durationMs.base}ms`,
        transitionTimingFunction: motionTokens.easingCss.standard,
    } as object)
    : null;
const TRANSCRIPT_LIST_SHELL_STYLE = { flex: 1, minHeight: 0 } as const;

const pageGeometry: PageCollectionGeometry = {
    width: null,
    headerHeight: 0,
    defaultRowHeight: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
    rowHeight: () => PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
};
const untrackedPage = createNearViewportTracker({ initialViewportHeight: 0, quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX });
const noSeparators = { highlight() {}, unhighlight() {}, updateProps() {} };

function TranscriptPagePlacement<TItem>({
    data, keyExtractor, renderItem, header, footer, extraData, page,
}: TranscriptListShellProps<TItem>) {
    const tracker = useOptionalPluginUiScrollActivityTracker() ?? untrackedPage;
    const revealedKey = React.useRef<string | undefined>(undefined);
    const revealKey = page?.revealKey;
    React.useLayoutEffect(() => {
        if (revealKey === undefined) revealedKey.current = undefined;
    }, [revealKey]);
    const onHandle = React.useCallback((handle: CollectionVirtualizerHandle | null) => {
        if (!handle?.revealReady || revealKey === undefined || revealedKey.current === revealKey) return;
        const index = data.findIndex((item, index) => keyExtractor(item, index) === revealKey);
        if (index < 0) return;
        revealedKey.current = revealKey;
        handle.reveal({ index, key: revealKey });
    }, [data, keyExtractor, revealKey]);
    const request = React.useMemo<CollectionVirtualizerRequest<TItem>>(() => ({
        kind: 'flat', role: 'group', items: data, keyForItem: keyExtractor, onHandle,
        renderItem: (item, index) => renderItem({ item, index, separators: noSeparators }),
        endContent: footer,
        extraData,
        preserveVisibleContentPositionOnPrepend: page?.keepsPlaceOnPrepend,
    }), [data, extraData, footer, keyExtractor, onHandle, page?.keepsPlaceOnPrepend, renderItem]);
    return <>
        {header}
        <PageCollectionVirtualizer request={request} geometry={pageGeometry} tracker={tracker}
            tabStopKey={null} active={page?.active} />
    </>;
}

function TranscriptJumpToBottom(props: Readonly<{
    avoidTranscriptCorner: boolean;
    button: NonNullable<TranscriptListShellProps<unknown>['jumpToBottom']>;
}>): React.ReactElement {
    const cornerClearance = useTranscriptCornerClearance();
    const reducedMotion = useReducedMotionPreference();
    return (
        <ComposerKeyboardFloatingInset
            testID="transcript-jump-to-bottom-keyboard-offset"
            baseBottom={12 + (props.avoidTranscriptCorner ? cornerClearance : 0)}
            hideUnderComposerOverlay
            style={[{ position: 'absolute', right: 12 }, reducedMotion ? null : JUMP_TRANSITION_STYLE]}
        >
            <JumpToBottomButton
                testID="transcript-jump-to-bottom"
                count={props.button.count}
                onPress={props.button.onPress}
                presentation={props.button.presentation}
            />
        </ComposerKeyboardFloatingInset>
    );
}

function TranscriptListShellInner<TItem>(
    props: TranscriptListShellProps<TItem>,
    ref: React.ForwardedRef<TranscriptListShellRef<TItem>>,
): React.ReactElement {
    const renderer = resolveTranscriptListRenderer();
    const Renderer = renderer.Component;
    const rendererRef = React.useRef<TranscriptListShellRef<TItem> | null>(null);
    const viewportRef = React.useRef<View | null>(null);
    const refreshRetainedGeometry = useOptionalRetainedPresentationSlotsStore()?.refreshPortalGeometry;
    const retainedViewport = React.useMemo(() => ({
        measure: (publish: (rect: WindowBounds | null) => void) => {
            void measureWindowBounds(viewportRef.current).then(publish);
        },
    }), []);
    const hostOnScroll = props.onScroll;
    const onScroll = React.useCallback<NonNullable<typeof hostOnScroll>>((event, movement) => {
        hostOnScroll?.(event, movement);
        if (Platform.OS !== 'web') refreshRetainedGeometry?.(undefined, retainedViewport);
    }, [hostOnScroll, refreshRetainedGeometry, retainedViewport]);
    const hostOnLayout = props.onLayout;
    const onLayout = React.useCallback<NonNullable<typeof hostOnLayout>>((event) => {
        hostOnLayout?.(event);
        if (Platform.OS !== 'web') refreshRetainedGeometry?.(undefined, retainedViewport);
    }, [hostOnLayout, refreshRetainedGeometry, retainedViewport]);
    const commitRendererRef = React.useCallback((node: TranscriptListShellRef<TItem> | null) => {
        rendererRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
    }, [ref]);
    // Bounded transcripts have no outer jump lifecycle; their existing renderer owns the
    // mounted target. The main transcript supplies its full explicit-jump owner instead.
    const revealNativeItem = React.useCallback((placement: Readonly<{ index: number; itemOffsetPx: number }>) => {
        const target = rendererRef.current;
        if (!target) return;
        const release = target.beginExplicitJumpTakeover?.(Symbol('transcript-native-item-reveal'));
        try {
            void target.scrollToIndex({ index: placement.index, viewOffset: placement.itemOffsetPx, animated: false });
        } finally {
            release?.();
        }
    }, []);
    // A conversation frame (a Discussion) has no outer jump owner: the shell shows the transcript's own
    // jump-to-bottom from the renderer's at-end facts. The main transcript passes its richer affordance.
    const conversation = props.frame.capability.kind === 'conversation';
    const [awayFromEnd, setAwayFromEnd] = React.useState(false);
    const hostAtEndChange = props.onRendererAtEndChange;
    const onRendererAtEndChange = React.useCallback((state: TranscriptRendererAtEndState, context: Parameters<NonNullable<typeof hostAtEndChange>>[1]) => {
        setAwayFromEnd(!state.isAtEnd && !state.isNearEnd);
        hostAtEndChange?.(state, context);
    }, [hostAtEndChange]);
    const jumpToEnd = React.useCallback(() => {
        void rendererRef.current?.scrollToEnd?.({ animated: true });
    }, []);
    const jumpToBottom = props.jumpToBottom !== undefined ? props.jumpToBottom
        : conversation && awayFromEnd ? { count: 0, onPress: jumpToEnd } : null;

    return (
        <MarkdownCodeBlockWrapStateProvider>
            <RetainedPresentationViewportContext.Provider value={retainedViewport}>
            <View ref={viewportRef} collapsable={false} style={props.page ? undefined : TRANSCRIPT_LIST_SHELL_STYLE}>
                {props.page ? <TranscriptPagePlacement {...props} /> : <Renderer
                    ref={commitRendererRef}
                    {...props}
                    onScroll={onScroll}
                    onLayout={onLayout}
                    onRevealNativeItem={props.onRevealNativeItem ?? revealNativeItem}
                    {...(conversation ? { onRendererAtEndChange } : {})}
                />}
                {props.olderLoadOverlay ?? null}
                {props.catchUpOverlay ?? null}
                {jumpToBottom ? <TranscriptJumpToBottom button={jumpToBottom}
                    avoidTranscriptCorner={props.frame.capability.kind === 'main'} /> : null}
            </View>
            </RetainedPresentationViewportContext.Provider>
        </MarkdownCodeBlockWrapStateProvider>
    );
}

export const TranscriptListShell = React.forwardRef(TranscriptListShellInner) as <TItem>(
    props: TranscriptListShellProps<TItem> & React.RefAttributes<TranscriptListShellRef<TItem>>,
) => React.ReactElement;
