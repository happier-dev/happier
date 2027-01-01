import * as React from 'react';
import { View, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierCollapsibleBody,
  type HappierCollapsibleBodyActionProps,
} from '@happier-dev/plugin-ui/presentation';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { useStructuredFindState } from '@/components/sessions/transcript/structured/structuredFindText';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/** The excerpt reads at the interface reading size (the Markdown `document` profile). */
const EXCERPT_LINE_HEIGHT = Typography.variant('reading').lineHeight;
const EXCERPT_LINES = 4;

/**
 * A message quoted where something is made from it (Save as decision, Discuss this answer): its source line,
 * then the message itself drawn by the Markdown renderer (code blocks stay code blocks), clipped to a few lines
 * behind Show more. The quote card matches the returned-answer quote: an inset fill with a rule on its leading
 * edge.
 */
export function MarkdownExcerpt(
  props: Readonly<{
    markdown: string;
    /** What the excerpt is ("Source · this answer"). */
    source: string;
    showMore: string;
    showLess: string;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View testID={props.testID} style={styles.quote}>
      <View style={styles.source}>
        <Icon
          name="quotes"
          size={ICON_SIZE.xs}
          color={theme.colors.text.secondary}
        />
        <Text variant="meta" style={styles.sourceText} numberOfLines={1}>
          {props.source}
        </Text>
      </View>
      <ClippedMarkdown
        markdown={props.markdown}
        lines={EXCERPT_LINES}
        showMore={props.showMore}
        showLess={props.showLess}
        testID={props.testID}
      />
    </View>
  );
}

/**
 * A few lines of Markdown inside interface chrome, fading out so a preview never stops on
 * half a line, with the rest behind Show more. Clipping and its disclosure belong to `HappierCollapsibleBody`.
 */
export function ClippedMarkdown(
  props: Readonly<{
    markdown: string;
    /** Null draws the text whole, where the page itself is the text. */
    lines: number | null;
    showMore: string;
    showLess: string;
    /** The surrounding text's step and ink; the interface reading size when absent. */
    textStyle?: TextStyle;
    /** The preview's own text can be selected (off where it only quotes something). */
    selectable?: boolean;
    /** This text's block in Find in the chat, which marks its matches and opens it for one under the clip. */
    findBlockId?: string;
    testID?: string;
    /** On the Markdown itself, inside the clip. */
    markdownTestID?: string;
  }> &
    Pick<
      React.ComponentProps<typeof MarkdownView>,
      'workspaceFileLinks' | 'onLinkPress'
    >,
) {
  const { theme } = useUnistyles();
  const mutateLayout = useTranscriptRowLayoutMutation();
  const find = useStructuredFindState();
  const markdown = (
    <MarkdownView
      testID={props.markdownTestID}
      markdown={props.markdown}
      profile="document"
      selectable={props.selectable ?? false}
      textStyle={props.textStyle}
      workspaceFileLinks={props.workspaceFileLinks}
      onLinkPress={props.onLinkPress}
      {...(props.findBlockId === undefined
        ? {}
        : {
            findSourceRanges: find.ranges(props.findBlockId),
            findActive: find.findActive,
          })}
    />
  );
  if (props.lines === null) return markdown;
  const lineHeight = props.textStyle?.lineHeight ?? EXCERPT_LINE_HEIGHT;
  return (
    <HappierCollapsibleBody
      maxHeight={props.lines * lineHeight}
      slack={lineHeight}
      showMore={props.showMore}
      showLess={props.showLess}
      Action={ExcerptAction}
      fadeLineHeight={lineHeight}
      gap={theme.space.s6}
      onToggle={(expanded) =>
        mutateLayout({
          reason: expanded ? 'open-to-read' : 'collapse',
          sourceId: props.testID ?? 'clipped-markdown',
        })
      }
      revealRequest={
        props.findBlockId !== undefined &&
        find.revealBlockId === props.findBlockId
          ? find.revealRequestId
          : undefined
      }
      {...(props.testID
        ? {
            testID: `${props.testID}.body`,
            actionTestID: `${props.testID}.fold`,
          }
        : {})}
    >
      {markdown}
    </HappierCollapsibleBody>
  );
}

function ExcerptAction(props: HappierCollapsibleBodyActionProps) {
  return <TextLinkButton {...props} size="meta" />;
}

const styles = StyleSheet.create((theme) => ({
  quote: {
    alignSelf: 'stretch',
    minWidth: 0,
    gap: theme.space.s6,
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.border.default,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface.inset,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
  },
  source: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
  },
  sourceText: { flexShrink: 1, color: theme.colors.text.secondary },
}));
