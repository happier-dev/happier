import * as React from 'react';
import type { DeploymentEnvironmentSecretScopeV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { readDeploymentFailureRecoveryText } from './deploymentRecoveryText';
import { DeploymentWithdrawnSecretControl, type DeploymentSecretControlTarget } from './DeploymentWithdrawnSecretControl';

type SecretRepairPurpose = NonNullable<DeploymentEnvironmentSecretScopeV1['affectedPurposes']>[number];
const repairLabels = {
    variable: 'projects.deployments.variablesTitle',
    registry: 'projects.deployments.settingsSections.registryTitle',
    backupDestination: 'projects.deployments.sectionBackups',
} as const satisfies Record<SecretRepairPurpose, string>;

const id = 'project-deployments.environment.secret-scope';

/** The Environment read checks installed workload seals. The viewer's picker says only what they can choose. */
export function DeploymentSecretBindingsNotice(props: Readonly<{
    serverId: string | null;
    secretScope: DeploymentEnvironmentSecretScopeV1 | undefined;
    canManageBindings: boolean;
    refresh?: () => void;
    useNewRevision?: () => void;
    onOpenRepair?: (purpose: SecretRepairPurpose) => void;
    controlTarget?: DeploymentSecretControlTarget;
}>) {
    const router = useRouter();
    const scope = props.secretScope;
    if (!scope || scope.status === 'ready') return null;

    const resourceUnavailable = scope.reason === 'secret_scope_resource_unavailable';
    const revisionChanged = scope.reason === 'secret_scope_resource_revision_changed';
    const grantsRequired = scope.reason === 'secret_scope_grants_required';
    const needsBindingRepair = resourceUnavailable || revisionChanged || grantsRequired;
    const openRepair = props.onOpenRepair;
    const nextRevision = revisionChanged && scope.viewerCanUseAffectedSecrets !== false ? props.useNewRevision : undefined;
    const repairs = props.canManageBindings && needsBindingRepair && openRepair
        ? scope.affectedPurposes?.map(purpose => purpose === 'variable' && nextRevision
            ? { label: t('projects.deployments.editors.useNewRevision'), onPress: nextRevision }
            : { label: t(repairLabels[purpose]), onPress: () => openRepair(purpose) }) ?? []
        : [];
    const repair = repairs[0] ?? (nextRevision
        ? { label: t('projects.deployments.editors.useNewRevision'), onPress: nextRevision }
        : needsBindingRepair && props.canManageBindings
            ? { label: t('settings.secrets'), onPress: () => openAccountSettingsRoute(props.serverId, () => router.push(SETTINGS_ROUTES.secrets)) }
            : props.refresh ? { label: t('common.retry'), onPress: props.refresh } : undefined);
    const note = needsBindingRepair && !props.canManageBindings ? t('projects.deployments.editors.bindingScope.askManager') : undefined;
    // A manager who lost the secret can't bind it again: what helps is another one.
    const remedy = needsBindingRepair && props.canManageBindings && scope.viewerCanUseAffectedSecrets === false
        ? 'secret_scope_resource_unavailable' : scope.reason;
    const inline = note !== undefined || repairs.length > 2;
    return <>
        <SurfaceStateCard testID={id} size={inline ? undefined : "line"} layout={inline ? "inline" : undefined} kind="warning" title={t('projects.deployments.editors.bindingScope.title')}
            reason={readDeploymentFailureRecoveryText(remedy).remedy} diagnosticCode={scope.reason} note={note}
            action={repair && { ...repair, testID: id + '.repair' }}
            secondaryAction={repairs[1]} learnMore={repairs[2]} />
        {scope.missingGrantCount > 0 && props.controlTarget ? <DeploymentWithdrawnSecretControl target={props.controlTarget} /> : null}
    </>;
}
