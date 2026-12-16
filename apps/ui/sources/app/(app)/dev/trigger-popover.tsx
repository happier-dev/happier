import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isTriggerPopoverSpecimenScene, TriggerPopoverSpecimen } from '@/components/dev/workflows/TriggerPopoverSpecimen';

/** Dev-only: the trigger popover. `?scene=daily|hourly|new|pull-request|alert|digest|custody-hosted|custody-home|custody-own|custody-team|custody-channels`, and for `pull-request` the approval profile on it, its set or its workflow: `&profile=|set=|workflow=settings|<profile id>`. */
export default function TriggerPopoverDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; profile?: string; set?: string; workflow?: string }>();
    const chosen = (value: string | undefined) => value === 'settings' ? null : value;
    const approvals = { profile: chosen(params.profile), set: chosen(params.set), workflow: chosen(params.workflow) };
    return <TriggerPopoverSpecimen scene={isTriggerPopoverSpecimenScene(params.scene) ? params.scene : 'daily'} approvals={approvals} />;
}
