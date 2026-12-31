import type { ReactElement, ReactNode } from 'react';
import type { WorkerKeptArtifactAddressV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type ReturnedArtifactPreviewProps = Readonly<{
  results: readonly WorkerKeptArtifactAddressV1[];
  /** Shown if none of the editions has a preview. */
  fallback?: ReactNode;
}>;

/** The host draws the exact returned edition after opening it for the current reader. */
export function ReturnedArtifactPreview(props: ReturnedArtifactPreviewProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  return <>{host?.renderReturnedArtifactPreview?.(props) ?? props.fallback}</>;
}
