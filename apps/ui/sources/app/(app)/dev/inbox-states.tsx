import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { InboxStatesSpecimen } from '@/components/dev/inbox/InboxStatesSpecimen';
import { SeparateUsersProblemSpecimen, isSeparateUsersProblem } from '@/components/dev/inbox/SeparateUsersProblemSpecimen';

/** Dev-only: Inbox states through the real Inbox content, and what stops setting up separate users in its review and in Activity (`?scene=preview-programs`). */
export default function InboxStatesDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; detail?: string }>();
    if (isSeparateUsersProblem(params.scene)) return <SeparateUsersProblemSpecimen state={params.scene} />;
    const scene = (['failed', 'signIn', 'signInBusy', 'signInFailed', 'managedComputer', 'number', 'numberBack', 'numberSealed', 'numberShared', 'numberHourly', 'numberCheck', 'way', 'questions', 'questionsOldest', 'helperQuestions', 'helperQuestionsOverview', 'machineCause', 'machineCauseRepaired', 'accountCause', 'accountCauseSignedIn'] as const).find(name => name === params.scene) ?? 'mentions';
    return <InboxStatesSpecimen scene={scene} detail={params.detail === '1'} />;
}
