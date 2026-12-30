import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { DecisionHistorySpecimen } from '@/components/dev/inbox/DecisionHistorySpecimen';

/** Dev-only: the Inbox's History. `?state=populated|partial|empty|loading&decision=photo|spelling|push|discount|delete|old&lead=off|on|loading|unavailable|fails&agent=Claude`; without `agent` the rule names none. */
export default function InboxHistoryDevScreen() {
    const params = useLocalSearchParams<{ state?: string; decision?: string; lead?: string; agent?: string }>();
    const state = (['partial', 'empty', 'loading'] as const).find(name => name === params.state) ?? 'populated';
    const lead = (['off', 'on', 'loading', 'unavailable', 'fails'] as const).find(name => name === params.lead) ?? null;
    return <DecisionHistorySpecimen state={state} decision={params.decision ?? null}
        lead={lead} leadAgent={params.agent ?? null} />;
}
