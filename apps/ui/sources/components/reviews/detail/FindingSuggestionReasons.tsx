import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { MarkdownExcerpt } from '@/components/markdown/MarkdownExcerpt';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { reviewFindingSuggestions } from './reviewFindingFacts';

export function FindingSuggestionReasons(props: Readonly<{
  suggestions: ReturnType<typeof reviewFindingSuggestions>;
  showGuidance: boolean;
  findingId: string;
  titleForComment: (commentId: string) => string | undefined;
  onOpenFinding: (commentId: string) => void;
}>) {
  if (props.suggestions.length === 0) return null;
  return <View style={styles.stack}>
    <Text variant="meta" emphasis="semiBold">{t('reviewWalkthrough.detail.doubleCheck')}</Text>
    {props.showGuidance ? <Text testID="review-finding-suggestion-guidance" variant="meta" style={styles.guidance}>
      {t('reviewWalkthrough.detail.suggestionGuidance')}
    </Text> : null}
    {props.suggestions.map(({ key, source, reason, category }) => {
      const duplicateTitle = category?.kind === 'duplicate' && category.commentId !== props.findingId
        ? props.titleForComment(category.commentId)
        : undefined;
      return <View key={key} style={styles.stack}>
        <MarkdownExcerpt markdown={reason} source={source}
          showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')} />
        {category?.kind === 'duplicate' ? (duplicateTitle !== undefined
          ? <DuplicateFinding commentId={category.commentId} title={duplicateTitle} onOpenFinding={props.onOpenFinding} />
          : <Text variant="meta">{t('reviewWalkthrough.detail.checkerDuplicate')}</Text>)
          : category ? <Text variant="meta">{t(category.kind === 'already_fixed'
            ? 'reviewWalkthrough.detail.checkerAlreadyFixed' : 'reviewWalkthrough.detail.checkerOversizedFix')}</Text> : null}
      </View>;
    })}
  </View>;
}

function DuplicateFinding({ commentId, title, onOpenFinding }: Readonly<{
  commentId: string;
  title: string;
  onOpenFinding: (commentId: string) => void;
}>) {
  return <TextLinkButton size="meta" tone="link" testID={`review-finding:duplicate:${commentId}`}
    label={t('reviewWalkthrough.detail.checkerDuplicateOf', { title })}
    onPress={() => onOpenFinding(commentId)} />;
}

const styles = StyleSheet.create(theme => ({
  stack: { gap: theme.space.s6 },
  guidance: { color: theme.colors.text.secondary },
}));
