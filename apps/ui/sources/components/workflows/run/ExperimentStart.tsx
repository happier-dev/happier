import * as React from 'react';
import type { ExperimentStartSeed } from '@/components/experiments/experimentStartDraft';
import type { BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';

import type { ExperimentOfferedVersions } from '@/components/experiments/experimentStartDraft';
import { findExperimentStarter } from '@/components/experiments/experimentStarter';
import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import { useWorkflowCatalogEntry, useWorkflowCatalogStart } from './useWorkflowCatalogStart';

type ExperimentStartProps = Readonly<{
    /** What this place already knows, as inputs of the starter; the window asks for the rest. */
    known?: Parameters<typeof useWorkflowCatalogStart>[0]['initialValues'];
    /** Versions of `target` that can be compared. They may come while the window is open: it offers them from then on. */
    offeredVersions?: ExperimentOfferedVersions;
    experimentSeed?: ExperimentStartSeed;
    target?: WorkflowAuthoringTarget;
    serverId: string | null;
    onClose: () => void;
}>;

/** "Try to improve it", from any place in the App: the experiments starter through its ordinary start review. Mount it to open it. */
export function ExperimentStart(props: ExperimentStartProps): React.ReactElement | null {
    const starter = React.useMemo(findExperimentStarter, []);
    return starter ? <StarterReview {...props} starter={starter} /> : null;
}

function StarterReview(props: ExperimentStartProps & Readonly<{ starter: BuiltinWorkflowCatalogEntryV1 }>) {
    const entry = useWorkflowCatalogEntry(props.starter);
    return useWorkflowCatalogStart({ entry, serverId: props.serverId, open: true, onClose: props.onClose, initialValues: props.known, experimentSeed: props.experimentSeed, initialTarget: props.target, offeredVersions: props.offeredVersions }).review;
}
