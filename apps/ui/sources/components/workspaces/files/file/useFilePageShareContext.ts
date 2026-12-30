import * as React from 'react';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { WorkspaceFileOpenInput, WorkspaceFileTarget } from '@happier-dev/protocol/actions/workspaceActionFamily';

import { readMountedComposerPresentationSnapshot, subscribeComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { resolveWorkspaceRefById, resolveWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { useWorkspaceRefs } from '@/sync/store/hooks';
import { useMachineDisplayById } from '@/sync/domains/state/storage';

/** The addressed File supplies one link, composer and publication source to every header. */
export function useFilePageShareContext(input: Readonly<{
    scope: WorkspaceScopeBase;
    accountScope: ServerAccountScope | null;
    filePath: string;
    fileRootPath?: string;
    sessionId?: string | null;
    workspaceRefId?: string | null;
    targetKind?: 'session' | 'project';
    changesScope?: WorkspaceFileOpenInput['changesScope'];
    view?: WorkspaceFileOpenInput['view'];
}>) {
    const refs = useWorkspaceRefs();
    const resolution = input.workspaceRefId
        ? resolveWorkspaceRefById(refs, input.workspaceRefId, input.scope.serverId)
        : resolveWorkspaceRefByScope(refs, input.scope);
    const project = resolution.kind === 'resolved' ? resolution.ref : null;
    const projectId = input.workspaceRefId ?? project?.id;
    const sessionId = input.sessionId?.trim() || null;
    const sessionSource = input.targetKind === 'session' ? sessionId : null;
    const { serverId, machineId, rootPath } = input.scope;
    const target = React.useMemo<WorkspaceFileTarget | undefined>(() => sessionSource
        ? { kind: 'session', sessionId: sessionSource, serverId }
        : projectId ? { kind: 'project', workspaceRefId: projectId, serverId, machineId, rootPath } : undefined,
    [machineId, projectId, rootPath, serverId, sessionSource]);
    const linkInput: WorkspaceFileOpenInput | undefined = target ? {
        target,
        path: input.filePath,
        ...(input.changesScope ? { changesScope: input.changesScope } : {}),
        ...(input.view ? { view: input.view } : {}),
        ...(target.kind === 'session' && input.fileRootPath ? { rootPath: input.fileRootPath } : {}),
    } : undefined;
    const linkTarget = sessionSource || (input.targetKind === 'project' && input.workspaceRefId) ? target : undefined;
    const ref = React.useMemo<ComposerRefV1 | null>(() => sessionId ? { kind: 'session', sessionId } : null, [sessionId]);
    const scope = input.accountScope;
    const subscribe = React.useCallback((listener: () => void) => ref
        ? subscribeComposerPresentationTarget(ref, listener) : () => {}, [ref]);
    // Observe availability only: typing in the composer must not re-render the File page.
    const readAvailable = React.useCallback(() => Boolean(ref && scope
        && readMountedComposerPresentationSnapshot({ ref, scope })), [ref, scope]);
    const mounted = React.useSyncExternalStore(subscribe, readAvailable, readAvailable);
    const composer = mounted && scope && ref ? { scope, ref, workspace: input.scope } : null;
    const homeDir = useMachineDisplayById(machines => machines[input.scope.machineId]?.metadata?.homeDir ?? null);
    return { linkInput, linkTarget, composer, sourceSessionId: sessionSource, sourceProject: project,
        homeDir };
}
