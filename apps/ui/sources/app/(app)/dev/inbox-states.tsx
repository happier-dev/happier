import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { InboxStatesSpecimen } from '@/components/dev/inbox/InboxStatesSpecimen';

/** Dev-only: Inbox notice and mention states through the real Inbox content. `?scene=mentions|failed|signIn|signInBusy|signInFailed|managedComputer`. */
export default function InboxStatesDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    const scene = (['failed', 'signIn', 'signInBusy', 'signInFailed', 'managedComputer', 'questions', 'questionsOldest'] as const).find(name => name === params.scene) ?? 'mentions';
    return <InboxStatesSpecimen scene={scene} />;
}
