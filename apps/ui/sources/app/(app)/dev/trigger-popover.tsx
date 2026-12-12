import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isTriggerPopoverSpecimenScene, TriggerPopoverSpecimen } from '@/components/dev/workflows/TriggerPopoverSpecimen';

/** Dev-only: the trigger popover. `?scene=daily|hourly|new|alert|digest|custody-hosted|custody-home|custody-own|custody-team|custody-channels`. */
export default function TriggerPopoverDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <TriggerPopoverSpecimen scene={isTriggerPopoverSpecimenScene(params.scene) ? params.scene : 'daily'} />;
}
