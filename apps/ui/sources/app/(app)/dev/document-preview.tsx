import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { DocumentPreviewSpecimen } from '@/components/dev/documentPreviews/DocumentPreviewSpecimen';

/** Dev-only: document previews from source on fixture reads. `?frame=tooLarge|zip`. */
export default function DocumentPreviewDevScreen() {
    const params = useLocalSearchParams<{ frame?: string }>();
    return <DocumentPreviewSpecimen frame={params.frame === 'zip' ? 'zip' : 'tooLarge'} />;
}
