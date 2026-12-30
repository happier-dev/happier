import * as React from 'react';
import { useHappierCopyFeedback, type FindTextRange } from '@happier-dev/plugin-ui/presentation';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { isClipboardWriteCopied, writeWebClipboardStringFromUi } from '@/utils/ui/clipboard';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { isAssistantMarkdownProfile } from './MarkdownRenderingProfile';
import type { StyleProp, TextStyle } from 'react-native';
import { Platform, View } from 'react-native';

import { MarkdownCodeFenceStreamingModeContext } from '../MarkdownCodeBlock';
import type { Option, OptionLongPressHandler } from '../MarkdownBlockView';
import type { MarkdownSelectionAction, MarkdownSourceMarkKind, MarkdownSourceRange, MarkdownSourceRangeAction, MarkdownSourceRangeLayoutObserver } from '../MarkdownView';
import { MarkdownSourceMarkKindContext } from './MarkdownFindDecorationContext';
import { MarkdownWorkspaceFileLinksContext } from './MarkdownLinkPolicyContext';
import { usePreparedStreamingMarkdown, type MarkdownStreamingMode } from '../streaming/usePreparedStreamingMarkdown';
import type { StreamingTextRevealPreset } from '../streaming/streamingTextRevealConfig';
import type { MarkdownRenderingProfile } from './MarkdownRenderingProfile';
import type { MarkdownInlineReferences } from '../markdownInlineReferences';
import { buildMarkdownImageDocument, type MarkdownImageResolver } from '../markdownImages';
import { createImagePreviewAcquisition } from '@/components/ui/media/imagePreviewCache';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { MarkdownSegmentView } from './MarkdownSegmentView';
import { MarkdownCodeBlockWrapKeyProvider } from '../MarkdownCodeBlockWrapState';
import {
    readMarkdownRenderSegmentsCache,
    writeMarkdownRenderSegmentsCache,
} from './markdownRenderSegmentsCache';
import type { MarkdownRenderSegment } from './markdownRenderSegmentTypes';
import { reuseUnchangedMarkdownRenderSegments } from './reuseUnchangedMarkdownRenderSegments';
import { splitMarkdownRenderSegments } from './splitMarkdownRenderSegments';
import { StaticMarkdownRenderPlaceholder } from './StaticMarkdownRenderPlaceholder';
import { useDelayedStaticMarkdownRenderPlaceholder } from './useDelayedStaticMarkdownRenderPlaceholder';

type MarkdownViewRendererProps = Readonly<{
    testID?: string;
    markdown: string;
    onOptionPress?: (option: Option) => void;
    onOptionLongPress?: OptionLongPressHandler;
    onLinkPress?: (url: string) => boolean | void;
    workspaceFileLinks?: boolean;
    textStyle?: StyleProp<TextStyle>;
    selectable: boolean;
    profile: MarkdownRenderingProfile;
    streamingMode: MarkdownStreamingMode;
    streamingAnimated: boolean;
    streamingRevealPreset?: StreamingTextRevealPreset;
    staticRenderPlaceholderEnabled?: boolean;
    /** Stable message identity, independent of streaming revisions, for per-block presentation state. */
    codeBlockStateKey?: string;
    renderCacheKey?: string;
    sourceRangeLayoutObserver?: MarkdownSourceRangeLayoutObserver;
    onPressSourceRange?: (action: MarkdownSourceRangeAction) => void;
    sourceRangePressable?: (action: MarkdownSourceRangeAction) => boolean;
    selectionActions?: readonly MarkdownSelectionAction[];
    sourceMarkKind: MarkdownSourceMarkKind;
    renderAfterSourceRange?: (action: MarkdownSourceRangeAction) => React.ReactNode;
    highlightSourceRange?: MarkdownSourceRange | null;
    findSourceRanges?: readonly FindTextRange[];
    findActive?: boolean;
    agentTexMath: boolean;
    inlineReferences?: MarkdownInlineReferences;
    images?: MarkdownImageResolver;
    imageScope?: WorkspaceScopeBase;
    imageReloadToken?: string | number;
}>;

const ASSISTANT_TEXT_SURFACE_DATA_SET = {
    dataSet: themeSurfaceDataSet('assistant-text', 'root', 'default'),
} as const;
const EMPTY_DATA_SET = {} as const;

function buildMarkdownRenderSegmentsCacheKey(params: Readonly<{
    renderCacheKey?: string;
    sourceRangeInteractionsActive: boolean;
    streamingMode: MarkdownStreamingMode;
    imagesEnabled?: boolean;
}>): string | null {
    const renderCacheKey = params.renderCacheKey?.trim();
    if (!renderCacheKey) return null;
    if (params.streamingMode !== 'streaming') return null;
    if (params.sourceRangeInteractionsActive) return null;
    return [
        'stream',
        renderCacheKey,
        params.imagesEnabled ? 'images' : 'text',
    ].join('\u0000');
}

export const MarkdownViewRenderer = React.memo((props: MarkdownViewRendererProps) => {
    const imagesEnabled = Boolean(props.images);
    const preparedMarkdown = usePreparedStreamingMarkdown({
        markdown: props.markdown,
        mode: props.streamingMode,
    });
    const blockTargetsActive = Boolean(
        props.onPressSourceRange ||
        props.selectionActions?.length ||
        props.renderAfterSourceRange ||
        props.highlightSourceRange,
    );
    const sourceRangeInteractionsActive = blockTargetsActive || Boolean(props.sourceRangeLayoutObserver);
    // A run-granularity observer measures the existing segments; only block targets split prose runs.
    const splitEnrichedSourceRanges = blockTargetsActive
        || (props.sourceRangeLayoutObserver !== undefined && props.sourceRangeLayoutObserver.granularity !== 'run');
    // Last split for the same split options; reused per unchanged segment while a message grows.
    const previousSplitRef = React.useRef<Readonly<{ options: string; segments: MarkdownRenderSegment[] }> | null>(null);
    const segments = React.useMemo(() => {
        const cacheKey = buildMarkdownRenderSegmentsCacheKey({
            renderCacheKey: props.renderCacheKey,
            sourceRangeInteractionsActive,
            streamingMode: props.streamingMode,
            imagesEnabled,
        });
        const splitOptions = `${props.streamingMode}:${splitEnrichedSourceRanges}:${imagesEnabled}`;
        const previous = previousSplitRef.current?.options === splitOptions ? previousSplitRef.current.segments : null;
        const cached = cacheKey ? readMarkdownRenderSegmentsCache(cacheKey, preparedMarkdown) : null;
        const next = reuseUnchangedMarkdownRenderSegments(previous, cached ?? splitMarkdownRenderSegments({
            markdown: preparedMarkdown,
            streamingMode: props.streamingMode,
            streamingRepair: 'prepared',
            previousSegments: previous ?? undefined,
            splitEnrichedSourceRanges,
            imagesEnabled,
        }));
        previousSplitRef.current = { options: splitOptions, segments: next };
        if (cacheKey && !cached) writeMarkdownRenderSegmentsCache(cacheKey, preparedMarkdown, next);
        return next;
    }, [preparedMarkdown, props.renderCacheKey, props.streamingMode, sourceRangeInteractionsActive, splitEnrichedSourceRanges, imagesEnabled]);
    // Consent and streaming re-project this same reader's gallery, not its admitted local bytes.
    const imageAcquisitionKey = React.useMemo(() => props.images?.resolve ? createImagePreviewAcquisition() : undefined,
        [props.images?.resolve, props.imageScope?.serverId, props.imageScope?.machineId, props.imageScope?.rootPath, props.imageReloadToken]);
    const imageDocument = React.useMemo(() => props.images
        ? buildMarkdownImageDocument({ markdown: preparedMarkdown, images: props.images, segments, acquisitionKey: imageAcquisitionKey })
        : undefined, [preparedMarkdown, props.images, segments, imageAcquisitionKey]);
    const segmentKeys = React.useMemo(() => {
        if (!props.sourceRangeLayoutObserver) return segments.map((segment) => segment.key);
        const occurrences = new Map<string, number>();
        return segments.map((segment) => {
            const occurrence = occurrences.get(segment.sourceHash) ?? 0;
            occurrences.set(segment.sourceHash, occurrence + 1);
            return `${segment.sourceHash}:${occurrence}`;
        });
    }, [segments, props.sourceRangeLayoutObserver]);
    const contentRef = React.useRef<View>(null);
    const measureSourceRanges = React.useCallback(() => {
        if (Platform.OS !== 'web' || !props.sourceRangeLayoutObserver) return;
        // RNW View refs expose the DOM node. ResizeObserver does not report pure position changes.
        const element = contentRef.current as unknown as HTMLElement | null;
        if (typeof element?.getBoundingClientRect !== 'function') return;
        const top = element.getBoundingClientRect().top;
        const layouts = Array.from(element.children).map((child) => {
            const rectangle = child.getBoundingClientRect();
            return { y: rectangle.top - top, height: rectangle.height };
        });
        // Read all geometry before the scroll owner writes its corrected offset.
        layouts.forEach((layout, index) => {
            const segment = segments[index];
            if (segment) props.sourceRangeLayoutObserver?.onLayout(segment, layout);
        });
    }, [segments, props.sourceRangeLayoutObserver]);
    React.useLayoutEffect(() => {
        props.sourceRangeLayoutObserver?.onRanges(segments);
        measureSourceRanges();
    }, [segments, props.sourceRangeLayoutObserver, measureSourceRanges]);
    const streamingReveal = props.streamingMode === 'streaming' && props.streamingAnimated === true;
    const staticRenderPlaceholderEnabled =
        props.staticRenderPlaceholderEnabled === true &&
        Platform.OS !== 'web' &&
        props.streamingMode === 'static' &&
        props.markdown.trim().length > 0;
    const staticRenderPlaceholder = useDelayedStaticMarkdownRenderPlaceholder({
        enabled: staticRenderPlaceholderEnabled,
        contentKey: props.markdown,
    });
    const needsContentLayout = staticRenderPlaceholderEnabled || Boolean(props.sourceRangeLayoutObserver);
    const handleContentLayout = React.useCallback((event: Parameters<typeof staticRenderPlaceholder.onContentLayout>[0]) => {
        staticRenderPlaceholder.onContentLayout(event);
        measureSourceRanges();
    }, [measureSourceRanges, staticRenderPlaceholder.onContentLayout]);
    const isAssistantProfile = isAssistantMarkdownProfile(props.profile);

    return (
        <MarkdownSourceMarkKindContext.Provider value={props.sourceMarkKind}>
        <MarkdownCodeFenceStreamingModeContext.Provider value={props.streamingMode}>
        <MarkdownWorkspaceFileLinksContext.Provider value={props.workspaceFileLinks === true}>
        <View
            testID={props.testID}
            {...(isAssistantProfile ? ASSISTANT_TEXT_SURFACE_DATA_SET : EMPTY_DATA_SET)}
            style={isAssistantProfile ? [styles.root, themeSurfaceStyles.surface({ surface: 'assistant-text', part: 'root', state: 'default' })] : styles.root}
        >
            <View
                ref={contentRef}
                testID="markdown-static-render-content"
                onLayout={needsContentLayout ? handleContentLayout : undefined}
                style={styles.content}
            >
                {segments.map((segment, index) => (
                    <MarkdownCodeBlockWrapKeyProvider
                        key={segmentKeys[index]}
                        value={props.codeBlockStateKey ? `${props.codeBlockStateKey.length}:${props.codeBlockStateKey}:${segment.sourceStart}` : null}
                    >
                        <MarkdownSegmentView
                            segment={segment}
                            selectable={props.selectable}
                            onOptionPress={props.onOptionPress}
                            onOptionLongPress={props.onOptionLongPress}
                            onLinkPress={props.onLinkPress}
                            textStyle={props.textStyle}
                            profile={props.profile}
                            streamingReveal={streamingReveal}
                            streamingRevealPreset={props.streamingRevealPreset}
                            sourceRangeInteractionsActive={sourceRangeInteractionsActive}
                            sourceRangeLayoutObserver={props.sourceRangeLayoutObserver}
                            onPressSourceRange={props.onPressSourceRange}
                            sourceRangePressable={props.sourceRangePressable}
                            selectionActions={props.selectionActions}
                            renderAfterSourceRange={props.renderAfterSourceRange}
                            highlightSourceRange={props.highlightSourceRange}
                            findSourceRanges={props.findSourceRanges}
                            findActive={props.findActive}
                            agentTexMath={props.agentTexMath}
                            inlineReferences={props.inlineReferences}
                            images={props.images}
                            imageScope={props.imageScope}
                            imageDocument={imageDocument}
                        />
                    </MarkdownCodeBlockWrapKeyProvider>
                ))}
            </View>
            {Platform.OS === 'web' ? <MarkdownInlineCodeCopy contentRef={contentRef} /> : null}
            {staticRenderPlaceholder.visible ? <StaticMarkdownRenderPlaceholder /> : null}
        </View>
        </MarkdownWorkspaceFileLinksContext.Provider>
        </MarkdownCodeFenceStreamingModeContext.Provider>
        </MarkdownSourceMarkKindContext.Provider>
    );
});

function MarkdownInlineCodeCopy({ contentRef }: Readonly<{ contentRef: React.RefObject<View | null> }>) {
    const { copiedKey, markCopied } = useHappierCopyFeedback();
    const [copiedTop, setCopiedTop] = React.useState(0);

    React.useEffect(() => {
        const content = contentRef.current as unknown as HTMLElement | null;
        if (!content?.addEventListener) return;

        // RN Web's View does not forward an onDoubleClick prop.
        const copyInlineCode = (event: MouseEvent) => {
            if (!(event.target instanceof Element)) return;
            const code = event.target.closest('code, [data-markdown-inline-code]');
            if (!code || !content.contains(code) || code.closest('pre, a, button, [role="link"], [role="button"]')) return;
            const text = code.textContent;
            if (!text) return;

            const top = code.getBoundingClientRect().top - content.getBoundingClientRect().top;
            event.stopPropagation();
            void writeWebClipboardStringFromUi(text).then((result) => {
                if (!isClipboardWriteCopied(result) || !content.isConnected) return;
                setCopiedTop(top);
                markCopied();
            });
        };

        content.addEventListener('dblclick', copyInlineCode);
        return () => content.removeEventListener('dblclick', copyInlineCode);
    }, [contentRef, markCopied]);

    return copiedKey === null ? null : (
        <CopiedPill
            visible
            testID="markdown-inline-code-copied"
            style={[styles.copyFeedback, { top: copiedTop }]}
        />
    );
}

const styles = {
    root: {
        width: '100%' as const,
    },
    content: {
        width: '100%' as const,
    },
    copyFeedback: {
        position: 'absolute' as const,
        right: 0,
    },
};
