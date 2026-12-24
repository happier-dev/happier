import { MarkdownSpan } from './parseMarkdown';
import { Link } from 'expo-router';
import * as React from 'react';
import { Platform, type GestureResponderEvent } from 'react-native';
import { Text } from '../ui/text/Text';
import { StreamingTextReveal } from './streaming/StreamingTextReveal';
import { isStreamingIncompleteLinkHref } from './streaming/streamingMarkdownRepairConfig';
import type { StreamingTextRevealPreset } from './streaming/streamingTextRevealConfig';
import { FindHighlightedText, sliceFindRanges } from '@/components/ui/text/FindHighlightedText';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';
import { MarkdownFindDecorationContext, MarkdownSourceMarkKindContext } from './rendering/MarkdownFindDecorationContext';
import { MarkdownWorkspaceFileLinksContext } from './rendering/MarkdownLinkPolicyContext';
import { isExternallyOpenableMarkdownLink, isMarkdownAppLinkUrl, normalizeMarkdownLinkUrl, openMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';
import { useMarkdownAppLinkOpener } from './enriched/useMarkdownAppLinkOpener';

export type MarkdownSpansViewProps = {
    spans: MarkdownSpan[];
    baseStyle?: any;
    linkStyle?: any;
    onLinkPress?: (url: string) => boolean | void;
    resolveSpanStyle?: (styleName: MarkdownSpan['styles'][number]) => any;
    inlineTextSelectable?: boolean;
    streamingReveal?: boolean;
    streamingRevealPreset?: StreamingTextRevealPreset;
    findRanges?: readonly FindTextRange[];
};

const INLINE_CODE_DATA_SET = { markdownInlineCode: 'true' } as const;
const linkedCodeStyle = { textDecorationLine: 'underline' } as const;

function isModifiedLinkClick(event: object): boolean {
    const click: Partial<Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>> = event;
    return Boolean(click.metaKey || click.ctrlKey || click.shiftKey || click.altKey);
}

export const MarkdownSpansView = React.memo((props: MarkdownSpansViewProps) => {
    const resolveSpanStyle = props.resolveSpanStyle ?? (() => undefined);
    const inlineTextSelectable = props.inlineTextSelectable ?? true;
    const findDecoration = React.useContext(MarkdownFindDecorationContext);
    const markKind = React.useContext(MarkdownSourceMarkKindContext);
    const workspaceFileLinks = React.useContext(MarkdownWorkspaceFileLinksContext);
    const openAppHref = useMarkdownAppLinkOpener();
    let offset = 0;

    return (
        <>
            {props.spans.map((span, index) => {
                const ranges = findDecoration?.get(span) ?? sliceFindRanges(props.findRanges, offset, span.text.length);
                offset += span.text.length;
                const text = ranges?.length ? <FindHighlightedText text={span.text} ranges={ranges} selectable={inlineTextSelectable} kind={markKind} /> : span.text;
                const url = span.url ? normalizeMarkdownLinkUrl(span.url, { workspaceFileLinks }) : null;
                const incompleteLink = isStreamingIncompleteLinkHref(span.url);
                if (url || incompleteLink) {
                    const linkStyle = [props.linkStyle, span.styles.map(resolveSpanStyle),
                        span.styles.includes('code') ? linkedCodeStyle : undefined];
                    // Special blocks render from the same repaired source as prose, so a link
                    // whose URL is still streaming reaches here as the repair placeholder.
                    // Unlike the enriched path there is no link-target normalization between
                    // the span and the caller, so the placeholder is kept out of both the
                    // press callback and Expo Router until the real destination arrives.
                    if (incompleteLink) {
                        return (
                            <Text
                                key={index}
                                selectable={inlineTextSelectable}
                                style={linkStyle}
                            >
                                {text}
                            </Text>
                        );
                    }
                    const openLink = () => {
                        void openMarkdownLinkUrl(url!, undefined, { openAppHref, onLinkPress: props.onLinkPress });
                    };
                    // Only a web address can be an anchor: a workspace path or an App link has no browser address.
                    if (isMarkdownAppLinkUrl(url!) || (props.onLinkPress && !isExternallyOpenableMarkdownLink(url!))) {
                        return (
                            <Text
                                key={index}
                                accessibilityRole="link"
                                onPress={openLink}
                                selectable={inlineTextSelectable}
                                style={linkStyle}
                            >
                                {text}
                            </Text>
                        );
                    }
                    const isWeb = Platform.OS === 'web';
                    return (
                        <Link
                            key={index}
                            href={url as any}
                            target="_blank"
                            rel="noopener noreferrer"
                            // On web, avoid `asChild` so Expo Router can forward `href`/`target`/`rel` to an anchor-like
                            // element (RN Web `hrefAttrs`). On native, use `asChild` so selection works reliably.
                            asChild={!isWeb}
                            onPress={props.onLinkPress ? (event: GestureResponderEvent) => {
                                // The browser keeps "open in a new tab"; a plain press goes to the caller.
                                if (isWeb && isModifiedLinkClick(event)) return;
                                event.preventDefault();
                                openLink();
                            } : undefined}
                            style={isWeb ? linkStyle : undefined}
                        >
                            {isWeb ? (
                                text
                            ) : (
                                <Text
                                    selectable={inlineTextSelectable}
                                    style={linkStyle}
                                >
                                    {text}
                                </Text>
                            )}
                        </Link>
                    );
                }

                const spanStyle = [props.baseStyle, span.styles.map(resolveSpanStyle)];
                const isCode = span.styles.includes('code');
                if (props.streamingReveal === true && !isCode && !ranges?.length) {
                    return (
                        <StreamingTextReveal
                            key={index}
                            selectable={inlineTextSelectable}
                            style={spanStyle}
                            text={span.text}
                            animated
                            preset={props.streamingRevealPreset}
                        />
                    );
                }

                return (
                    <Text
                        key={index}
                        selectable={inlineTextSelectable}
                        style={spanStyle}
                        {...(Platform.OS === 'web' && isCode ? { dataSet: INLINE_CODE_DATA_SET } : {})}
                    >
                        {text}
                    </Text>
                );
            })}
        </>
    );
});
