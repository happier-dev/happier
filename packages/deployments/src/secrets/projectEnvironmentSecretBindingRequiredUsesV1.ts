import { readDeploymentBindingSavedSecretRevisionsV1, type EnvironmentSecretBindingRoutingV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

export type EnvironmentSecretRequiredUseV1 = Readonly<{
    resourceId: string; resourceRevision: number; machineId: string; installationId: string;
}>;
type ProjectedEnvironmentSecretUseV1 = EnvironmentSecretRequiredUseV1 & {
    purposes: EnvironmentSecretBindingRoutingV1['purpose'][];
};
export type EnvironmentSecretRequiredUsesProjectionV1 = Readonly<{
    status: 'complete' | 'incomplete'; requiredSecretUses: readonly ProjectedEnvironmentSecretUseV1[];
}>;
type Installation = Readonly<{ machineId: string; installationId: string }>;
type BackupInstallations<T extends Installation> = ReadonlyMap<string, T>;

/** Shared placement selection. Native backups run on runtime members; managed backups use their current controller.
 * Domain and data-role purposes need their private exact owner. */
export function environmentSecretBindingInstallationsV1<T extends Installation>(
    binding: EnvironmentSecretBindingRoutingV1,
    destinations: Readonly<{ runtimeInstallations: readonly T[] | null; buildInstallation?: T | null;
        managedBackupInstallations?: BackupInstallations<T> }>,
): readonly T[] | null {
    switch (binding.purpose) {
        case 'backupDestination': {
            if (binding.managedTargetLinkId === undefined) return destinations.runtimeInstallations;
            const installation = destinations.managedBackupInstallations?.get(binding.managedTargetLinkId);
            return installation ? [installation] : null;
        }
        case 'variable': return binding.phase === 'runtime' ? destinations.runtimeInstallations
            : destinations.buildInstallation ? [destinations.buildInstallation] : [];
        case 'registry': return destinations.runtimeInstallations && destinations.buildInstallation !== null
            ? [...destinations.runtimeInstallations, ...(destinations.buildInstallation ? [destinations.buildInstallation] : [])] : null;
        default: return null;
    }
}

type EnvironmentSecretBindingPurposeV1 = EnvironmentSecretBindingRoutingV1['purpose'];
export { DEPLOYMENT_SECRET_SCOPE_PURPOSES_V1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

/** One consumer's purposes and backup source. Captures without routing remain incomplete. */
export function selectEnvironmentSecretCapturePurposesV1(referencedSavedSecretRevisions: unknown,
    purposes: readonly EnvironmentSecretBindingPurposeV1[], managedBackupTargetLinkId?: string) {
    return readDeploymentBindingSavedSecretRevisionsV1(referencedSavedSecretRevisions)?.flatMap(capture => {
        if (!capture.requiredBindings) return [capture];
        const requiredBindings = capture.requiredBindings.filter(binding => purposes.includes(binding.purpose)
            && (binding.purpose !== 'backupDestination' || binding.managedTargetLinkId === managedBackupTargetLinkId));
        return requiredBindings.length ? [{ ...capture, requiredBindings }] : [];
    }) ?? null;
}

/** Value-free requirements from canonical captures and current placement, never delivered grants. */
export function projectEnvironmentSecretBindingRequiredUsesV1(input: Readonly<{
    referencedSavedSecretRevisions: unknown;
    /** Null means current runtime placement/installation identity is unavailable. */
    runtimeInstallations: readonly Installation[] | null;
    managedBackupInstallations?: BackupInstallations<Installation>;
    /** The runtime provider consumes these through the reviewed variables writer. */
    runtimeVariablesManagedByProvider?: boolean;
    /** Null means a selected builder has no current installed identity; omission means none selected. */
    buildInstallation?: Installation | null;
    /** Actual current Environment relations, not identifiers inferred from binding content. */
    currentRegistryTargetLinkIds?: readonly string[];
}>): EnvironmentSecretRequiredUsesProjectionV1 {
    const captures = readDeploymentBindingSavedSecretRevisionsV1(input.referencedSavedSecretRevisions);
    if (!captures) return { status: 'incomplete', requiredSecretUses: [] };
    let complete = true;
    const uses = new Map<string, ProjectedEnvironmentSecretUseV1>();
    const registryLinks = input.currentRegistryTargetLinkIds ? new Set(input.currentRegistryTargetLinkIds) : null;
    for (const capture of captures) {
        if (!capture.requiredBindings) { complete = false; continue; }
        for (const binding of capture.requiredBindings) {
            if (input.runtimeVariablesManagedByProvider && binding.purpose === 'variable' && binding.phase === 'runtime') continue;
            if (binding.purpose === 'registry' && !registryLinks?.has(binding.targetLinkId)) {
                complete = false;
                continue;
            }
            const installations = environmentSecretBindingInstallationsV1(binding, input);
            if (!installations?.length) { complete = false; continue; }
            for (const installation of installations) {
                const use = { resourceId: capture.resourceId, resourceRevision: capture.revision,
                    machineId: installation.machineId, installationId: installation.installationId };
                const key = JSON.stringify([use.resourceId, use.resourceRevision, use.machineId, use.installationId]);
                const existing = uses.get(key);
                if (!existing) uses.set(key, { ...use, purposes: [binding.purpose] });
                else if (!existing.purposes.includes(binding.purpose)) existing.purposes.push(binding.purpose);
            }
        }
    }
    return { status: complete ? 'complete' : 'incomplete', requiredSecretUses: [...uses.entries()]
        .sort(([a], [b]) => a.localeCompare(b)).map(([, use]) => use) };
}
