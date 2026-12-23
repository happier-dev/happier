import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { listHiddenHomeSetupSteps } from './homeHubLayout';
import { useHomeHubArtifactLayout } from './useHomeHubArtifactLayout';

export type HomeSetupDismissals = Readonly<{ hasSnapshot: boolean; settled: boolean; hidden: ReadonlySet<string>; dismiss(stepId: string): Promise<void> }>;
/** Setup and layout edit the same mode-aware Home Artifact through one semantic Action. */
export function useHomeSetupDismissals(): HomeSetupDismissals {
    const { layout, status, hasSnapshot, dispatch } = useHomeHubArtifactLayout();
    const settled = hasSnapshot || status !== 'loading';
    const ids = useShallow(listHiddenHomeSetupSteps)(layout);
    const hidden = React.useMemo(() => new Set(ids), [ids]);
    const dismiss = React.useCallback((stepId: string) => dispatch({ kind: 'setup_visibility', stepId, hidden: true }), [dispatch]);
    return React.useMemo(() => ({ hasSnapshot, settled, hidden, dismiss }), [hasSnapshot, settled, hidden, dismiss]);
}
