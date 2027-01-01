import * as React from 'react';
import { DatabaseConnectionTargetV1Schema, type DatabaseConnectionTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import type { DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '@happier-dev/plugins-database-workbench/navigation';

import type { DropdownMenuFooterNote } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { readDeploymentDatabaseTargets } from '@/components/projects/deployments/deploymentReadTransport';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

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
    picker?: Readonly<{ testID: string; label: string; onChange: (value: DatabaseConnectionTargetV1) => void }>;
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
    label: string;
    selectedId: string | null;
    selectedTitle: string;
    unavailable: boolean;
    onChange: (value: DatabaseConnectionTargetV1) => void;
}>) {
    const { lifetime, machineId, selectedId } = props;
    const [open, setOpen] = React.useState(false);
    const [resolved, setResolved] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; machineId: string; results: ReadonlyMap<string | null, Catalogue>;
    }> | null>(null);
    const reads = React.useRef(new Map<string | null, AbortController>());
    const serverId = lifetime?.scope.serverId;
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const teams = useTeamsDirectory({ serverIds, enabled: open && machineId !== null && lifetime !== null });
    const scopeIds = React.useMemo(() => {
        const ids = new Set<string | null>([null]);
        // Only share scopes from the directory admitted for this exact editor Account.
        if (lifetime && teams.scopes.some(scope => areServerAccountScopesEqual(scope, lifetime.scope))) {
            for (const { team } of teams.rows) ids.add(team.id);
        }
        return ids;
    }, [lifetime, teams.rows, teams.scopes]);

    React.useEffect(() => {
        setResolved(null);
        if (!open || !machineId || !lifetime?.isCurrent()) return;
        const active = reads.current;
        const cancel = () => {
            for (const controller of active.values()) controller.abort();
            active.clear();
        };
        const retirement = lifetime.onRetire(cancel);
        return () => { cancel(); retirement.dispose(); };
    }, [open, lifetime, machineId]);

    React.useEffect(() => {
        if (!open || !machineId || !lifetime?.isCurrent()) return;
        const active = reads.current;
        let removed = false;
        for (const [id, controller] of active) {
            if (scopeIds.has(id)) continue;
            controller.abort();
            active.delete(id);
            removed = true;
        }
        if (removed) setResolved(previous => previous && {
            ...previous,
            results: new Map([...previous.results].filter(([id]) => scopeIds.has(id))),
        });
        for (const id of scopeIds) {
            if (active.has(id)) continue;
            const controller = new AbortController();
            active.set(id, controller);
            const { signal } = controller;
            const settle = (result: Catalogue) => {
                if (signal.aborted) return;
                setResolved(previous => ({ lifetime, machineId, results: new Map(previous?.results).set(id, result) }));
            };
            const scope: CatalogueScope = id === null ? { kind: 'catalog' } : { kind: 'catalog', teamId: id };
            void readCatalogue(lifetime, machineId, scope, signal).then(settle, () => settle({ connections: [], incomplete: true }));
        }
    }, [open, lifetime, machineId, scopeIds]);

    const results = open && resolved?.lifetime === lifetime && resolved.machineId === machineId && lifetime?.isCurrent()
        ? resolved.results : null;
    const byIdentity = new Map<string, SavedConnection>();
    let pending = teams.kind === 'loading';
    let incomplete = teams.partial;
    for (const id of scopeIds) {
        const result = results?.get(id);
        if (!result) {
            pending = true;
            continue;
        }
        if (result.incomplete) incomplete = true;
        for (const connection of result.connections) byIdentity.set(workbenchTargetKey(connection.target), connection);
    }
    const choices = [...byIdentity].map(([id, { label }]) => ({ id, title: label }));
    const hasSelection = selectedId !== null && byIdentity.has(selectedId);
    const available = !!machineId && lifetime?.isCurrent() === true;
    const loading = available && pending;
    const emptyLabel = loading ? null
        : !available || incomplete ? t('common.unavailable') : t('plugins.database.catalogue.empty');
    const footerNote: DropdownMenuFooterNote | undefined = loading ? { icon: 'clock', text: t('common.loading') }
        : incomplete ? { icon: 'warning', text: t('workflows.bi.resultIncomplete') } : undefined;
    return <ValueFieldSelect testID={props.testID} label={props.label} fill placeholder={t('common.choose')} searchPlaceholder={t('common.search')}
        selectedId={selectedId} onOpenChange={setOpen} emptyLabel={emptyLabel} invalid={props.unavailable && selectedId !== null}
        footerNote={footerNote}
        keepsOpen={id => id === 'more'}
        items={[
            ...(selectedId !== null && !hasSelection ? [{ id: selectedId, title: props.selectedTitle, disabled: props.unavailable }] : []),
            ...choices,
            ...(teams.hasMore ? [{ id: 'more', title: t('workflows.triggers.section.showMore') }] : []),
        ]}
        onSelect={id => {
            if (id === 'more') { teams.loadMore(); return; }
            const connection = byIdentity.get(id);
            if (connection) props.onChange(connection.target);
        }} />;
}
