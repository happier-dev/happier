import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  ACTION_CONFIRMATION_SCENES,
  ActionConfirmationSpecimen,
} from '@/components/dev/approvals/ActionConfirmationSpecimen';

/** Dev-only: the shared Action confirmation dialog. `?scene=draft|draftNamed|machine|restart`. */
export default function ActionConfirmationsDevScreen() {
  const params = useLocalSearchParams<{ scene?: string }>();
  const scene =
    ACTION_CONFIRMATION_SCENES.find((name) => name === params.scene) ?? 'draft';
  return <ActionConfirmationSpecimen scene={scene} />;
}
