import * as React from 'react';
import { DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';

import { useDeploymentPlatformTargetTitles } from '@/components/projects/deployments/DeploymentPlatformTargetSheet';
import { targetLinkDisplayName } from '@/components/projects/deployments/deploymentTargetLinkName';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentCollection } from '@/components/projects/deployments/useDeploymentReads';
import { useEnvironmentRecord } from '@/components/projects/deployments/useEnvironmentName';
import { useProjectSourceNameReading } from '@/components/projects/sources/useProjectSources';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime, useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';

/** The inputs that together name one app: its Home, the app itself and where on it the step works. */
export const WORKFLOW_DEPLOYMENT_APP_FIELDS = ['serverId', 'environmentId', 'targetLinkId'] as const;
const ALL_APPS = { allPages: true } as const;
const NO_MACHINES: readonly string[] = Object.freeze([]);

const fixedText = (binding: WorkflowActionLeafV1['input'][string] | undefined): string | null =>
    binding?.kind === 'literal' && typeof binding.value === 'string' && binding.value !== '' ? binding.value : null;

/** Whether the step's app is chosen as one: its Action takes a Home and an app, and none of the values comes from elsewhere in the Workflow. */
export function choosesWorkflowDeploymentApp(block: WorkflowActionLeafV1, fieldPaths: ReadonlySet<string>): boolean {
    return fieldPaths.has('serverId') && fieldPaths.has('environmentId')
        && WORKFLOW_DEPLOYMENT_APP_FIELDS.every(key => block.input[key] === undefined || block.input[key]?.kind === 'literal');
}

export type WorkflowDeploymentApp = Readonly<{
    environmentId: string;
    title: string;
    project: string | null;
    loading: boolean;
    /** Removed, or no longer shown to this person. */
    gone: boolean;
    /** The read failed, which says nothing about the app; `readAgain` repeats it. */
    unreadable: boolean;
    readAgain: () => void;
    targets: readonly Readonly<{ id: string; title: string }>[];
}>;

/** The app a step names, read through the Deployments owner; null while none is chosen. */
export function useWorkflowDeploymentApp(block: WorkflowActionLeafV1, enabled: boolean): WorkflowDeploymentApp | null {
    const environmentId = enabled ? fixedText(block.input.environmentId) : null;
    const serverId = enabled ? fixedText(block.input.serverId) : null;
    const { value, settled, missing, refresh } = useEnvironmentRecord(serverId, environmentId);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(environmentId === null ? null : serverId);
    const gone = missing || value?.environment.deletedAtMs !== undefined;
    const loading = !gone && value === null && !settled && (resolution.kind === 'bound' || resolution.kind === 'resolving');
    const project = useProjectSourceNameReading(binding, gone ? null : value?.environment.projectSourceId ?? null).name;
    // Unlinking also takes an app's databases off it; every other step works where the app itself runs.
    const anyRole = block.actionId === DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1;
    const links = React.useMemo(() => gone ? [] : (value?.targetLinks ?? []).filter(({ targetLink }) =>
        targetLink.detachedAtMs === undefined && targetLink.deletedAtMs === undefined && (anyRole || targetLink.role === 'runtime')),
    [anyRole, gone, value?.targetLinks]);
    const several = links.length > 1;
    const machineNames = useMachineDisplayNamesById(several ? links.flatMap(({ targetLink }) => targetLink.machines) : NO_MACHINES,
        serverId === null ? {} : { serverId });
    const platformTitle = useDeploymentPlatformTargetTitles(binding, several && links.some(({ targetLink }) => targetLink.source.kind === 'plugin'));
    if (environmentId === null) return null;
    const unreadable = !gone && !loading && value === null;
    const title = gone || unreadable ? t('common.unavailable') : loading ? t('common.loading')
        : value?.content?.name ?? t('workflows.triggers.card.subjectKinds.app.this');
    return { environmentId, title, project, loading, gone, unreadable, readAgain: () => { void refresh(); }, targets: links.map(row => ({ id: row.targetLink.id,
        title: targetLinkDisplayName(row, row.content, row.targetLink.source.kind === 'plugin' ? platformTitle(row.targetLink.source) : null,
            value?.content?.name ?? '', machineId => machineNames[machineId] ?? machineId) })) };
}

/** Whether the step still has to be told where: the app has several targets, or the saved one is not among them. */
export function asksWorkflowDeploymentTarget(app: WorkflowDeploymentApp | null, binding: WorkflowActionLeafV1['input'][string] | undefined, required: boolean): boolean {
    if (app === null || app.loading || app.gone || app.unreadable) return false;
    const saved = fixedText(binding);
    return app.targets.length > 1 || (saved === null ? required && app.targets.length > 0 : !app.targets.some(({ id }) => id === saved));
}

/** Chooses one of the Account's apps; the choice brings its Home and where it runs. A saved one that is gone stays, named so. */
export function WorkflowDeploymentAppField(props: Readonly<{
    app: WorkflowDeploymentApp | null;
    label: string;
    testID: string;
    onChange: (app: Readonly<Record<(typeof WORKFLOW_DEPLOYMENT_APP_FIELDS)[number], string | undefined>>) => void;
}>): React.ReactElement {
    const { app } = props;
    const editorLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime(editorLifetime === undefined);
    const lifetime = editorLifetime === undefined ? activeLifetime : editorLifetime;
    const [open, setOpen] = React.useState(false);
    const demand = React.useMemo(() => ({ mounted: open, visible: open, focused: open }), [open]);
    const controller = useDeploymentAccountController(lifetime, open, demand);
    const { snapshot } = useDeploymentCollection(controller, demand, ALL_APPS);
    const environments = (open ? snapshot.value?.items ?? [] : []).filter(({ environment }) => environment.deletedAtMs === undefined);
    const unavailable = !lifetime?.isCurrent() || snapshot.status === 'unavailable';
    const loading = !unavailable && snapshot.value === null;
    const incomplete = !loading && (unavailable || snapshot.value?.coverage === 'partial');
    const listed = environments.some(({ environment }) => environment.id === app?.environmentId);
    return <ValueFieldSelect testID={props.testID} label={props.label} fill placeholder={t('common.choose')} searchPlaceholder={t('common.search')}
        selectedId={app?.environmentId ?? null} selectedDetail={app?.project ?? undefined} invalid={app?.gone === true}
        onOpenChange={next => { setOpen(next); if (next && app?.unreadable) app.readAgain(); }}
        emptyLabel={loading ? null : unavailable ? t('common.unavailable') : t('projects.deployments.allEmptyTitle')}
        footerNote={loading ? { icon: 'clock', text: t('common.loading') }
            : incomplete ? { icon: 'warning', text: t('workflows.bi.resultIncomplete') } : undefined}
        items={[
            ...(app !== null && !listed ? [{ id: app.environmentId, title: app.title, disabled: app.gone || app.unreadable }] : []),
            ...environments.map(({ environment, title, projectSourceName }) => ({ id: environment.id, title,
                ...(projectSourceName ? { subtitle: projectSourceName, searchText: projectSourceName } : {}) })),
        ]}
        onSelect={id => {
            const chosen = environments.find(({ environment }) => environment.id === id)?.environment;
            if (chosen) props.onChange({ serverId: chosen.serverId, environmentId: chosen.id, targetLinkId: chosen.runtimeTargetLinkId ?? undefined });
        }} />;
}

/** Chooses by name where on the app the step works. */
export function WorkflowDeploymentTargetField(props: Readonly<{
    app: WorkflowDeploymentApp;
    value: unknown;
    label: string;
    testID: string;
    onChange: (targetLinkId: string) => void;
}>): React.ReactElement {
    const { targets } = props.app;
    const selectedId = typeof props.value === 'string' && props.value !== '' ? props.value : null;
    const missing = selectedId !== null && !targets.some(({ id }) => id === selectedId);
    return <ValueFieldSelect testID={props.testID} label={props.label} fill placeholder={t('common.choose')} selectedId={selectedId} invalid={missing}
        items={missing ? [{ id: selectedId, title: t('common.unavailable'), disabled: true }, ...targets] : targets} onSelect={props.onChange} />;
}
