import * as React from 'react';
import { getBuiltinWorkflowCatalogV1, type BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';

import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import { useWorkflowCatalogEntry, useWorkflowCatalogStart } from './useWorkflowCatalogStart';

type ExperimentStartProps = Readonly<{
    /** What this place already knows, as inputs of the starter; the window asks for the rest. */
    known?: Parameters<typeof useWorkflowCatalogStart>[0]['initialValues'];
    target?: WorkflowAuthoringTarget;
    serverId: string | null;
    onClose: () => void;
}>;

export function findExperimentStarter(): BuiltinWorkflowCatalogEntryV1 | undefined {
    return getBuiltinWorkflowCatalogV1().find((entry) => entry.id === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN);
}

/** "Try to improve it", from any place in the App: the experiments starter through its ordinary start review. Mount it to open it. */
export function ExperimentStart(props: ExperimentStartProps): React.ReactElement | null {
    const starter = React.useMemo(findExperimentStarter, []);
    return starter ? <StarterReview {...props} starter={starter} /> : null;
}

function StarterReview(props: ExperimentStartProps & Readonly<{ starter: BuiltinWorkflowCatalogEntryV1 }>) {
    const entry = useWorkflowCatalogEntry(props.starter);
    return useWorkflowCatalogStart({ entry, serverId: props.serverId, open: true, onClose: props.onClose, initialValues: props.known, initialTarget: props.target }).review;
}
