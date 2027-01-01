import * as React from 'react';
import {
    ArtifactSharedFolderListResponseV1AnswerSchema,
    type ArtifactSharedFolderListResponseV1,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginUiResourceReadAuthorityLost } from '@happier-dev/plugin-ui/advanced';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';

type Folders = ArtifactSharedFolderListResponseV1['folders'];
type Snapshot = Readonly<{
    key: string;
    folders: Folders;
    pending: boolean;
    failure: ActionExecuteFailure | null;
}>;
const EMPTY_FOLDERS: Folders = [];

/** Project info reads one server-owned summary through the shared-folder Action; hidden tabs do no reads. */
export function useProjectSharedFolders(serverId: string, projectKey: string | null) {
    const execution = useMountedActionExecution(serverId);
    const presented = useLayoutPresentationActive();
    const scope = execution.binding?.scope ?? null;
    const key = JSON.stringify([scope?.serverId, scope?.accountId, projectKey]);
    const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
    const [refresh, setRefresh] = React.useState(0);
    const reload = useEventCallback(() => setRefresh(value => value + 1));
    const execute = execution.execute;

    React.useEffect(() => {
        if (!presented || !projectKey) return;
        const controller = new AbortController();
        setSnapshot(previous => ({ key, folders: previous?.key === key ? previous.folders : EMPTY_FOLDERS,
            pending: true, failure: previous?.key === key ? previous.failure : null }));
        const settle = (folders: Folders | null, failure: ActionExecuteFailure | null) => {
            if (controller.signal.aborted) return;
            const authorityLost = failure && isPluginUiResourceReadAuthorityLost({
                freshness: 'unknown', pending: 'idle', subscription: 'ended',
                error: { code: failure.errorCode, message: failure.error ?? '' },
            });
            setSnapshot(previous => ({ key, folders: folders
                ? retainDeep(previous?.key === key ? previous.folders : undefined, folders)
                : !authorityLost && previous?.key === key ? previous.folders : EMPTY_FOLDERS,
                pending: false, failure }));
        };
        void execute(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.list, { projectKey, includeSummary: '1' }, {
            signal: controller.signal,
        }).then(result => {
            if (!result.ok) { settle(null, result); return; }
            const parsed = ArtifactSharedFolderListResponseV1AnswerSchema.safeParse(result.result);
            if (parsed.success) settle(parsed.data.folders, null);
            else settle(null, { ok: false, errorCode: 'invalid_action_output', error: t('errors.operationFailed') });
        }).catch((error: unknown) => settle(null, isActionExecuteFailure(error) ? error
            : { ok: false, errorCode: error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code : 'action_failed', error: t('errors.operationFailed') }));
        return () => controller.abort();
    }, [execute, key, presented, projectKey, refresh]);

    // A Project or Account retarget withdraws the previous private names before the replacement read settles.
    const current = snapshot?.key === key ? snapshot : null;
    return { scope, folders: current?.folders ?? EMPTY_FOLDERS, pending: current?.pending ?? projectKey !== null,
        failure: current?.failure ?? null, reload };
}
