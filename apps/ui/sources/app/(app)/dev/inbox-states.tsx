import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { InboxStatesSpecimen } from '@/components/dev/inbox/InboxStatesSpecimen';

/** Dev-only: Inbox states through the real Inbox content. */
export default function InboxStatesDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; detail?: string }>();
    const scene = (['failed', 'signIn', 'signInBusy', 'signInFailed', 'managedComputer', 'number', 'numberBack', 'questions', 'questionsOldest', 'machineCause', 'machineCauseRepaired', 'accountCause', 'accountCauseSignedIn'] as const).find(name => name === params.scene) ?? 'mentions';
    return <InboxStatesSpecimen scene={scene} detail={params.detail === '1'} />;
}
