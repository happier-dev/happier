import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { KeepAsBotSpecimen } from '@/components/dev/bots/KeepAsBotSpecimen';

/** Dev-only: "Keep it as a Bot?". `?scene=laptop|crew|bare|refused`; a phone is the same address in a narrow window. */
export default function KeepAsBotDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <KeepAsBotSpecimen scene={typeof params.scene === 'string' ? params.scene : undefined} />;
}
