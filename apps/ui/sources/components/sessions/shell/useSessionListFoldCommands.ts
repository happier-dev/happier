import * as React from 'react';

import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { buildSessionListCollapseKey } from '@/sync/domains/session/listing/sessionListCollapseState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { collapsedGroupsState } from '@/sync/domains/state/disclosureUiState';
import { t } from '@/text';

import { resolveSessionListHeaderCollapseKey, resolveSessionListHeaderViewState } from './resolveSessionListHeaderViewState';
import type { SessionListProjectHeaderViewModel } from './sessionListProjectHeaderViewModels';

/**
 * The one writer for a Sessions-list group's fold: the device-local key qualified by the list's context
 * (Home/Account/Team, archive, layout, space). The group chevron, the reports disclosure and the mounted
 * fold command all write here; `session.list.collapsedGroups` reads and replaces the same store.
 */
export function writeSessionListGroupCollapsed(contextKey: string, groupKey: string, collapsed: boolean): void {
    collapsedGroupsState.set(buildSessionListCollapseKey(contextKey, groupKey), collapsed);
}

const EMPTY_COMMANDS: readonly CurrentUiContextLocalCommand[] = Object.freeze([]);
const NO_HEADERS: readonly SessionListIndexItem[] = Object.freeze([]);

/**
 * Publishes a fold or unfold command for each group header the mounted list draws (P5 U3), reached through
 * `ui.current_context.read` → `ui.current_context.command.invoke`. A command sets its one group key and
 * leaves every other choice alone. A list that is not presented publishes nothing.
 */
export function useSessionListFoldCommands(input: Readonly<{
    headers?: Readonly<{
        items: readonly SessionListIndexItem[];
        collapsedKeys: Readonly<Record<string, boolean>>;
        projectHeaderViewModelByGroupKey: ReadonlyMap<string, SessionListProjectHeaderViewModel>;
    }>;
    /** A presenter passes only the branches it draws. */
    leads?: Readonly<{
        items: readonly SessionListIndexItem[];
        collapsed: Readonly<Record<string, boolean>>;
        setCollapsed: (key: string, value: boolean) => void;
        title: (item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }>) => string | undefined;
    }>;
    collapseContextKey: string;
    active: boolean;
}>): void {
    const { headers, leads, collapseContextKey, active } = input;
    // Only the drawn headers, their titles and fold state decide the published commands.
    const groups = React.useMemo(() => {
        if (!active || !headers) return [];
        const { items = NO_HEADERS, collapsedKeys, projectHeaderViewModelByGroupKey } = headers;
        const seen = new Set<string>();
        const next: Array<Readonly<{ collapseKey: string; title: string; collapsed: boolean }>> = [];
        for (const item of items) {
            if (item.type !== 'header') continue;
            let collapseKey: string;
            let title: string;
            if (item.headerKind === 'folder') {
                collapseKey = resolveSessionListHeaderCollapseKey(item, projectHeaderViewModelByGroupKey);
                title = item.title;
            } else {
                const view = resolveSessionListHeaderViewState({ item, collapsedKeys, projectHeaderViewModelByGroupKey,
                    translateServerHeader: (server) => t('sessionsList.serverHeader', { server }) });
                if (!view) continue;
                collapseKey = view.collapseKey;
                title = view.kind === 'project' ? view.displayTitle : view.title;
            }
            if (!title || seen.has(collapseKey)) continue;
            seen.add(collapseKey);
            next.push({ collapseKey, title, collapsed: collapsedKeys[collapseKey] === true });
        }
        return next;
    }, [active, headers]);
    const commands = React.useMemo((): readonly CurrentUiContextLocalCommand[] => {
        if (!active) return EMPTY_COMMANDS;
        const result = groups.map(group => {
            const operation = group.collapsed ? 'expand' : 'collapse';
            return {
                key: `session.list.group.${operation}:${group.collapseKey}`,
                title: `${t(`common.${operation}`)} · ${group.title}`,
                invoke: () => writeSessionListGroupCollapsed(collapseContextKey, group.collapseKey, !group.collapsed),
            };
        });
        for (const item of leads?.items ?? NO_HEADERS) {
            if (item.type !== 'session' && item.type !== 'workflow_run') continue;
            const key = buildSessionListIndexNodeId(item);
            const collapsed = leads?.collapsed[key];
            if (collapsed === undefined) continue;
            const title = leads?.title(item);
            if (!title) continue;
            const operation = collapsed ? 'expand' : 'collapse';
            result.push({
                key: `session.list.group.${operation}:${key}`,
                title: `${t(`common.${operation}`)} · ${title}`,
                invoke: () => leads?.setCollapsed(key, !collapsed),
            });
        }
        return result;
    }, [active, collapseContextKey, groups, leads]);
    // Unchanged titles keep their command addresses; the definitions owner dedupes by key and title.
    useCurrentUiContextLocalCommands(commands, { contextKey: collapseContextKey });
}
