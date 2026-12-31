import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierReplyQuote, type HappierReplyQuoteSource, type HappierReplyQuoteTextProps, type ReplyQuoteProps } from '@happier-dev/plugin-ui/components';

import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

/** Words somebody said here need no mark: their name says whose they are. */
const sourceMarks = { message: null, doc_passage: 'file-text', task: 'check-square' } satisfies Record<ReplyQuoteProps['kind'], IconName | null>;

/** Core supplies its scaled text and theme to the same source quote plugins use. */
export function ReplyQuote(props: Readonly<{
    testID?: string;
    kind: ReplyQuoteProps['kind'];
    source: HappierReplyQuoteSource;
    /** `passage` quotes the words alone, under the quote mark, where the surface names the source. */
    form?: 'reply' | 'passage';
    /** The earlier answer an answer points to: its source over its words in the passage box, with this mark at the end. */
    pointer?: IconName;
}>) {
    const { theme } = useUnistyles();
    // A passage quotes the words alone in the shared passage box (lab T3-A), under the quote mark; a reply keeps its source mark.
    const passage = props.form === 'passage';
    const mark = passage ? 'quotes' : sourceMarks[props.kind];
    return <HappierReplyQuote testID={props.testID} source={props.source} Text={props.pointer ? AnswerText : QuoteText} form={props.pointer ? 'full' : props.form} boxed={props.pointer !== undefined}
        trailing={props.pointer ? <Icon name={props.pointer} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : undefined}
        leading={mark ? <Icon name={mark} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : undefined}
        colors={{ text: theme.colors.text.primary, secondaryText: theme.colors.text.secondary,
            border: theme.colors.border.default, focus: theme.colors.border.focus, passage: theme.colors.surface.inset }}
        space={theme.space} radius={theme.borderRadius.lg} />;
}

/** An earlier answer keeps the size it has as a message. */
function AnswerText(props: HappierReplyQuoteTextProps) {
    const words = useTranscriptMarkdownTextStyle();
    return <QuoteText {...props} style={props.role === 'words' ? { ...props.style, ...words } : props.style} />;
}

function QuoteText(props: HappierReplyQuoteTextProps) {
    return <Text testID={props.testID} variant={props.role === 'words' ? 'reading' : 'meta'} emphasis={props.role === 'source' || props.role === 'author' ? 'semiBold' : undefined}
        numberOfLines={props.numberOfLines} style={[{ color: props.color }, props.style]}>{props.children}</Text>;
}
