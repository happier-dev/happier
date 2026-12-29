import * as React from 'react';
import { List, useListMultiSelectionController } from '@happier-dev/plugin-ui/components';
import { HAPPIER_COLLECTION_LIST_METRICS, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readArtifactRowOwnerCaption } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { readRoleOwnership } from '@/components/roles/catalog/roleOrigins';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { useDescribeRoleRow } from '@/components/roles/catalog/rolePresentation';
import { invalidateRoleCatalog, useLockedRoleArtifactIds } from '@/components/roles/catalog/useRoleCatalog';
import { useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { Icon } from '@/components/ui/icons/Icon';
import { CollectionNavigationRow, CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { canCopyRole, showRoleCopyTo } from './copyRole';
import { roleRoute } from './roleCollectionRoutes';
import { RoleCollectionRow } from './RoleCollectionRow';
import { isRoleRemovable } from './roleRemoval';

/** Both Settings role lists share the List's selection, keyboard/focus owner and one action bar. */
type RoleCollectionListProps = Readonly<{
    groups: readonly Readonly<{ id: string; title: string; entries: readonly RoleCatalogEntry[] }>[];
    presentation: 'rail' | 'page';
    selectedRoleId?: string | null;
    onOpen: (roleId: string) => void;
    header?: React.ReactNode;
    footer?: React.ReactNode;
    empty?: React.ReactNode;
    /** The unfiltered rail catalog keeps hidden selected rows eligible and actionable. */
    allEntries?: readonly RoleCatalogEntry[];
}>;
export function RoleCollectionList(props: RoleCollectionListProps) {
    const scope = useActiveServerAccountScope();
    return <ScopedRoleCollectionList key={scope ? serverAccountScopeKeySuffix(scope) : 'unavailable'} {...props} scope={scope} />;
}

function ScopedRoleCollectionList(props: RoleCollectionListProps & Readonly<{ scope: ServerAccountScope | null }>) {
    const router = useRouter();
    const scope = props.scope;
    const store = useListMultiSelectionController({ rows: 'collection', scopeKey: 'settings.roles' });
    const execution = useMountedActionExecution(props.scope);
    const roleMark = useRoleMark();
    const describe = useDescribeRoleRow();
    const lockedIds = useLockedRoleArtifactIds(props.scope);
    const locked = useProjectCrewReferences(props.scope, lockedIds);
    const [busy, setBusy] = React.useState(false);
    const [outcomes, setOutcomes] = React.useState<ReadonlyMap<string, ActionExecuteResult>>(new Map());
    const sections = React.useMemo(() => props.groups.map(group => ({ key: group.id, title: group.title, data: group.entries })), [props.groups]);
    const byId = React.useMemo(() => new Map((props.allEntries ?? props.groups.flatMap(group => group.entries))
        .map(entry => [entry.roleId, entry] as const)), [props.allEntries, props.groups]);
    const retainedSelectionKeys = React.useMemo(() => props.allEntries?.filter(isRoleRemovable).map(entry => entry.roleId), [props.allEntries]);

    const remove = async (_actionId: string, keys: readonly string[]) => {
        if (busy) return;
        const entries = keys.flatMap(key => { const entry = byId.get(key); return entry && isRoleRemovable(entry) ? [entry] : []; });
        if (entries.length === 0) return;
        setBusy(true);
        try {
            if (!await Modal.confirm(t('roles.settings.bulkDeleteTitle', { count: entries.length }), t('roles.settings.bulkDeleteBody'), {
                destructive: true, confirmText: t('roles.settings.bulkDeleteConfirm', { count: entries.length }),
                signal: execution.getSignal(),
            })) return;
            const results = new Map<string, ActionExecuteResult>();
            const removed = new Set<string>();
            for (const entry of entries) {
                if (!execution.isCurrent()) break;
                const result = await roleActions.remove(entry.roleId, entry.revision,
                    (actionId, input) => execution.execute(actionId, input, { confirmed: true }));
                results.set(entry.roleId, result);
                if (result.ok) removed.add(entry.roleId);
            }
            setOutcomes(current => new Map([...current, ...results]));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !removed.has(key)));
            if (removed.size > 0) invalidateRoleCatalog();
        } finally {
            setBusy(false);
        }
    };

    return <CoreCollectionScope>
        <List
            accessibilityLabel={t('roles.rail.label')}
            testID="settings.roles.list"
            sections={sections}
            keyForItem={entry => entry.roleId}
            accessibilityPattern="grid"
            selection={{ selectedKey: props.selectedRoleId ?? null, onSelectedKeyChange: () => {}, multiple: {
                store, isItemSelectable: isRoleRemovable, retainedSelectionKeys,
            } }}
            {...(props.presentation === 'page' ? { pageLayout: { estimatedRowHeight: HAPPIER_COLLECTION_LIST_METRICS.describedRowMinHeight } } : {})}
            header={props.header}
            empty={props.empty}
            renderItem={(entry, _index, heading) => {
                const result = outcomes.get(entry.roleId);
                const failure = result && !result.ok ? presentActionExecutionFailure(result, t('roles.settings.saveFailed')) : null;
                return <RoleCollectionRow
                    entry={entry}
                    testID={`${props.presentation === 'rail' ? 'settings.roles.row' : 'settings.roles.page.row'}.${entry.roleId}`}
                    presentation={props.presentation}
                    mark={roleMark(entry.role, 20, entry.roleId)}
                    facts={joinHappierFacts(readArtifactRowOwnerCaption(readRoleOwnership(entry), entry.ownerDisplayName, heading), describe(entry))}
                    onPress={() => props.onOpen(entry.roleId)}
                    {...(scope && canCopyRole(entry) ? {
                        secondaryActions: [{ id: 'copyTo', label: t('artifacts.browser.actions.copyTo') }],
                        onSecondaryAction: (_id: string, selection?: Parameters<NonNullable<React.ComponentProps<typeof List.Item>['onSecondaryAction']>>[1]) => showRoleCopyTo({
                            entry, scope, anchor: resolvePressTriggerAnchor({ currentTarget: selection?.anchorRef?.current }),
                            onCopied: id => router.push(roleRoute(id) as never),
                        }),
                    } : {})}
                >
                    {failure ? <AttentionBanner testID={`settings.roles.bulk.failure.${entry.roleId}`} placement="inline" tone="danger"
                        title={failure.reason} details={failure.technicalDetails.map(detail => `${detail.label}: ${detail.value}`)} announce="alert" /> : null}
                </RoleCollectionRow>;
            }}
            footer={<>
                {lockedIds.length ? <CollectionRows>{lockedIds.map(id => {
                    const row = locked.get(id);
                    return row?.kind === 'locked' ? <CollectionNavigationRow key={id} surface="page"
                        testID={`${props.presentation === 'rail' ? 'settings.roles.row' : 'settings.roles.page.row'}.${id}`}
                        title={row.title} subtitle={row.hint} icon={<Icon name="lock" />} selected={props.selectedRoleId === id}
                        onPress={() => props.onOpen(id)} /> : null;
                })}</CollectionRows> : null}
                {props.footer}
                <List.SelectionActionBar testID="settings.roles.bulk.bar" actions={[{
                    id: 'remove', label: t('common.delete'), glyph: 'delete', tone: 'danger', busy, disabled: busy || !execution.ready, testID: 'settings.roles.bulk.remove',
                }]} onAction={remove} />
            </>}
        />
    </CoreCollectionScope>;
}
