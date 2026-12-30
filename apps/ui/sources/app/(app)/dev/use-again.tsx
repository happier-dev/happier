import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { UseAgainSpecimen } from '@/components/dev/crews/UseAgainSpecimen';

/** Dev-only: Use again on a finished Session. `?frame=menu|menu-unrecorded|crew|crew-left-out|preset`. */
export default function UseAgainDevScreen() {
    const params = useLocalSearchParams<{ frame?: string }>();
    return <UseAgainSpecimen frame={typeof params.frame === 'string' ? params.frame : 'menu'} />;
}
