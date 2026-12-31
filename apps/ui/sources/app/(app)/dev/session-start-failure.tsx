import { ComposerStartFailureSpecimen } from '@/components/dev/sessions/ComposerStartFailureSpecimen';
import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
    SessionStartFailureSpecimen,
    type SessionStartFailureSpecimenCause,
} from '@/components/dev/sessions/SessionStartFailureSpecimen';

const CAUSES: readonly SessionStartFailureSpecimenCause[] = ['retry', 'blocked', 'plugin', 'model', 'computer', 'attachment', 'attachmentOnMessage', 'teamRefusal', 'teamCode'];

/** Dev-only: the Session start-failure notice. `?cause=retry|blocked|plugin|model|computer|attachment|attachmentOnMessage|teamRefusal` (default: all). */
export default function SessionStartFailureDevScreen() {
    const params = useLocalSearchParams<{ cause?: string }>();
    if (params.cause === 'catalog' || params.cause === 'launch' || params.cause === 'workspace' || params.cause === 'teamModel'
        || params.cause === 'unreadableKey' || params.cause === 'sharedUnreadableKey') return <ComposerStartFailureSpecimen cause={params.cause} />;
    const cause = CAUSES.find(value => value === params.cause) ?? 'all';
    return <SessionStartFailureSpecimen cause={cause} />;
}
