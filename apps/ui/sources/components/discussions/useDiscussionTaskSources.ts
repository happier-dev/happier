import * as React from 'react';
import { defaultDiscussionTaskTitleV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions';
import { buildTriageEntryPageV1, buildTriageEntryRouteSegmentV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1,
    type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';

export type DiscussionTaskSource = Readonly<{ title: string; href: string | null }>;

/** The Home stores only a general title for a Task's comments ("Task comments"): here they carry the Task's own name. */
export function readTaskDiscussionTitle(discussion: Readonly<{ title?: string | null; anchor?: DiscussionAnchorV1 | null }>,
    resolve: (entry: TriageEntryRefV1) => DiscussionTaskSource | null): string | null {
    const { anchor, title } = discussion;
    if (anchor?.kind !== 'task' || (title && title !== defaultDiscussionTaskTitleV1(anchor.entry))) return null;
    return resolve(anchor.entry)?.title || null;
}

type TaskSources = Readonly<Record<string, DiscussionTaskSource>>;
const NO_SOURCES: TaskSources = Object.freeze({});

/** The Account's shared Task list already holds every Task this person may read, and re-reads only the one that changed. */
export function useDiscussionTaskSources(accountLifetime: ServerAccountScopeLifetime | null, entries: readonly TriageEntryRefV1[], enabled: boolean) {
    const demanded = enabled && accountLifetime !== null && entries.length > 0;
    // A Task opens in the App's own Account only.
    const inAppScope = useAppShellPluginUiProjection(view => areServerAccountScopesEqual(view.accountLifetime?.scope, accountLifetime?.scope), demanded);
    const read = useAccountTaskInventory(demanded && inAppScope ? accountLifetime : null);
    const inventory = 'inventory' in read ? read.inventory : null;
    // Other Tasks change too; the thread is redrawn only for the ones it names.
    const retained = React.useRef(NO_SOURCES);
    const sources = React.useMemo(() => {
        if (!inventory) return NO_SOURCES;
        const { accountId } = inventory.scope;
        const titles = new Map(inventory.todos.map(task => [
            buildTaskAddressKeyV1({ ownerAccountId: task.ownerAccountId ?? accountId, taskId: task.id }), task.title]));
        const next: Record<string, DiscussionTaskSource> = {};
        for (const entry of entries) {
            const ownerAccountId = isInternalTaskReferenceV1(entry) ? internalTaskOwnerAccountIdV1(entry, accountId) : null;
            const title = ownerAccountId ? titles.get(buildTaskAddressKeyV1({ ownerAccountId, taskId: entry.entryId })) : undefined;
            if (title !== undefined) next[buildTriageEntryRouteSegmentV1(entry)] = {
                title, href: buildPluginAppPageRoutePath(buildTriageEntryPageV1(entry)) };
        }
        return retained.current = retainDeep(retained.current, next);
    }, [entries, inventory]);
    const resolve = React.useCallback((entry: TriageEntryRefV1): DiscussionTaskSource | null =>
        sources[buildTriageEntryRouteSegmentV1(entry)] ?? null, [sources]);
    const resolveEntryHref = React.useCallback((entry: TriageEntryRefV1) => {
        if (!enabled || !inAppScope) return null;
        if (isInternalTaskReferenceV1(entry)) return resolve(entry)?.href ?? null;
        return buildPluginAppPageRoutePath(buildTriageEntryPageV1(entry));
    }, [enabled, inAppScope, resolve]);
    return { resolve, resolveEntryHref, settled: read.status !== 'loading' };
}
