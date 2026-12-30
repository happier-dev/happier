import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  QUESTION_TRAY_SCENES,
  QuestionTraySpecimen,
} from '@/components/dev/questionTray/QuestionTraySpecimen';

/** Dev-only: the composer's question tray. `?scene=recommended|note|set|loading|waiting|waitingSet|taken|refused|asleep|asleepStays`, docked on the composer; `&room=<px>` stands it alone. */
export default function QuestionTrayDevScreen() {
  const params = useLocalSearchParams<{ scene?: string; room?: string }>();
  const scene =
    QUESTION_TRAY_SCENES.find((name) => name === params.scene) ?? 'recommended';
  const room = Number(params.room);
  return (
    <QuestionTraySpecimen
      scene={scene}
      roomPx={Number.isFinite(room) && room > 0 ? room : null}
    />
  );
}
