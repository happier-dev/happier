import type { ReactElement, ReactNode } from 'react';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { WorkerKeptArtifactAddressV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type ReturnedArtifactPreviewProps = Readonly<{
  results: readonly WorkerKeptArtifactAddressV1[];
  /** The Task they came back to: a returned Review or document opens with it. */
  task?: TaskResourceAddressV1;
  /** Shown if none of the editions has a preview. */
  fallback?: ReactNode;
  /** All of `results` at once, one large and the others to choose from (lab 13-8). `fallback` stands where none is a picture. */
  gallery?: Readonly<{
    /** What the choice is about, for a screen reader. */
    label: string;
    /** The words beside each of `results`, in its order. */
    items: readonly Readonly<{ title: string; say?: string; onOpen: () => void }>[];
    openLabel: string;
    triedHeading: string;
    /** Where it stands, beside what was tried. */
    stands?: ReactNode;
    narrow: boolean;
  }>;
}>;

/** The host draws the exact returned edition after opening it for the current reader. */
export function ReturnedArtifactPreview(props: ReturnedArtifactPreviewProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  return <>{host?.renderReturnedArtifactPreview?.(props) ?? props.fallback}</>;
}
