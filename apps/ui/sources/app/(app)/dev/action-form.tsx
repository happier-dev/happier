import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { PortableActionFormSpecimen } from '@/components/dev/actions/PortableActionFormSpecimen';
import { SavedReviewImportFormSpecimen } from '@/components/dev/actions/SavedReviewImportFormSpecimen';

/**
 * Dev-only: the shared Action form for a released portable Account Action (`?variant=note|failed|use-this-device`), or Import saved
 * review's catalog fields (`?variant=saved-review`).
 */
export default function ActionFormDevScreen() {
  const params = useLocalSearchParams<{ variant?: string }>();
  if (params.variant === 'saved-review') return <SavedReviewImportFormSpecimen />;
  return <PortableActionFormSpecimen variant={params.variant ?? 'note'} />;
}
