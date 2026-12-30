import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { DecisionHistorySpecimen } from '@/components/dev/inbox/DecisionHistorySpecimen';

/** Dev-only: the Inbox's History. `?state=populated|partial|empty|loading&decision=photo|spelling|push|discount|delete|old`. */
export default function InboxHistoryDevScreen() {
    const params = useLocalSearchParams<{ state?: string; decision?: string }>();
    const state = (['partial', 'empty', 'loading'] as const).find(name => name === params.state) ?? 'populated';
    return <DecisionHistorySpecimen state={state} decision={params.decision ?? null} />;
}
