import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { PAGE_EDITOR_STATES, PageEditorSpecimen } from '@/components/dev/deployments/PageEditorSpecimen';

/** Dev-only: changing a live page and pointing at what is counted, over a drawn page. `?state=<one of PAGE_EDITOR_STATES>`. */
export default function PageEditorDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    const state = PAGE_EDITOR_STATES.find((candidate) => candidate === params.state) ?? 'empty';
    return <PageEditorSpecimen key={state} state={state} />;
}
