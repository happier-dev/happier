import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ConnectedEditorSpecimen } from '@/components/dev/connectedEditor/ConnectedEditorSpecimen';

/** Dev-only: a document open in the person's own editor. `?state=opening|open|closing|saved|unreachable|changed|…`. */
export default function ConnectedEditorDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    return <ConnectedEditorSpecimen state={params.state ?? 'opening'} />;
}
