import * as React from 'react';

import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { buildSessionListCollapseKey } from '@/sync/domains/session/listing/sessionListCollapseState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { collapsedGroupsState } from '@/sync/domains/state/disclosureUiState';
import { t } from '@/text';

import { resolveSessionListHeaderCollapseKey, resolveSessionListHeaderViewState } from './resolveSessionListHeaderViewState';
import type { SessionListProjectHeaderViewModel } from './sessionListProjectHeaderViewModels';

/**
 * Persists a fold choice under its device-local context key. Presenters select the same context
 * for disclosure and commands, including the shared Home and Account context for Folder branches.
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
        setCollapsed: (key: string, value: boolean) => void;
    }>;
    /** A presenter passes only the branches it draws. */
    branches?: Readonly<{
        items: readonly SessionListIndexItem[];
        collapsed: Readonly<Record<string, boolean>>;
        setCollapsed: (key: string, value: boolean) => void;
        title: (item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }>) => string | undefined;
        storageKey: (nodeId: string) => string | undefined;
    }>;
    collapseContextKey: string;
    active: boolean;
}>): void {
    const { headers, branches, collapseContextKey, active } = input;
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
        const result = headers ? groups.map(group => {
            const operation = group.collapsed ? 'expand' : 'collapse';
            return {
                key: `session.list.group.${operation}:${group.collapseKey}`,
                sharedEffectKey: branches?.storageKey(group.collapseKey),
                title: `${t(`common.${operation}`)} · ${group.title}`,
                invoke: () => headers.setCollapsed(group.collapseKey, !group.collapsed),
            };
        }) : [];
        if (!branches) return result;
        for (const item of branches.items) {
            // The sidebar's Folder commands were registered above with its group keys.
            if (item.type === 'header' && (headers || item.headerKind !== 'folder')) continue;
            const key = buildSessionListIndexNodeId(item);
            const collapsed = branches.collapsed[key];
            if (collapsed === undefined) continue;
            const title = item.type === 'header' ? item.title : branches.title(item);
            if (!title) continue;
            const operation = collapsed ? 'expand' : 'collapse';
            result.push({
                key: `session.list.group.${operation}:${key}`,
                sharedEffectKey: branches.storageKey(key),
                title: `${t(`common.${operation}`)} · ${title}`,
                invoke: () => branches.setCollapsed(key, !collapsed),
            });
        }
        return result;
    }, [active, branches, groups, headers]);
    // Mirrored branches carry the same qualified storage key into command composition.
    useCurrentUiContextLocalCommands(commands, { contextKey: collapseContextKey });
}
