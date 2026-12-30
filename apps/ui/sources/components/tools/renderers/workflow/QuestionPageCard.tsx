import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Until the page has measured itself it gets the room of a small page, so the answer below hardly moves. */
const FIRST_HEIGHT_PX = 320;

/**
 * A small page the agent made, standing inside its question. It only suggests: the answer it stands for shows below in
 * the question's own fields, and the question's own button sends it. Where it can't be drawn, its one line stays.
 */
export function QuestionPageCard(props: Readonly<{
  description: string;
  /** The agent that made the page; a page of an unknown one is only named as made for the question. */
  agentName?: string | null;
  phase: 'loading' | 'ready' | 'unavailable';
  /** The page's own height once it has told it. */
  height: number | null;
  /** Puts the page and its answer back to how they were asked; absent while nothing was changed. */
  onReset?: () => void;
  children: React.ReactNode;
}>) {
  if (props.phase === 'unavailable') {
    return (
      <View testID="ask-user-question.page.unavailable" style={[styles.card, styles.words]}>
        <Text variant="body" style={styles.description}>{props.description}</Text>
        <Text variant="meta" style={styles.quiet}>{t('tools.askUserQuestion.pageUnavailable')}</Text>
      </View>
    );
  }
  return (
    <View testID="ask-user-question.page" style={styles.card} role="group" accessibilityLabel={props.description}>
      <View style={styles.bar}>
        <Text variant="meta" style={styles.barText} numberOfLines={1}>{props.agentName ? t('tools.askUserQuestion.pageMadeBy', { agent: props.agentName }) : t('tools.askUserQuestion.pageMade')}</Text>
        {props.onReset ? (
          <View>
            <TextLinkButton
              testID="ask-user-question.page.reset"
              label={t('tools.askUserQuestion.pageReset')}
              size="meta"
              onPress={props.onReset}
            />
          </View>
        ) : null}
      </View>
      <View style={{ height: props.height ?? FIRST_HEIGHT_PX }}>{props.children}</View>
    </View>
  );
}

/** The person changed the answer themselves, so the page no longer writes into it; what it shows now is offered. */
export function QuestionHeldProposal(props: Readonly<{ answer: string; onTake: () => void }>) {
  return (
    <View testID="ask-user-question.page.held" style={styles.held} accessibilityLiveRegion="polite">
      <Text variant="meta" style={[styles.quiet, styles.heldText]}>
        {t('tools.askUserQuestion.pageShowsNow', { answer: props.answer })}
      </Text>
      <TextLinkButton
        testID="ask-user-question.page.take"
        label={t('tools.askUserQuestion.pageTake')}
        size="meta"
        tone="strong"
        onPress={props.onTake}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    marginTop: theme.space.s4,
    // Lab `.fm6` and `.fb6` (agents-at-work story 6): one rounded frame, its line of words on the tray's tint, no rule.
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.tray,
    overflow: 'hidden',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    minHeight: 38,
    paddingHorizontal: 14,
  },
  barText: {
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  words: {
    gap: theme.space.s4,
    padding: 14,
  },
  description: {
    color: theme.colors.text.primary,
  },
  quiet: {
    color: theme.colors.text.secondary,
  },
  held: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: theme.space.s8,
    rowGap: theme.space.s4,
    marginTop: theme.space.s6,
  },
  heldText: {
    flexShrink: 1,
  },
}));
