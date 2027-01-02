import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import type { z } from 'zod/mini';
import type { WorkspaceFileOpenInput, WorkspaceFileTarget, WorkspaceFindSeedSchema } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { isActionTurnedOffErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { executeWorkspaceUiAction, openWorkspaceHrefOrElse, presentWorkspaceDestinationUnavailable, resolveWorkspaceUiActionOutcome } from '@/components/appShell/workspace/workspaceActionRuntime';
import { useWorkspaceFileNavigationCapabilities } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { Href } from 'expo-router';
import { resolveHref } from 'expo-router/build/link/href';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { setTranscriptJumpHighlight, type TranscriptJumpHighlightRowIdentity } from '@/components/sessions/transcript/navigation/transcriptJumpHighlightStore';
import { useOptionalAppPaneContext, useOptionalPaneFocusReturnOwner } from '@/components/appShell/panes/AppPaneContext';
import { usePaneRegion } from '@/components/appShell/panes/paneRegion';
import { readResourcePaneScopeId } from '@/components/appShell/panes/paneScopeIdentity';
import { useOptionalDetailsRegionTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionFileDetailsTab } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { useDestinationInstanceIdentity } from '@/components/appShell/workspace/destinationInstanceContext';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { areSessionAddressesEqual, normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveFileDetailsRootPath, workspaceFileDetailsTabKey } from '@/components/appShell/panes/details/fileDetailsTab';
import { buildCapturedWorkspaceFileLink, type CapturedWorkspaceFileTarget } from '@/utils/url/sessionFileDeepLink';

export type WorkspaceFileOpenTarget = WorkspaceFileTarget & Readonly<{ path: string }>;
export type WorkspaceFileOpenOrigin = Readonly<{
    focusReturnRef?: FocusReturnRef;
    transcript?: TranscriptJumpHighlightRowIdentity;
}>;
export type WorkspaceFileOpenOptions = Readonly<Pick<WorkspaceFileOpenInput, 'anchor' | 'anchorSource' | 'view' | 'viewer' | 'blame' | 'changesScope' | 'rootPath' | 'filePosition'> & {
    intent?: 'preview' | 'pinned' | 'beside';
    present?: boolean;
    find?: z.infer<typeof WorkspaceFindSeedSchema>;
    signal?: AbortSignal;
    origin?: WorkspaceFileOpenOrigin;
    /** Placement succeeded, not just a deferred approval: a caller may now reveal the retained pane. */
    onOpened?: () => void;
}>;
/** True accepts (including deferred approval); false cannot open; null is cancelled or already presented. */
export type WorkspaceFileOpen = (target: WorkspaceFileOpenTarget, options?: WorkspaceFileOpenOptions) => Promise<boolean | null>;

/** A repository row with no workspace-relative path still has a working-tree diff. */
export function useRepositoryTreeWorkingTreeNavigation(target: WorkspaceFileTarget | null) {
    const { open } = useWorkspaceFileOpener();
    return React.useMemo(() => target ? {
        resolve: (path: string, rootPath: string): WorkspaceFileOpenInput => ({
            target, path, rootPath, view: 'changes', changesScope: { kind: 'workingTree' },
        }),
        open: ({ target, path, rootPath, view, changesScope }: WorkspaceFileOpenInput, intent: 'preview' | 'pinned') => {
            void open({ ...target, path }, { rootPath, view, changesScope, intent });
        },
    } : undefined, [open, target]);
}

/**
 * Every file entry point enters the same Action policy and mounted navigation owner, except a Details page's
 * open of a file of its own Session, which the pane's Details admission places like the page's other links.
 */
export function useWorkspaceFileOpener({ notifyIfUnavailable = false }: Readonly<{ notifyIfUnavailable?: boolean }> = {}) {
    const { canOpen, phone } = useWorkspaceFileNavigationCapabilities();
    const router = useDestinationRouter();
    const focusReturnOwner = useOptionalPaneFocusReturnOwner();
    // Identity and navigation only: a focus or visibility change does not render the opener's host.
    const instance = useDestinationInstanceIdentity();
    const instanceKey = instance?.tabId ?? null;
    const destinationNavigation = instance?.navigation;
    // The route carries the file into Details without the column it was opened from, so the opener
    // names it first; the pane layout keeps Details off that column (details lab opener rule).
    const paneRegion = usePaneRegion();
    const paneContext = useOptionalAppPaneContext(value => ({ dispatch: value.dispatch, getReadState: value.getReadState }));
    const paneDispatch = paneContext?.dispatch;
    const getPaneReadState = paneContext?.getReadState;
    const openInDetails = useOptionalDetailsRegionTabOpener();
    const openApproval = React.useCallback((href: Href) => {
        if (destinationNavigation) destinationNavigation.push(href);
        else fireAndForget(openWorkspaceHrefOrElse(resolveHref(href), () => router.push(href)), { tag: 'useWorkspaceFileOpener.openApproval' });
    }, [destinationNavigation, router]);
    const open = React.useCallback(async (target: WorkspaceFileOpenTarget, options?: WorkspaceFileOpenOptions): Promise<boolean | null> => {
        if (options?.signal?.aborted) return null;
        // A phone shows one page at a time: a hardware keyboard's Open beside opens the file there.
        if (phone && options?.intent === 'beside') options = { ...options, intent: 'preview' };
        if (options?.rootPath) {
            const scopeId = target.kind === 'session' ? createSessionPaneScopeId(target.sessionId, target.serverId)
                : buildProjectPaneScopeId(target.workspaceRefId, target.serverId);
            options = { ...options, rootPath: resolveFileDetailsRootPath(options.rootPath, scopeId) };
        }
        const { path, ...address } = target;
        // A file opened from a Details page of its own Session (go to definition, the next change) is a
        // Details open like the page's other links: the pane's one Details admission places it, so a phone
        // gives it its own Session tab and a wide layout keeps it in the pane.
        if (paneRegion === 'details' && openInDetails && target.kind === 'session' && options?.present !== false
            && options?.intent !== 'beside' && !options?.find) {
            const tab = createSessionFileDetailsTab({ path,
                ...(options?.rootPath ? { rootPath: options.rootPath } : {}),
                ...(options?.anchor ? { anchor: options.anchor } : {}),
                ...(options?.anchorSource ? { anchorSource: options.anchorSource } : {}),
                ...(options?.view ? { view: options.view } : {}),
                ...(options?.viewer ? { viewer: options.viewer } : {}),
                ...(options?.filePosition ? { filePosition: options.filePosition } : {}),
                ...(options?.blame === undefined ? {} : { blame: options.blame }),
                ...(options?.changesScope ? { changesScope: options.changesScope } : {}),
            });
            if (tab && openInDetails(createSessionPaneScopeId(target.sessionId, target.serverId, instanceKey), tab,
                { intent: options?.intent ?? 'default' }, 'heldScopeOnly')) {
                options?.onOpened?.();
                return true;
            }
        }
        if (!canOpen) {
            if (!notifyIfUnavailable) return false;
            await presentWorkspaceDestinationUnavailable(path);
            return null;
        }
        // Global Go to file has no destination instance. Capture its exact retained Session
        // before opening the compact File route; the Session consumes this origin on Back.
        const compactSourceScope = phone && !instanceKey && typeof document !== 'undefined' && target.kind === 'session'
            && options?.present !== false ? getPaneReadState?.().activeScopeId : null;
        const compactReturnScope = compactSourceScope && target.kind === 'session'
            && readResourcePaneScopeId(compactSourceScope) === createSessionPaneScopeId(target.sessionId, target.serverId)
            ? compactSourceScope : null;
        if (paneDispatch && options?.present !== false && (paneRegion === 'main' || paneRegion === 'side')) {
            const scopeId = target.kind === 'project'
                ? buildProjectPaneScopeId(target.workspaceRefId, target.serverId, instanceKey)
                : createSessionPaneScopeId(target.sessionId, target.serverId, instanceKey);
            paneDispatch({ type: 'recordDetailsOpener', scopeId, origin: paneRegion });
        }
        const result = await executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: {
            file: { target: address, path,
                ...(options?.rootPath ? { rootPath: options.rootPath } : {}),
                ...(options?.anchor ? { anchor: options.anchor } : {}),
                ...(options?.anchorSource ? { anchorSource: options.anchorSource } : {}),
                ...(options?.view ? { view: options.view } : {}),
                ...(options?.viewer ? { viewer: options.viewer } : {}),
                ...(options?.filePosition ? { filePosition: options.filePosition } : {}),
                ...(options?.blame === undefined ? {} : { blame: options.blame }),
                ...(options?.changesScope ? { changesScope: options.changesScope } : {}),
            },
            mode: options?.intent === 'beside' ? 'splitRight' : options?.intent === 'pinned' ? 'newTab' : 'preview',
            ...(options?.present === undefined ? {} : { present: options.present }),
            ...(options?.present === false && instanceKey ? { tabId: instanceKey } : {}),
            ...(options?.find ? { find: options.find } : {}),
        }, ...(options?.signal ? { signal: options.signal } : {}) }, openApproval, path);
        const opened = result.ok && !ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success;
        if (opened) options?.onOpened?.();
        const origin = options?.origin;
        const transcript = origin?.transcript;
        // A transcript knows its exact retained instance. Cross-session/project callers
        // do not invent an instance or attach their focus to an unrelated destination.
        if (opened && options?.present !== false && origin && target.kind === 'session' && transcript?.sessionAddress
            && areSessionAddressesEqual(transcript.sessionAddress, normalizeSessionAddress(target.serverId, target.sessionId))) {
            const scopeId = createSessionPaneScopeId(target.sessionId, target.serverId, instanceKey);
            focusReturnOwner?.recordDetailsTabOrigin(scopeId, workspaceFileDetailsTabKey(path, options?.rootPath), {
                focusReturnRef: origin.focusReturnRef,
                onReturn: kind => { if (kind === 'route') setTranscriptJumpHighlight(transcript); },
            }, phone ? 'route' : 'pane');
        } else if (opened && compactReturnScope) {
            focusReturnOwner?.recordDetailsTabOrigin(compactReturnScope, workspaceFileDetailsTabKey(path, options?.rootPath), {}, 'route');
        }
        // The Action owner has already explained Off. Settling quietly keeps
        // Search from covering that typed refusal with a second generic error.
        return !result.ok && isActionTurnedOffErrorCode(result.errorCode) ? null : resolveWorkspaceUiActionOutcome(result);
    }, [canOpen, focusReturnOwner, getPaneReadState, instanceKey, notifyIfUnavailable, openApproval, openInDetails, paneDispatch, paneRegion, phone]);
    const openCaptured = React.useCallback(async (target: CapturedWorkspaceFileTarget): Promise<boolean | null> => {
        if (!canOpen) return false;
        const result = await executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: {
            href: buildCapturedWorkspaceFileLink(target), mode: 'newTab',
        } }, openApproval);
        return !result.ok && isActionTurnedOffErrorCode(result.errorCode) ? null : resolveWorkspaceUiActionOutcome(result);
    }, [canOpen, openApproval]);
    return React.useMemo(() => ({ open, openCaptured, canOpen }), [open, openCaptured, canOpen]);
}
