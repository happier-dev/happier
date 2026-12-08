import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { MachinePickerStatesSpecimen } from '@/components/dev/machines/MachinePickerStatesSpecimen';

/** Dev-only: the composer's machine picker (machine-pick-1204 group A). `?scene=cols|error`. */
export default function MachinePickerStatesDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <MachinePickerStatesSpecimen scene={params.scene ?? 'cols'} />;
}
