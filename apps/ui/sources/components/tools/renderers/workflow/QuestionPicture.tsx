import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { ImageWell } from '@/components/ui/media/ImageWell';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { Text } from '@/components/ui/text/Text';

/** A picture the agent put beside a choice or a question, as this device can show it now. */
export type QuestionPictureView = Readonly<{
  /** The agent's one line saying what the picture shows; it stands in where the picture can't be drawn. */
  description: string;
  phase: 'loading' | 'ready' | 'unavailable';
  uri: string | null;
}>;

/** Pictures answer no question: a press opens the picture large, the choice beside it is what gets picked. */
export function QuestionPicture(props: Readonly<{
  picture: QuestionPictureView;
  /**
   * `choice` stands on its choice, all of one height so they compare; `subject` is the thing the question is about;
   * `evidence` is that thing beside the sentence about it; `mark` is it small, beside a name.
   */
  role: 'choice' | 'subject' | 'evidence' | 'mark';
  testID: string;
}>) {
  const { theme } = useUnistyles();
  const stage = useMediaStage();
  const originRef = React.useRef<View | null>(null);
  const { description, phase, uri } = props.picture;
  const [proportions, setProportions] = React.useState(4 / 3);
  const source = React.useMemo(() => ({
    source: { kind: 'uri' as const, uri: uri ?? '' }, enabled: uri !== null, cacheKey: null,
  }), [uri]);
  if (phase === 'unavailable' && props.role === 'mark') return null;
  if (phase === 'unavailable') {
    return (
      <View testID={`${props.testID}.words`} style={[styles.words, props.role === 'choice' ? styles.choiceWords : styles.subjectWords]}>
        <Text variant="body" style={styles.wordsText}>{description}</Text>
      </View>
    );
  }
  return (
    <View testID={props.testID} style={[styles[props.role], props.role === 'choice' && { aspectRatio: proportions }]}>
      {phase === 'ready' && uri !== null ? (
        <ImageWell
          kind="image"
          title={description}
          source={source}
          alphaCapable={false}
          layout="slot"
          originRef={originRef}
          onImageInfo={({ width, height }) => setProportions(width / height)}
          onOpenStage={() => stage.open([{ kind: 'image', title: description, source, originRef }], 0)}
          testID={`${props.testID}.image`}
        />
      ) : (
        <View style={styles.waiting}>
          <ActivitySpinner size="small" color={theme.colors.text.secondary} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Lab `.oa6`: as wide as its choice in the picture's own proportions (4:3 until it is there), so no edge shows.
  // A tall one stays in view beside its label: at most as high as 4:3 across half of the Inbox.
  choice: {
    width: '100%',
    maxHeight: 324,
    // Small beside a listed answer it keeps to that box.
    flexShrink: 1,
    backgroundColor: theme.colors.surface.inset,
  },
  // Lab `.qa`: a small picture beside the question's words; a press opens it large.
  subject: {
    width: { xs: 72, md: 120 },
    height: { xs: 54, md: 90 },
    // With room for it, the choices stand beside the picture too: it takes no height of its own.
    marginBottom: { xs: 0, md: -90 },
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
  },
  // Lab `.mp`.
  evidence: {
    width: { xs: 80, md: 84 },
    height: { xs: 60, md: 63 },
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
  },
  // Lab `.i6-rp header .i6-a`.
  mark: {
    width: 52,
    height: 39,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
  },
  waiting: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  words: {
    justifyContent: 'center',
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s12,
    backgroundColor: theme.colors.surface.inset,
  },
  choiceWords: {
    flexGrow: 1,
  },
  // As wide as the question, so the line stands below its words instead of beside them.
  subjectWords: {
    width: '100%',
    borderRadius: 9,
  },
  wordsText: {
    color: theme.colors.text.secondary,
  },
}));
