import * as React from 'react';
import { DatabaseConnectionTargetV1Schema, type DatabaseConnectionTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import type { DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '@happier-dev/plugins-database-workbench/navigation';

import { readDeploymentDatabaseTargets } from '@/components/projects/deployments/deploymentReadTransport';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { FieldSelect } from '../triggers/TriggerPopover';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

type SavedConnection = Readonly<{ target: DatabaseConnectionTargetV1; label: string }>;
type CatalogueScope = Extract<DatabaseTargetsListInputV1['scope'], { kind: 'catalog' }>;

type Catalogue = Readonly<{ connections: readonly SavedConnection[]; incomplete: boolean }>;

function connectionTarget(value: unknown): DatabaseConnectionTargetV1 | null {
    const parsed = DatabaseConnectionTargetV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

async function readCatalogue(lifetime: ServerAccountScopeLifetime, machineId: string, scope: CatalogueScope, signal: AbortSignal): Promise<Catalogue> {
    const connections: SavedConnection[] = [];
    let incomplete = false;
    let cursor: string | undefined;
    do {
        signal.throwIfAborted();
        const page = await readDeploymentDatabaseTargets(lifetime, machineId, { scope: cursor === undefined ? scope : { ...scope, cursor } }, signal);
        for (const { target, label } of page.targets) {
            if (target.kind === 'connection') connections.push({ target, label });
        }
        if (!page.completeness.complete && page.completeness.reason !== 'page') incomplete = true;
        cursor = page.nextCursor;
    } while (cursor);
    return { connections, incomplete };
}

/** Projects the saved connection's name in the existing literal slot. The Action still owns its input contract. */
export function WorkflowDatabaseTargetValue(props: Readonly<{
    value: unknown;
    machineId: string | null;
    picker?: Readonly<{ testID: string; onChange: (value: DatabaseConnectionTargetV1) => void }>;
}>): React.ReactElement {
    const { machineId } = props;
    const editorLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime(editorLifetime === undefined);
    const lifetime = editorLifetime === undefined ? activeLifetime : editorLifetime;
    const target = React.useMemo(() => connectionTarget(props.value), [props.value]);
    const selectedId = target === null ? null : workbenchTargetKey(target);
    const [resolved, setResolved] = React.useState<Readonly<{
        target: DatabaseConnectionTargetV1; lifetime: ServerAccountScopeLifetime; machineId: string; label: string | null;
    }> | null>(null);
    React.useEffect(() => {
        if (!target || !machineId || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const show = (label: string | null) => {
            if (!controller.signal.aborted) setResolved({ target, lifetime, machineId, label });
        };
        void readDeploymentDatabaseTargets(lifetime, machineId, { scope: target }, controller.signal).then(
            page => show(page.targets.find(item => workbenchTargetKey(item.target) === selectedId)?.label ?? null),
            () => show(null),
        ).finally(() => retirement.dispose());
        return () => { controller.abort(); retirement.dispose(); };
    }, [lifetime, machineId, target, selectedId]);
    const current = resolved !== null && resolved.target === target && resolved.lifetime === lifetime && resolved.machineId === machineId ? resolved : null;
    const unavailable = !lifetime?.isCurrent() || !machineId || current?.label === null;
    const title = unavailable ? t('common.unavailable') : current?.label ?? t('common.loading');
    return props.picker === undefined ? <>{title}</> : <WorkflowDatabaseConnectionPicker
        {...props.picker} lifetime={lifetime} machineId={machineId} selectedId={selectedId} selectedTitle={title} unavailable={unavailable} />;
}

function WorkflowDatabaseConnectionPicker(props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    machineId: string | null;
    testID: string;
    selectedId: string | null;
    selectedTitle: string;
    unavailable: boolean;
    onChange: (value: DatabaseConnectionTargetV1) => void;
}>) {
    const { lifetime, machineId, selectedId } = props;
    const [open, setOpen] = React.useState(false);
    const [resolved, setResolved] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; machineId: string; catalogue: Catalogue;
    }> | null>(null);
    const serverId = lifetime?.scope.serverId;
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const teams = useTeamsDirectory({ serverIds, enabled: open && machineId !== null && lifetime !== null });
    const canRead = open && teams.kind !== 'loading';
    const onOpenChange = React.useCallback((next: boolean) => {
        setOpen(next);
        if (!next) setResolved(null);
    }, []);
    React.useEffect(() => {
        if (!canRead || !machineId || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const scopes: CatalogueScope[] = [{ kind: 'catalog' }];
        // Only share scopes from the directory admitted for this exact editor Account.
        if (teams.scopes.some(scope => areServerAccountScopesEqual(scope, lifetime.scope))) {
            scopes.push(...teams.rows.map(({ team }): CatalogueScope => ({ kind: 'catalog', teamId: team.id })));
        }
        void Promise.allSettled(scopes.map(scope => readCatalogue(lifetime, machineId, scope, controller.signal))).then(pages => {
            if (controller.signal.aborted) return;
            const byIdentity = new Map<string, SavedConnection>();
            for (const page of pages) {
                if (page.status !== 'fulfilled') continue;
                for (const connection of page.value.connections) byIdentity.set(workbenchTargetKey(connection.target), connection);
            }
            setResolved({ lifetime, machineId, catalogue: {
                connections: [...byIdentity.values()],
                incomplete: teams.partial || pages.some(page => page.status === 'rejected' || page.value.incomplete),
            } });
        }).finally(() => retirement.dispose());
        return () => { controller.abort(); retirement.dispose(); };
    }, [canRead, lifetime, machineId, teams.partial, teams.rows, teams.scopes]);

    const catalogue = resolved?.lifetime === lifetime && resolved.machineId === machineId && lifetime?.isCurrent()
        ? resolved.catalogue : null;
    const connections = catalogue?.connections ?? [];
    const choices = connections.map(({ target, label }) => ({ id: workbenchTargetKey(target), title: label }));
    const hasSelection = selectedId !== null && choices.some(item => item.id === selectedId);
    const emptyLabel = !machineId || !lifetime?.isCurrent() || catalogue?.incomplete ? t('common.unavailable')
        : catalogue === null ? t('common.loading')
            : t('plugins.database.catalogue.empty');
    return <FieldSelect testID={props.testID} title={t('common.choose')} search listsNames
        selectedId={selectedId} onOpenChange={onOpenChange} emptyLabel={emptyLabel} invalid={props.unavailable && selectedId !== null}
        keepsOpen={id => id === 'more'}
        items={[
            ...(selectedId !== null && !hasSelection ? [{ id: selectedId, title: props.selectedTitle, disabled: props.unavailable }] : []),
            ...choices,
            ...(teams.hasMore ? [{ id: 'more', title: t('workflows.triggers.section.showMore') }] : []),
        ]}
        onSelect={id => {
            if (id === 'more') { teams.loadMore(); return; }
            const connection = connections.find(({ target }) => workbenchTargetKey(target) === id);
            if (connection) props.onChange(connection.target);
        }} />;
}
