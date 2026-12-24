import * as React from 'react';

import { useLocalSearchParams } from 'expo-router';

import { EventHomeAppSpecimen, EventWatchersSpecimen } from '@/components/dev/automations/EventWatchersSpecimen';

/** Dev-only: the Event Automation editor with unavailable watchers, or (`?homeApp=1`) delivery through this Home's GitHub app. */
export default function EventWatchersDevScreen() {
    return useLocalSearchParams<{ homeApp?: string }>().homeApp ? <EventHomeAppSpecimen /> : <EventWatchersSpecimen />;
}
