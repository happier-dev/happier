import * as React from 'react';

import { resolvePublishRemoteFromSnapshot } from '@/scm/operations/remoteTarget';
import { runSessionScmMutation } from '@/scm/operations/runSessionScmMutation';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { storage } from '@/sync/domains/state/storage';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { sessionScmRemotePublish } from '@/sync/ops';
import { isScmActionNotRun } from '@/sync/ops/scm/scmActionInvocation';
import { t } from '@/text';

type UsePublishBranchActionInput = Readonly<{
    sessionId?: string;
    serverId?: string;
    snapshot?: ScmWorkingSnapshot | null;
    writeEnabled?: boolean;
    disabled?: boolean;
}>;

type UsePublishBranchActionResult = Readonly<{
    canPublish: boolean;
    publishBusy: boolean;
    publishBranch: () => Promise<boolean>;
}>;

/**
 * Push a branch that has no tracking branch yet, and set one. It runs through the one session SCM write executor
 * as a push, so progress, index-lock recovery and a refused push appear in the Git pane's outcome line.
 */
export function usePublishBranchAction(input: UsePublishBranchActionInput): UsePublishBranchActionResult {
    const { serverId, snapshot } = input;
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    const repoPath = snapshot?.repo.rootPath?.trim() ? snapshot.repo.rootPath : null;
    const publishRemote = resolvePublishRemoteFromSnapshot(snapshot);
    const canPublish = Boolean(
        sessionId
        && input.writeEnabled === true
        && input.disabled !== true
        && snapshot?.capabilities?.writeRemotePublish === true
        && snapshot.repo.isRepo === true
        && snapshot.branch.detached !== true
        && snapshot.branch.head
        && !snapshot.branch.upstream
        && publishRemote,
    );
    const [publishBusy, setPublishBusy] = React.useState(false);

    const publishBranch = React.useCallback(async (): Promise<boolean> => {
        if (!canPublish || publishBusy || !publishRemote) return false;
        setPublishBusy(true);
        try {
            const result = await runSessionScmMutation({
                state: storage.getState(),
                sessionId,
                serverId,
                operation: 'push',
                cwd: repoPath,
                run: (call) => sessionScmRemotePublish(sessionId, { remote: publishRemote }, serverId, call),
                fallbackError: t('files.branchMenu.publish.failed'),
                refreshAfterMutation: () => scmStatusSync.invalidateFromMutationAndAwait(sessionId, serverId),
            });
            return result.started && result.response !== 'cancelled'
                && !isScmActionNotRun(result.response) && result.response.success;
        } finally {
            setPublishBusy(false);
        }
    }, [canPublish, publishBusy, publishRemote, repoPath, serverId, sessionId]);

    return React.useMemo(() => ({ canPublish, publishBusy, publishBranch }), [canPublish, publishBranch, publishBusy]);
}
