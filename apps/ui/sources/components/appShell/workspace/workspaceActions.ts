import { WORKSPACE_ACTION_INPUT_SCHEMAS, type WorkspaceActionId, type WorkspaceTabsListOutput, type WorkspaceClosedTabsListOutput, type WorkspaceFileOpenInput, type WorkspaceTabAddress, type PaneTabAddress } from '@happier-dev/protocol/actions/workspaceActionFamily';
import type { z } from 'zod/mini';
import type { AdmittedClientActionContext } from '@happier-dev/protocol/actions/actionExecutor';
import type { SplitCanvasHostControls } from '../splitCanvas/components/SplitCanvasHost';
import { createWorkspaceEmptyTab, selectWorkspaceClosableTabIds, type ClosedWorkspaceTab, type WorkspaceState } from './workspaceState';
import type { createWorkspaceNavigationAdapter } from './workspaceNavigationAdapter';
import { createWorkspaceSplit } from './workspaceSplit';
import type { FileFindSeedHandoff } from '../panes/fileFindSeedHandoff';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkspaceFileLink } from '@/utils/url/sessionFileDeepLink';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { readProjectFileRouteTarget } from '@/components/projects/detail/projectRouteState';
import { readDestinationSessionAddress } from '../destinations/compactAppDestinationCatalog';
import { requestOpenResourceOutcome, resolveWorkspaceFileResource, type OpenResourceContext } from '@/utils/url/openResource';
import type { getDesktopAppWindowTabPresentations, getDesktopAppWindowWorkspaceLayouts } from '@/desktop/window/appWindowRuntime';

type WorkspaceActionOwner = Readonly<Pick<WorkspaceTabAddress, 'serverId' | 'accountId' | 'layoutId'>>;
type WorkspaceListTab = WorkspaceTabsListOutput['tabs'][number];

function belongsToOwner(address: WorkspaceTabAddress, owner: WorkspaceActionOwner | undefined): boolean {
    return owner !== undefined && address.serverId === owner.serverId && address.accountId === owner.accountId
        && address.layoutId === owner.layoutId;
}

function encodeKeyPart(value: string): string {
    return `${value.length}:${value}`;
}

function sameTabAddress(first: WorkspaceTabAddress, second: WorkspaceTabAddress): boolean {
    if (first.kind !== second.kind
        || first.serverId !== second.serverId
        || first.accountId !== second.accountId
        || first.layoutId !== second.layoutId) {
        return false;
    }
    return first.kind === 'workspaceTab'
        ? first.tabId === (second as Extract<WorkspaceTabAddress, { kind: 'workspaceTab' }>).tabId
        : first.scopeId === (second as Extract<WorkspaceTabAddress, { kind: 'paneTab' }>).scopeId
            && first.tabKey === (second as Extract<WorkspaceTabAddress, { kind: 'paneTab' }>).tabKey;
}

function tabAddressKey(address: WorkspaceTabAddress): string {
    return address.kind === 'workspaceTab'
        ? `w|${encodeKeyPart(address.serverId)}|${encodeKeyPart(address.accountId)}|${encodeKeyPart(address.layoutId)}|${encodeKeyPart(address.tabId)}`
        : `p|${encodeKeyPart(address.serverId)}|${encodeKeyPart(address.accountId)}|${encodeKeyPart(address.layoutId)}|${encodeKeyPart(address.scopeId)}|${encodeKeyPart(address.tabKey)}`;
}

function destinationRefKey(target: WorkspaceState['tabs'][string]['target']): string {
    const keys = Object.keys(target.params);
    if (keys.length === 0) return `d|${encodeKeyPart(target.kind)}`;
    if (keys.length === 1) {
        const key = keys[0]!;
        return `d|${encodeKeyPart(target.kind)}|${encodeKeyPart(key)}=${encodeKeyPart(target.params[key]!)}`;
    }
    keys.sort();
    let out = `d|${encodeKeyPart(target.kind)}`;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        out += `|${encodeKeyPart(key)}=${encodeKeyPart(target.params[key]!)}`;
    }
    return out;
}

function listTabKey(tab: WorkspaceListTab): string {
    return tab.address ? tabAddressKey(tab.address) : tab.id;
}

export type WorkspaceActionOutcome = Readonly<{ ok: true }> | WorkspaceTabsListOutput | WorkspaceClosedTabsListOutput
    | Readonly<{ ok: true; url: string }>
    | Readonly<{ ok: false; errorCode: string; error: string }>;
type ParsedWorkspaceRequest = {
    [Id in WorkspaceActionId]: Readonly<{ actionId: Id; data: z.output<(typeof WORKSPACE_ACTION_INPUT_SCHEMAS)[Id]> }>;
}[WorkspaceActionId];

export function workspaceActionFailure(errorCode: string): WorkspaceActionOutcome {
    return { ok: false, errorCode, error: errorCode };
}

function selectWorkspaceTabsToCloseParsed(state: WorkspaceState, request: ParsedWorkspaceRequest, owner?: WorkspaceActionOwner): Readonly<{
    groupId: string;
    tabIds: readonly string[];
}> | null {
    if (request.actionId === 'workspace.tabs.close_all') {
        const groupId = request.data.groupId ?? state.focusedGroupId;
        const group = state.groups[groupId];
        return group ? { groupId, tabIds: selectWorkspaceClosableTabIds(state, groupId, group.tabIds) } : null;
    }
    if (request.actionId !== 'workspace.tabs.close' && request.actionId !== 'workspace.tabs.close_others'
        && request.actionId !== 'workspace.tabs.close_left' && request.actionId !== 'workspace.tabs.close_right') return null;
    const address = request.actionId === 'workspace.tabs.close' ? request.data.address : undefined;
    if (address && (address.kind !== 'workspaceTab' || !belongsToOwner(address, owner))) return null;
    const tabId = address?.kind === 'workspaceTab' ? address.tabId : request.data.tabId;
    if (!tabId) return null;
    const group = Object.values(state.groups).find(candidate => candidate.tabIds.includes(tabId));
    if (!group) return null;
    if (request.actionId === 'workspace.tabs.close') return { groupId: group.id, tabIds: [tabId] };
    const index = group.tabIds.indexOf(tabId);
    const candidates = request.actionId === 'workspace.tabs.close_others' ? group.tabIds.filter(id => id !== tabId)
        : request.actionId === 'workspace.tabs.close_left' ? group.tabIds.slice(0, index) : group.tabIds.slice(index + 1);
    return { groupId: group.id, tabIds: selectWorkspaceClosableTabIds(state, group.id, candidates) };
}

/** The guard and effect consume the same admitted pane selection and pinned policy. */
export function selectWorkspaceTabsToClose(state: WorkspaceState, actionId: WorkspaceActionId, parameters: unknown, owner?: WorkspaceActionOwner): Readonly<{
    groupId: string;
    tabIds: readonly string[];
}> | null {
    const parsed = WORKSPACE_ACTION_INPUT_SCHEMAS[actionId].safeParse(parameters);
    if (!parsed.success) return null;
    return selectWorkspaceTabsToCloseParsed(state, { actionId, data: parsed.data } as ParsedWorkspaceRequest, owner);
}

export function projectWorkspaceTabsList(state: WorkspaceState, windowTabs: readonly WorkspaceListTab[] = [], owner?: WorkspaceActionOwner): WorkspaceTabsListOutput {
    const splits: WorkspaceTabsListOutput['splits'] = [];
    const collectSplits = (node: WorkspaceState['root']) => {
        if (node.kind !== 'split') return;
        splits.push({ id: node.id, axis: node.axis, ratio: node.ratio, firstNodeId: node.first.id, secondNodeId: node.second.id });
        collectSplits(node.first); collectSplits(node.second);
    };
    collectSplits(state.root);
    const hasWindowTabs = windowTabs.length > 0;
    const byId = hasWindowTabs ? new Map(windowTabs.map(tab => [listTabKey(tab), tab])) : null;
    const tabs: WorkspaceListTab[] = [];
    const groups: WorkspaceTabsListOutput['groups'] = [];
    const localIds = hasWindowTabs ? new Set<string>() : null;
    for (const groupId in state.groups) {
        if (!Object.hasOwn(state.groups, groupId)) continue;
        const group = state.groups[groupId]!;
        groups.push({ id: group.id, tabIds: [...group.tabIds], activeTabId: group.activeTabId });
        for (let i = 0; i < group.tabIds.length; i += 1) {
            const id = group.tabIds[i]!;
            const tab = state.tabs[id]!;
            const row: WorkspaceListTab = {
                id: tab.id,
                groupId: group.id,
                target: { kind: tab.target.kind, params: { ...tab.target.params } },
                ...(owner ? { address: { kind: 'workspaceTab' as const, ...owner, tabId: tab.id } } : {}),
                pinned: tab.pinned,
                preview: tab.preview,
                ...(tab.presentation ? { presentation: tab.presentation } : {}),
            };
            if (byId !== null) {
                const key = listTabKey(row);
                localIds!.add(key);
                const windowTab = byId.get(key);
                tabs.push(windowTab?.presentation ? { ...row, presentation: windowTab.presentation } : row);
            } else {
                tabs.push(row);
            }
        }
    }
    if (hasWindowTabs && localIds !== null) {
        for (let i = 0; i < windowTabs.length; i += 1) {
            const tab = windowTabs[i]!;
            if (!localIds.has(listTabKey(tab))) tabs.push(tab);
        }
    }
    return { ok: true, tabs,
        groups,
        splits, rootNodeId: state.root.id, focusedGroupId: state.focusedGroupId, maximizedGroupId: state.maximizedGroupId,
    };
}

export type WorkspaceAppWindowActions = Readonly<{
    scope: Readonly<{ serverId: string; accountId: string }>;
    readWindows: () => NonNullable<WorkspaceTabsListOutput['windows']>;
    activateWindow: (windowId: string) => Promise<boolean>;
    readLayouts: () => ReturnType<typeof getDesktopAppWindowWorkspaceLayouts>;
    readPresentations: typeof getDesktopAppWindowTabPresentations;
    activateTab: (address: WorkspaceTabAddress, context?: AdmittedClientActionContext) => Promise<boolean>;
    returnTab: (address: WorkspaceTabAddress) => Promise<boolean>;
    closeTab: (address: WorkspaceTabAddress, context?: AdmittedClientActionContext) => Promise<boolean>;
    moveTab?: (address: WorkspaceTabAddress, targetGroupId: string, beforeTabId?: string | null,
        context?: AdmittedClientActionContext) => Promise<boolean>;
    openHref?: (href: string) => Promise<WorkspaceActionOutcome> | null;
}>;

function projectWorkspaceWindowLayouts(state: WorkspaceState, windows: WorkspaceAppWindowActions, owner?: WorkspaceActionOwner): WorkspaceTabsListOutput {
    const presentations = windows.readPresentations();
    const presentationsByTabId = new Map<string, (typeof presentations)[number][]>();
    for (const candidate of presentations) {
        const bucket = presentationsByTabId.get(candidate.tabId);
        if (bucket) bucket.push(candidate);
        else presentationsByTabId.set(candidate.tabId, [candidate]);
    }
    const sourcesByWindowId = new Map<string, Set<string>>();
    for (const tab of Object.values(state.tabs)) {
        const candidates = presentationsByTabId.get(tab.id);
        if (!candidates) continue;
        const target = { ...tab.target, params: { ...tab.target.params,
            serverId: tab.target.params.serverId ?? windows.scope.serverId,
            accountId: tab.target.params.accountId ?? windows.scope.accountId } };
        const presentation = candidates.find(candidate => candidate.serverId === target.params.serverId
            && candidate.accountId === target.params.accountId
            && (!owner || candidate.layoutId === owner.layoutId));
        if (!presentation) continue;
        const bucket = sourcesByWindowId.get(presentation.windowId);
        const key = destinationRefKey(target);
        if (bucket) bucket.add(key);
        else sourcesByWindowId.set(presentation.windowId, new Set([key]));
    }
    // A moved source and its mounted body are one public tab; a retargeted body remains distinct.
    const layouts = windows.readLayouts().map(({ windowId, layout }) => {
        const windowSourceKeys = sourcesByWindowId.get(windowId);
        if (!windowSourceKeys) return { windowId, layout };
        return { windowId, layout: { ...layout,
            tabs: layout.tabs.filter(tab => !('target' in tab) || !windowSourceKeys.has(destinationRefKey(tab.target))),
        } };
    });
    const result = projectWorkspaceTabsList(state, [], owner);
    result.windows = windows.readWindows();
    for (const tab of result.tabs) {
        if (!('target' in tab)) continue;
        const candidates = presentationsByTabId.get(tab.id);
        if (!candidates) continue;
        const serverId = tab.address?.serverId ?? tab.target.params.serverId ?? windows.scope.serverId;
        const accountId = tab.address?.accountId ?? tab.target.params.accountId ?? windows.scope.accountId;
        const layoutId = tab.address?.layoutId;
        const presentation = candidates.find(candidate => candidate.serverId === serverId
            && candidate.accountId === accountId
            && candidate.layoutId === layoutId);
        if (presentation) tab.presentation = { windowId: presentation.windowId, focused: presentation.focused };
    }
    const localIds = new Set(result.tabs.map(listTabKey));
    for (const { windowId, layout } of layouts) {
        const appended = layout.tabs.filter(tab => !localIds.has(listTabKey(tab)));
        const groupId = (id: string) => `window:${JSON.stringify([windowId, id])}`;
        const appendedIds = new Set<string>();
        const paneGroupIds = new Set<string>();
        for (const tab of appended) {
            appendedIds.add(tab.id);
            if ('target' in tab) {
                result.tabs.push({ ...tab, groupId: groupId(tab.groupId) });
            } else {
                paneGroupIds.add(tab.groupId);
                result.tabs.push(tab);
            }
        }
        for (const group of layout.groups) {
            const keptTabIds = group.tabIds.filter(id => appendedIds.has(id));
            if (keptTabIds.length === 0) continue;
            result.groups.push({ ...group, id: paneGroupIds.has(group.id) ? group.id : groupId(group.id),
                tabIds: keptTabIds });
        }
    }
    return result;
}

function workspaceWindowMoveGroup(layouts: ReturnType<typeof getDesktopAppWindowWorkspaceLayouts>, address: WorkspaceTabAddress, requestedGroupId: string): string {
    for (const { windowId, layout } of layouts) {
        if (!layout.tabs.some(tab => tab.address && belongsToOwner(tab.address, address))) continue;
        const group = layout.groups.find(candidate => `window:${JSON.stringify([windowId, candidate.id])}` === requestedGroupId);
        if (group) return group.id;
    }
    return requestedGroupId;
}

/** Thin intent adapter. Navigation, preview policy, layout admission and persistence keep their existing owners. */
export function createWorkspaceActionAdapter(input: Readonly<{
    getState: () => WorkspaceState;
    navigation: ReturnType<typeof createWorkspaceNavigationAdapter>;
    readCanvas: () => SplitCanvasHostControls | null;
    createId: () => string;
    /** Mounted clients project history labels through the same live destination-title owner. */
    readClosedTitle?: (entry: ClosedWorkspaceTab) => string | null;
    phone?: boolean;
    /** Read the focused host at invocation time, sharing the person-facing resource resolver. */
    readResourceContext?: () => OpenResourceContext;
    /** The registered foreground Session driver owns silent file-pane positioning. */
    openFileInPlace?: (file: WorkspaceFileOpenInput, tabId?: string) => boolean;
    chatFind?: Readonly<{ handoff: FileFindSeedHandoff; resolveAuthority(serverId: string): ServerAccountScopeLifetime | null }>;
    owner?: WorkspaceActionOwner;
    panes?: Readonly<{
        listTabs: () => readonly WorkspaceListTab[];
        activateTab: (address: PaneTabAddress) => void;
        closeTab: (address: PaneTabAddress) => Promise<boolean>;
        moveTab: (address: PaneTabAddress, targetGroupId: string, beforeTabId?: string | null) => Promise<boolean>;
    }>;
    appWindows?: WorkspaceAppWindowActions;
}>) {
    const presentedParsed = (request: ParsedWorkspaceRequest, context?: AdmittedClientActionContext): Promise<WorkspaceActionOutcome> | null => {
        const windows = input.appWindows;
        if (request.actionId === 'workspace.tabs.open' && request.data.resource) {
            const { resource } = request.data;
            if (resource.kind === 'workspace_file') {
                const scope = context?.serverId && context.runtimeAccountId
                    ? { serverId: context.serverId, accountId: context.runtimeAccountId } : undefined;
                const file = resolveWorkspaceFileResource(resource, scope);
                return Promise.resolve(file ? execute(request.actionId, { ...request.data, resource: undefined, file }, context)
                    : workspaceActionFailure('workspace_destination_unavailable'));
            }
            return requestOpenResourceOutcome(resource, input.readResourceContext?.()).then(outcome =>
                outcome.status === 'inApp' ? { ok: true as const }
                    : workspaceActionFailure(outcome.status === 'external'
                        ? 'workspace_resource_opened_external' : 'workspace_destination_unavailable'));
        }
        if (!windows && !input.panes) return null;
        if (request.actionId === 'workspace.tabs.open' && request.data.href) return windows?.openHref?.(request.data.href) ?? null;
        if (request.actionId !== 'workspace.tabs.activate' && request.actionId !== 'workspace.tabs.close'
            && request.actionId !== 'workspace.tabs.move') return null;
        if (request.actionId === 'workspace.tabs.activate' && request.data.windowId) {
            return (async () => windows && await windows.activateWindow(request.data.windowId!)
                ? { ok: true as const } : workspaceActionFailure('workspace_tab_not_found'))();
        }
        if (request.actionId === 'workspace.tabs.move' && input.phone) return Promise.resolve(workspaceActionFailure('workspace_operation_unavailable'));
        const explicit = request.data.address;
        if (explicit?.kind === 'paneTab') {
            const panes = input.panes;
            const pane = panes?.listTabs().find(tab => tab.address && sameTabAddress(tab.address, explicit));
            if (!panes || !pane || pane.presentation) {
                if (!windows) return Promise.resolve(workspaceActionFailure('workspace_tab_not_found'));
                return (async (): Promise<WorkspaceActionOutcome> => {
                    if (request.actionId === 'workspace.tabs.activate') return await windows.activateTab(explicit, context)
                        ? { ok: true } : workspaceActionFailure('workspace_tab_not_found');
                    if (request.actionId === 'workspace.tabs.close') return await windows.closeTab(explicit, context)
                        ? { ok: true } : workspaceActionFailure('workspace_navigation_cancelled');
                    return windows.moveTab
                        ? await windows.moveTab(explicit, request.data.targetGroupId, request.data.beforeTabId, context)
                            ? { ok: true } : workspaceActionFailure('workspace_navigation_cancelled')
                        : workspaceActionFailure('workspace_operation_unavailable');
                })();
            }
            return (async (): Promise<WorkspaceActionOutcome> => {
                if (request.actionId === 'workspace.tabs.activate') { panes.activateTab(explicit); return { ok: true }; }
                if (request.actionId === 'workspace.tabs.close') return await panes.closeTab(explicit)
                    ? { ok: true } : workspaceActionFailure('workspace_navigation_cancelled');
                return await panes.moveTab(explicit, request.data.targetGroupId, request.data.beforeTabId)
                    ? { ok: true } : workspaceActionFailure('workspace_group_not_found');
            })();
        }
        if (!windows) return null;
        const tabId = explicit?.tabId ?? request.data.tabId;
        if (!tabId) return null;
        const state = input.getState();
        const local = !explicit || belongsToOwner(explicit, input.owner);
        const tab = local ? state.tabs[tabId] : undefined;
        const localAddress = tab && input.owner ? { kind: 'workspaceTab' as const, ...input.owner, tabId } : undefined;
        const selectedAddress = explicit ?? localAddress;
        const layouts = windows.readLayouts();
        let shown: WorkspaceListTab | undefined;
        for (let i = 0; i < layouts.length && shown === undefined; i += 1) {
            const layoutTabs = layouts[i]!.layout.tabs;
            for (let j = 0; j < layoutTabs.length; j += 1) {
                const candidate = layoutTabs[j]!;
                if ('target' in candidate && (selectedAddress
                    ? candidate.address !== undefined && sameTabAddress(candidate.address, selectedAddress)
                    : candidate.id === tabId)) {
                    shown = candidate;
                    break;
                }
            }
        }
        const shownTarget = shown && 'target' in shown ? shown.target : undefined;
        const target = tab?.target ?? shownTarget;
        const address = selectedAddress ?? shown?.address ?? { kind: 'workspaceTab' as const, tabId,
            serverId: target?.params.serverId ?? windows.scope.serverId,
            accountId: target?.params.accountId ?? windows.scope.accountId, layoutId: input.owner?.layoutId ?? 'main' };
        const placed = windows.readPresentations().some(candidate => candidate.tabId === tabId
            && candidate.serverId === address.serverId && candidate.accountId === address.accountId
            && candidate.layoutId === address.layoutId);
        // The window list names a full window's own layout too; a tab in this layout is elsewhere only once moved out.
        const elsewhere = placed || (tab ? tab.presentation : shown?.presentation) !== undefined;
        if ((local || !explicit) && !elsewhere) return null;
        if (request.actionId === 'workspace.tabs.move' && local && !state.groups[request.data.targetGroupId]) {
            return Promise.resolve(workspaceActionFailure('workspace_group_not_found'));
        }
        return (async (): Promise<WorkspaceActionOutcome> => {
            if (request.actionId === 'workspace.tabs.activate') return await windows.activateTab(address, context)
                ? { ok: true } : workspaceActionFailure('workspace_tab_not_found');
            if (request.actionId === 'workspace.tabs.close') {
                if (!await windows.closeTab(address, context)) return workspaceActionFailure('workspace_navigation_cancelled');
                const source = local ? Object.values(input.getState().groups).find(group => group.tabIds.includes(tabId)) : undefined;
                if (source) input.navigation.closeTab(source.id, tabId);
                return { ok: true };
            }
            if (!local) return windows.moveTab
                ? await windows.moveTab(address, workspaceWindowMoveGroup(layouts, address, request.data.targetGroupId), request.data.beforeTabId, context)
                    ? { ok: true } : workspaceActionFailure('workspace_navigation_cancelled')
                : workspaceActionFailure('workspace_operation_unavailable');
            if (!await windows.returnTab(address)) return workspaceActionFailure('workspace_navigation_cancelled');
            const source = Object.values(input.getState().groups).find(group => group.tabIds.includes(tabId));
            if (!source) return workspaceActionFailure('workspace_tab_not_found');
            input.navigation.dispatch({ type: 'moveTab', tabId, sourceGroupId: source.id, targetGroupId: request.data.targetGroupId,
                ...(request.data.beforeTabId === undefined ? {} : { beforeTabId: request.data.beforeTabId }) });
            return { ok: true };
        })();
    };
    const presented = (actionId: WorkspaceActionId, parameters: unknown, context?: AdmittedClientActionContext): Promise<WorkspaceActionOutcome> | null => {
        if (!input.appWindows && !input.panes && actionId !== 'workspace.tabs.open') return null;
        const parsed = WORKSPACE_ACTION_INPUT_SCHEMAS[actionId].safeParse(parameters);
        if (!parsed.success) return null;
        return presentedParsed({ actionId, data: parsed.data } as ParsedWorkspaceRequest, context);
    };
    const execute = (actionId: WorkspaceActionId, parameters: unknown, context?: AdmittedClientActionContext): WorkspaceActionOutcome | Promise<WorkspaceActionOutcome> => {
        const parsed = WORKSPACE_ACTION_INPUT_SCHEMAS[actionId].safeParse(parameters);
        if (!parsed.success) return workspaceActionFailure('invalid_parameters');
        // The indexed schema validated exactly this action's input; preserve that correlation for narrowing.
        const request = { actionId, data: parsed.data } as ParsedWorkspaceRequest;
        if (input.appWindows || input.panes || actionId === 'workspace.tabs.open') {
            const windowResult = presentedParsed(request, context);
            if (windowResult) return windowResult;
        }
        const address = 'address' in request.data ? request.data.address : undefined;
        if (address && (address.kind !== 'workspaceTab' || !belongsToOwner(address, input.owner))) {
            return workspaceActionFailure('workspace_tab_not_found');
        }
        if (request.actionId === 'workspace.files.link.get') return { ok: true, url: buildWorkspaceFileLink(request.data) };
        // File addressing enters the incumbent href path after strict ingress validation.
        const normalized = request.actionId === 'workspace.tabs.open' && request.data.file
            ? { ...request, data: { ...request.data,
                href: `${buildWorkspaceFileLink(request.data.file)}&fileOpenAs=${request.data.mode === 'newTab' || request.data.mode?.startsWith('split') ? 'pinned' : 'preview'}`
                    + (request.data.file.blame === undefined ? '' : `&blameRequest=${encodeURIComponent(input.createId())}`),
            } }
            : request;
        const { actionId: parsedActionId, data } = normalized;
        if (input.phone && (parsedActionId === 'workspace.tabs.move' || parsedActionId.startsWith('workspace.groups.')
            || parsedActionId === 'workspace.split' || parsedActionId === 'workspace.resize'
            || (parsedActionId === 'workspace.tabs.open' && (!('href' in data) || !data.href
                || ('mode' in data && data.mode?.startsWith('split')))))) {
            return workspaceActionFailure('workspace_operation_unavailable');
        }
        const state = input.getState();
        if (parsedActionId === 'workspace.tabs.closed.list') return { ok: true, tabs: state.recentlyClosed.map(entry => {
            const title = input.readClosedTitle ? input.readClosedTitle(entry) : entry.fallbackTitle;
            return { id: entry.tab.id, target: { kind: entry.tab.target.kind, params: { ...entry.tab.target.params } }, pinned: entry.tab.pinned,
                ...(title == null ? {} : { title }),
            };
        }) };
        if (parsedActionId === 'workspace.tabs.reopen') return input.navigation.reopenTab('tabId' in data ? data.tabId : undefined)
            ? { ok: true } : workspaceActionFailure('workspace_closed_tab_not_found');
        const requestedGroupId = 'groupId' in data && data.groupId ? data.groupId : undefined;
        const tabId = address?.kind === 'workspaceTab' ? address.tabId : 'tabId' in data ? data.tabId : undefined;
        const source = tabId ? Object.values(state.groups).find((group) => group.tabIds.includes(tabId)) : state.groups[requestedGroupId ?? state.focusedGroupId];
        const groupId = requestedGroupId ?? source?.id ?? state.focusedGroupId;
        if (tabId && !source) return workspaceActionFailure('workspace_tab_not_found');
        if ('groupId' in data && data.groupId && !state.groups[data.groupId]) return workspaceActionFailure('workspace_group_not_found');
        switch (parsedActionId) {
            case 'workspace.tabs.list': {
                const result = input.appWindows ? projectWorkspaceWindowLayouts(state, input.appWindows, input.owner)
                    : projectWorkspaceTabsList(state, [], input.owner);
                const listed = new Set(result.tabs.map(listTabKey));
                result.tabs.push(...(input.panes?.listTabs() ?? []).filter(tab => !listed.has(listTabKey(tab))));
                return result;
            }
            case 'workspace.tabs.open':
                if ('href' in data && data.href) {
                    const mode = 'mode' in data && data.mode ? data.mode : 'newTab';
                    const reuseExisting = 'reuseExisting' in data ? data.reuseExisting ?? true : true;
                    const direction = mode === 'splitLeft' ? 'left' : mode === 'splitRight' ? 'right'
                        : mode === 'splitUp' ? 'up' : mode === 'splitDown' ? 'down' : null;
                    const measurement = direction
                        ? input.readCanvas()?.readSplitMeasurement(groupId, direction) : null;
                    if (direction && !measurement) {
                        return workspaceActionFailure('workspace_layout_unmeasured');
                    }
                    let cancelFind: (() => void) | undefined;
                    if (data.find) {
                        const target = input.navigation.resolveOpenTarget(data.href);
                        const findTarget = data.find.target;
                        const serverId = findTarget.kind === 'native-message' ? target?.params.serverId : findTarget.serverId;
                        const authority = serverId ? input.chatFind?.resolveAuthority(serverId) : null;
                        if (!input.chatFind || !authority?.isCurrent()
                            || (target?.params.accountId && target.params.accountId !== authority.scope.accountId)) {
                            return workspaceActionFailure('workspace_find_unavailable');
                        }
                        if (findTarget.kind === 'native-message') {
                            if (target?.kind !== 'session' || !target.params.id) return workspaceActionFailure('workspace_find_unavailable');
                            cancelFind = input.chatFind.handoff.stageChat({ sessionId: target.params.id,
                                serverId: authority.scope.serverId, accountId: authority.scope.accountId }, { ...data.find, target: findTarget }, authority);
                        } else {
                            const isSession = findTarget.kind === 'session-file';
                            const sessionAddress = target ? readDestinationSessionAddress(target) : null;
                            const addressedFile = isSession
                                ? sessionAddress && target ? parseSessionPaneUrlState(target.params)?.details : null
                                : target?.kind === 'project' ? readProjectFileRouteTarget(target.params) : null;
                            if (addressedFile?.kind !== 'file' || addressedFile.path !== findTarget.path
                                || (isSession ? sessionAddress?.sessionId !== findTarget.sessionId
                                    : target?.kind !== 'project' || target.params.workspaceRefId !== findTarget.workspaceRefId)
                                || (target?.params.serverId && target.params.serverId !== findTarget.serverId)
                                || authority.scope.serverId !== findTarget.serverId) return workspaceActionFailure('workspace_find_unavailable');
                            cancelFind = input.chatFind.handoff.stage({ host: isSession ? 'session' : 'project',
                                id: isSession ? findTarget.sessionId : findTarget.workspaceRefId,
                                accountId: authority.scope.accountId, scope: { serverId: findTarget.serverId,
                                    machineId: findTarget.machineId, rootPath: findTarget.rootPath }, path: findTarget.path },
                            { query: data.find.query, options: data.find.options ?? { matchCase: false, regex: false },
                                target: { kind: 'file', path: findTarget.path, ...(findTarget.anchor ? { anchor: findTarget.anchor } : {}) } }, authority);
                        }
                        if (!authority.isCurrent()) { cancelFind?.(); return workspaceActionFailure('workspace_find_unavailable'); }
                    }
                    try {
                        if (data.present === false) {
                            if (!data.file || !input.openFileInPlace?.(data.file, tabId)) {
                                cancelFind?.();
                                return workspaceActionFailure('workspace_file_pane_unavailable');
                            }
                            return { ok: true };
                        }
                        if (!input.navigation.openHref(data.href, {
                            ...(tabId ? { tabId } : {}),
                            ...('groupId' in data && data.groupId ? { groupId: data.groupId } : {}),
                            ...('beforeTabId' in data ? { beforeTabId: data.beforeTabId } : {}),
                            mode, reuseExisting,
                            // A phone's rail keeps the tab the file was opened from.
                            ...(input.phone && mode === 'preview' && !tabId && !('replace' in data && data.replace) ? { retainSourceTab: true } : {}),
                            ...('replace' in data ? { replace: data.replace } : {}),
                            ...(measurement ? { availableSizePx: measurement.availableSizePx, minimumFirstSizePx: measurement.minimumExistingSizePx } : {}),
                        })) { cancelFind?.(); return workspaceActionFailure('workspace_destination_unavailable'); }
                    } catch (error) { cancelFind?.(); throw error; }
                } else {
                    if (tabId) return workspaceActionFailure('invalid_parameters');
                    input.navigation.dispatch({ type: 'openTab', groupId, tab: createWorkspaceEmptyTab(input.createId()),
                        ...('beforeTabId' in data ? { beforeTabId: data.beforeTabId } : {}),
                    });
                }
                break;
            case 'workspace.tabs.activate':
                if (!tabId || !source) return workspaceActionFailure('workspace_tab_not_found');
                input.navigation.activateTab(source.id, tabId);
                break;
            case 'workspace.tabs.close':
                if (!tabId || !source) return workspaceActionFailure('workspace_tab_not_found');
                input.navigation.closeTab(source.id, tabId);
                break;
            case 'workspace.tabs.close_others':
            case 'workspace.tabs.close_left':
            case 'workspace.tabs.close_right':
            case 'workspace.tabs.close_all': {
                const selection = selectWorkspaceTabsToCloseParsed(state, request, input.owner);
                if (!selection) return workspaceActionFailure('workspace_group_not_found');
                input.navigation.closeTabs(selection.groupId, selection.tabIds);
                break;
            }
            case 'workspace.tabs.pin':
                if (tabId && 'pinned' in data) input.navigation.dispatch({ type: 'setPinned', tabId, pinned: data.pinned });
                break;
            case 'workspace.tabs.move':
                if (!tabId || !source || !('targetGroupId' in data) || !state.groups[data.targetGroupId]) return workspaceActionFailure('workspace_group_not_found');
                input.navigation.dispatch({ type: 'moveTab', tabId, sourceGroupId: source.id, targetGroupId: data.targetGroupId,
                    ...('beforeTabId' in data ? { beforeTabId: data.beforeTabId } : {}),
                });
                break;
            case 'workspace.tabs.reorder':
                if (!tabId || !source) return workspaceActionFailure('workspace_tab_not_found');
                if ('index' in data) {
                    if (data.index >= source.tabIds.length) return workspaceActionFailure('workspace_tab_index_out_of_range');
                    input.navigation.dispatch({ type: 'reorderTab', groupId: source.id, tabId, index: data.index });
                } else if ('beforeTabId' in data) {
                    input.navigation.dispatch({ type: 'reorderTab', groupId: source.id, tabId, beforeTabId: data.beforeTabId });
                }
                break;
            case 'workspace.groups.focus': input.navigation.dispatch({ type: 'focusGroup', groupId }); break;
            case 'workspace.groups.maximize':
                if (state.maximizedGroupId !== groupId) input.navigation.dispatch({ type: 'toggleMaximize', groupId });
                break;
            case 'workspace.groups.restore': input.navigation.dispatch({ type: 'restoreMaximize' }); break;
            case 'workspace.split': {
                if (!source || !('direction' in data)) return workspaceActionFailure('workspace_group_not_found');
                const measurement = input.readCanvas()?.readSplitMeasurement(groupId, data.direction);
                if (!measurement) return workspaceActionFailure('workspace_layout_unmeasured');
                const action = createWorkspaceSplit(state, { groupId, ...(tabId ? { tabId } : {}), direction: data.direction,
                    ...measurement, createId: input.createId });
                if (!action) return workspaceActionFailure('workspace_split_unavailable');
                input.navigation.dispatch(action);
                break;
            }
            case 'workspace.resize':
                if (!('splitId' in data) || !('ratio' in data) || !input.readCanvas()?.resizeSplit(data.splitId, data.ratio)) return workspaceActionFailure('workspace_layout_unmeasured');
                break;
        }
        return { ok: true };
    };
    return Object.assign(execute, { presented });
}
