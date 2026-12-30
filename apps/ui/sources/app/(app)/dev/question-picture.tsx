import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { QUESTION_PICTURE_SCENES, QuestionPictureSpecimen } from '@/components/dev/questionTray/QuestionPictureSpecimen';

/** Dev-only: pictures beside choices and a small page in a question. `?scene=pictures|picturesProminent|picturesListed|picturesMixed|picturesLoading|picturesUnavailable|subject|subjectUnavailable|page|pageHeld|pageUnavailable`. */
export default function QuestionPictureDevScreen() {
  const params = useLocalSearchParams<{ scene?: string }>();
  return <QuestionPictureSpecimen scene={QUESTION_PICTURE_SCENES.find((name) => name === params.scene) ?? 'pictures'} />;
}
