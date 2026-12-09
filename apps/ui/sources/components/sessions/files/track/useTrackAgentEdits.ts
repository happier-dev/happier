import * as React from 'react';

import { useAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { readDetailsWorkspaceActiveTabKey } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { listDetailsWorkspaceGroupIds } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSplitCanvas';
import {
    getOwnDetailsWorkspaceRecordEntry,
    type PaneDetailsState,
} from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardShortcutHandlers } from '@/keyboard/runtime';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';

import { createTrackAgentEditsController, type TrackAgentEditsEffects, type TrackWrite } from './trackAgentEditsController';

const NO_KEYBOARD_HANDLERS: KeyboardShortcutHandlers = Object.freeze({});

function filePath(resource: unknown): string | null {
    if (!resource || typeof resource !== 'object') return null;
    const value = resource as Record<string, unknown>;
    return value.kind === 'file' && typeof value.path === 'string' ? value.path : null;
}

function readTrackDetailsFilePaths(details: PaneDetailsState | null | undefined): Readonly<{
    activePath: string | null;
    previewPath: string | null;
}> {
    if (!details) return { activePath: null, previewPath: null };
    const activeTabKey = readDetailsWorkspaceActiveTabKey(details);
    const activeTab = activeTabKey ? getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, activeTabKey) : undefined;
    const activePath = activeTab && !activeTab.presentation ? filePath(activeTab.resource) : null;
    const groupIds = listDetailsWorkspaceGroupIds(details.root);
    const focusedGroupId = (details.focusedGroupId && getOwnDetailsWorkspaceRecordEntry(details.groupsById, details.focusedGroupId))
        ? details.focusedGroupId
        : (groupIds.find((id) => getOwnDetailsWorkspaceRecordEntry(details.groupsById, id)) ?? null);
    const focusedGroup = focusedGroupId ? getOwnDetailsWorkspaceRecordEntry(details.groupsById, focusedGroupId) : undefined;
    let previewPath: string | null = null;
    if (focusedGroup) {
        for (const key of focusedGroup.tabKeys) {
            const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, key);
            if (tab && !tab.presentation && tab.isPreview && !tab.isPinned) {
                previewPath = filePath(tab.resource);
                break;
            }
        }
    }
    return { activePath, previewPath };
}

export type TrackFileOpen = (
    target: Readonly<SessionAddress & { kind: 'session'; path: string }>,
    options: Readonly<{ intent: 'preview'; present: false; anchorSource: 'file' }>,
    programmaticToken: symbol,
) => void;

/**
 * The scope composition supplies P3's useSessionLiveFileWrites result and P4's dirty-path set.
 * The hook consumes those authorities; it does not derive tool state or editor dirtiness.
 */
export function useTrackAgentEdits(params: Readonly<{
    scopeId: string;
    sessionAddress: SessionAddress;
    /** Foreground scope availability; deliberately independent of agent/session activity. */
    active: boolean;
    sessionActive: boolean;
    writes: ReadonlyMap<string, TrackWrite>;
    dirtyPaths: ReadonlySet<string>;
    reducedMotion: boolean;
    revealRegion: TrackAgentEditsEffects['revealRegion'];
    /** Bound to useWorkspaceFileOpener().open by the scope composition; it owns async outcomes. */
    openFile: TrackFileOpen;
}>) {
    const { activePath, previewPath } = useAppPaneContext((value) => (
        readTrackDetailsFilePaths(value.state.scopes[params.scopeId]?.details)
    ));
    const [enabled, setEnabled] = useLocalSettingMutable('filesTrackAgentEdits');
    const current = React.useRef(params);
    current.current = params;
    const addressKey = sessionAddressKey(params.sessionAddress);
    const controller = React.useMemo(() => createTrackAgentEditsController({
        // The open carries no anchor: the File page resolves the region and scrolls there on Track's reveal.
        openPreview: (target, token) => {
            current.current.openFile({ kind: 'session', ...current.current.sessionAddress, path: target.path }, {
                intent: 'preview', present: false, anchorSource: 'file',
            }, token);
        },
        revealRegion: (...args) => current.current.revealRegion(...args),
        reducedMotion: () => current.current.reducedMotion,
    }), [addressKey, params.scopeId]);
    React.useLayoutEffect(() => {
        controller.update({ enabled, sessionActive: params.sessionActive, sessionId: params.sessionAddress.sessionId, writes: params.writes,
            dirtyPaths: params.dirtyPaths, activePath, previewPath });
    }, [activePath, controller, enabled, params.dirtyPaths, params.sessionActive, params.sessionAddress.sessionId, params.writes, previewPath]);
    const snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
    const toggle = React.useCallback(() => setEnabled(!enabled), [enabled, setEnabled]);
    const keyboardHandlers = React.useMemo(
        () => (params.active ? { 'files.track.toggle': toggle } : NO_KEYBOARD_HANDLERS),
        [params.active, toggle],
    );
    useKeyboardShortcutHandlers(keyboardHandlers);
    return React.useMemo(() => ({ ...snapshot, setEnabled, toggle, pause: controller.pause, resume: controller.resume }),
        [controller, setEnabled, snapshot, toggle]);
}

export type TrackAgentEditsModel = ReturnType<typeof useTrackAgentEdits>;
