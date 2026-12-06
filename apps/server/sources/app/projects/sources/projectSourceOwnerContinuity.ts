import type { ProjectSourceV1, ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { readArtifactRecipientCensusInTx } from '@/app/artifacts/artifactAccessService';
import { readProjectDeploymentDefaultsContentInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readSavedSecretResourcesForPrincipalInTx, validateSavedSecretResourceReferenceCapturesV1 } from '@/app/account/savedSecrets/savedSecretResourceService';
import { admitDeploymentMachinesInTx } from '@/app/deployments/deploymentAdmission';
import { deploymentInProgressStates, readDeploymentAcceptedExecution } from '@/app/deployments/deploymentAcceptedExecution';
import { hasCompleteTeardownInTx } from '@/app/deployments/deploymentDispositionService';
import { readDeploymentTeardownInstallationsInTx, selectLatestDeploymentTeardownFromRows } from '@/app/deployments/deploymentTeardownProof';
import { readDeploymentEnvironmentRequiredSecretUsesInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readEnvironmentsMachineSecretGrantsInTx } from '@/app/deployments/environmentSecretGrantRepository';
import { admitDeploymentStoredContentsInTx } from '@/app/deployments/deploymentStoredContent';
import { projectDeploymentTargetHeader, readDeploymentCurrentMachineInstallationsByIdsInTx, readDeploymentTargetLinkState, readDeploymentTargetRuntimeInstallations } from '@/app/deployments/deploymentTargetLinkService';
import type { Tx } from '@/storage/inTx';
import { resolveProjectSourceAudienceInTx } from './projectSourceService';
import { readProjectSourceContentReferencesInTx } from './projectSourceContentReferences';

/** Artifact owns mode, keys and envelope currentness; Source only consumes its recipient facts. */
async function recipientsReadyInTx(tx: Tx, actorAccountId: string, artifactId: string, audience: readonly string[]) {
    const census = await readArtifactRecipientCensusInTx(tx, { actorAccountId,
        artifactId });
    if (!census.ok) return false;
    const recipients = new Map(census.value.recipients.map(recipient => [recipient.recipientAccountId, recipient]));
    return audience.every(accountId => {
        const recipient = recipients.get(accountId);
        return recipient !== undefined && (census.value.encryptionMode === 'plain'
            || recipient.encryptedDataKey !== null && (census.value.provenanceDataEncryptionKey === null
                || recipient.encryptedProvenanceDataKey !== null));
    });
}

/** Existing Source CAS consumes prepared custody; it never copies grants, content or CI authority. */
export async function hasProjectSourceOwnerContinuityInTx(tx: Tx, actorAccountId: string,
    input: Readonly<{ source: ProjectSourceV1; owner: ProjectSourceOwnerV1 }>,
): Promise<boolean> {
    const [defaults, environments, references] = await Promise.all([
        readProjectDeploymentDefaultsContentInTx(tx, actorAccountId, input.source.id, input.owner),
        tx.deploymentEnvironment.findMany({ where: { projectSourceId: input.source.id }, select: {
            id: true, deletedAt: true, controllerMachineId: true, buildMachineId: true, edgeMachineId: true, telemetryMachineId: true,
            runtimeTargetLinkId: true, referencedSavedSecretRevisions: true,
            targetLinks: { include: { machines: { orderBy: { position: 'asc' } } } },
            deployments: { select: { id: true, targetLinkId: true, operation: true, state: true, startedAt: true, settledAt: true,
                teardownProof: true, requestedAt: true, acceptedControllerMachineId: true, acceptedControllerInstallationId: true,
                acceptedBuildMachineId: true, acceptedBuildInstallationId: true } },
        } }),
        readProjectSourceContentReferencesInTx(tx, { sourceIds: [input.source.id] }),
    ]);
    if (!defaults.ok) return false;
    if (!defaults.content && !environments.length) return true;
    const audience = await resolveProjectSourceAudienceInTx(tx, [input.source]);
    const inputs: Parameters<typeof admitDeploymentStoredContentsInTx>[3][number][] = references
        .filter(reference => reference.expectedStoredKind !== PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1)
        .map(reference => ({ reference, expectedStoredKind: reference.expectedStoredKind, access: 'read' }));
    const machines: Parameters<typeof admitDeploymentMachinesInTx>[2][number][] = [];
    const savedSecretRevisions: Array<{ resourceId: string; expectedRevision: number }> = [];
    const active = new Set<string>(deploymentInProgressStates());
    const linkTeardowns = new Map<string, ReturnType<typeof selectLatestDeploymentTeardownFromRows>>();
    const teardownMachineIds: string[] = [];
    const activeSecretMachineIds: string[] = [];
    for (const environment of environments) {
        for (const link of environment.targetLinks) {
            const retained = link.deletedAt !== null || readDeploymentTargetLinkState(link) === 'detached'
                || environment.deletedAt !== null;
            if (!retained) continue;
            const selected = selectLatestDeploymentTeardownFromRows(environment.deployments, link.id);
            linkTeardowns.set(link.id, selected);
            if (selected.teardown.proof) {
                teardownMachineIds.push(...selected.teardown.proof.machines.map(member => member.machineId));
            }
        }
        if (environment.deletedAt === null) {
            if (environment.runtimeTargetLinkId) {
                const runtimeLink = environment.targetLinks.find(link => link.id === environment.runtimeTargetLinkId && link.deletedAt === null);
                if (runtimeLink) {
                    activeSecretMachineIds.push(...readDeploymentTargetRuntimeInstallations(runtimeLink).map(member => member.machineId));
                }
            }
            if (environment.buildMachineId) activeSecretMachineIds.push(environment.buildMachineId);
        }
    }
    let teardownInstallations: ReturnType<typeof readDeploymentTeardownInstallationsInTx> | undefined;
    const readInstallations = () => teardownInstallations ??= readDeploymentTeardownInstallationsInTx(tx, teardownMachineIds);
    const currentMachines = await readDeploymentCurrentMachineInstallationsByIdsInTx(tx, activeSecretMachineIds);
    const requiredSecretUsesByEnvironment = new Map<string, Awaited<ReturnType<typeof readDeploymentEnvironmentRequiredSecretUsesInTx>>['requiredSecretUses']>();
    for (const environment of environments) {
        const knownLinks = environment.targetLinks.map(projectDeploymentTargetHeader);
        for (const link of environment.targetLinks) {
            const retained = link.deletedAt !== null || readDeploymentTargetLinkState(link) === 'detached'
                || environment.deletedAt !== null;
            if (retained && await hasCompleteTeardownInTx(tx, link, undefined, environment.runtimeTargetLinkId, knownLinks,
                { ...linkTeardowns.get(link.id), readInstallations })) continue;
            machines.push(...link.machines.map(member => ({ machineId: member.machineId,
                installationId: member.installationId, role: 'target' as const })));
            if (link.machineId) machines.push({ machineId: link.machineId, role: 'target',
                ...(link.installationId ? { installationId: link.installationId } : {}) });
        }
        for (const receipt of environment.deployments) {
            if (active.has(receipt.state)) {
                const accepted = readDeploymentAcceptedExecution(receipt);
                if (!accepted) return false;
                machines.push({ ...accepted.controller, role: 'controller' },
                    ...(accepted.builder ? [{ ...accepted.builder, role: 'build' as const }] : []));
            }
        }
        if (environment.deletedAt !== null) continue;
        if (environment.controllerMachineId === null && input.owner.kind !== 'account') return false;
        if (environment.controllerMachineId) machines.push({ machineId: environment.controllerMachineId, role: 'controller' });
        if (environment.buildMachineId) machines.push({ machineId: environment.buildMachineId, role: 'build' });
        if (environment.edgeMachineId) machines.push({ machineId: environment.edgeMachineId, role: 'target' });
        if (environment.telemetryMachineId) machines.push({ machineId: environment.telemetryMachineId, role: 'telemetry' });
        const required = await readDeploymentEnvironmentRequiredSecretUsesInTx(tx, environment, undefined,
            environment.targetLinks, currentMachines);
        if (required.status !== 'complete') return false;
        const captures = readDeploymentBindingSavedSecretRevisionsV1(environment.referencedSavedSecretRevisions);
        if (!captures) return false;
        for (const { resourceId, revision } of captures) savedSecretRevisions.push({ resourceId, expectedRevision: revision });
        if (required.requiredSecretUses.length) {
            requiredSecretUsesByEnvironment.set(environment.id, required.requiredSecretUses);
        }
    }
    if (requiredSecretUsesByEnvironment.size > 0) {
        let grantsByEnvironment: Awaited<ReturnType<typeof readEnvironmentsMachineSecretGrantsInTx>>;
        try {
            grantsByEnvironment = await readEnvironmentsMachineSecretGrantsInTx(tx, [...requiredSecretUsesByEnvironment.keys()]);
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'secret_missing') return false;
            throw error;
        }
        for (const [environmentId, requiredSecretUses] of requiredSecretUsesByEnvironment) {
            const grants = grantsByEnvironment.get(environmentId) ?? [];
            if (requiredSecretUses.some(use => !grants.some(grant => grant.kind === 'secret'
                && grant.resourceId === use.resourceId && grant.resourceRevision === use.resourceRevision
                && grant.machineId === use.machineId && grant.installationId === use.installationId))) return false;
        }
    }
    if (savedSecretRevisions.length) {
        const resourceIds = [...new Set(savedSecretRevisions.map(capture => capture.resourceId))];
        const resources = await readSavedSecretResourcesForPrincipalInTx(tx, input.owner, resourceIds);
        if (!validateSavedSecretResourceReferenceCapturesV1(resources, {
            references: resourceIds.map(formatSharedSavedSecretRefV1), savedSecretRevisions,
        })) return false;
    }
    if (!(await admitDeploymentMachinesInTx(tx, input.owner, machines)).ok) return false;
    if ((await admitDeploymentStoredContentsInTx(tx, actorAccountId, input.owner, inputs)).some(Boolean)) return false;
    for (const artifactId of new Set(references.map(reference => reference.contentArtifactId))) {
        if (!await recipientsReadyInTx(tx, actorAccountId, artifactId, audience)) return false;
    }
    return true;
}
