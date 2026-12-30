import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { InboxStatesSpecimen } from '@/components/dev/inbox/InboxStatesSpecimen';

/** Dev-only: Inbox states through the real Inbox content. */
export default function InboxStatesDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    const scene = (['failed', 'signIn', 'signInBusy', 'signInFailed', 'managedComputer', 'failedStep', 'questions', 'questionsOldest'] as const).find(name => name === params.scene) ?? 'mentions';
    return <InboxStatesSpecimen scene={scene} />;
}
