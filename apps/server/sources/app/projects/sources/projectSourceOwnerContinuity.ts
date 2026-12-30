import type { ProjectSourceV1, ProjectSourceOwnerV1, ProjectSourceMoveContinuityFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { getArtifactGrantInspectionPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { parseEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { readDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { readArtifactHeadersForCallerInTx, resolveArtifactAudiencesInTx } from '@/app/artifacts/artifactAccessService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { projectCurrentResourceRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { readProjectDeploymentDefaultsContentInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readSavedSecretResourcesForPrincipalInTx, validateSavedSecretResourceReferenceCapturesV1 } from '@/app/account/savedSecrets/savedSecretResourceService';
import { admitDeploymentMachinesInTx } from '@/app/deployments/deploymentAdmission';
import { deploymentInProgressStates, readDeploymentAcceptedExecution } from '@/app/deployments/deploymentAcceptedExecution';
import { hasCompleteTeardownInTx } from '@/app/deployments/deploymentDispositionService';
import { readDeploymentTeardownInstallationsInTx, selectLatestDeploymentTeardownFromRows } from '@/app/deployments/deploymentTeardownProof';
import { readDeploymentEnvironmentRequiredSecretUsesInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readEnvironmentsMachineSecretGrantsInTx } from '@/app/deployments/environmentSecretGrantRepository';
import { admitDeploymentStoredContentReadsInTx } from '@/app/deployments/deploymentStoredContent';
import { projectDeploymentTargetHeader, readDeploymentCurrentMachineInstallationsByIdsInTx, readDeploymentTargetLinkState, readDeploymentTargetRuntimeInstallations } from '@/app/deployments/deploymentTargetLinkService';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveProjectSourceAudiencesInTx } from './projectSourceService';
import { readProjectSourceContentReferencesInTx } from './projectSourceContentReferences';

type AdmittedHeaderRead = Awaited<ReturnType<typeof readArtifactHeadersForCallerInTx>>[number]['read'];
type DocumentRecipientAwaitingSignIn = Readonly<{ accountId: string; displayName: string | null }>;

/** Artifact owns mode, keys and envelope currentness; Source consumes its recipient facts in O(1) batched queries. */
async function recipientsReadyBatchInTx(
    tx: Tx,
    actorAccountId: string,
    artifactIds: readonly string[],
    headerReads: ReadonlyMap<string, AdmittedHeaderRead>,
    audience: readonly string[],
    destinationMembers: ReadonlySet<string>,
    sourceControlled: ReadonlySet<string> = new Set(),
): Promise<{ ok: boolean; awaitingSignIn: DocumentRecipientAwaitingSignIn[] } | null> {
    if (artifactIds.length === 0) return { ok: true, awaitingSignIn: [] };
    const uniqueAudience = [...new Set(audience)];
    const hasExternalAudience = uniqueAudience.some(accountId => accountId !== actorAccountId);
    const fullInspectIds: string[] = [];
    const e2eeArtifactIds: string[] = [];
    const nonOwnerE2eeIds: string[] = [];

    for (const artifactId of artifactIds) {
        const read = headerReads.get(artifactId);
        if (!read?.ok) return null;
        const inspectAudience = read.artifact.access === 'owner'
            || getArtifactGrantInspectionPolicyV1(read.artifact.kindHint ?? null) === 'all';
        if (!sourceControlled.has(artifactId) && hasExternalAudience) {
            if (!inspectAudience) return null;
            fullInspectIds.push(artifactId);
        }
        if (read.artifact.encryptionMode === 'e2ee') {
            e2eeArtifactIds.push(artifactId);
            if (read.artifact.access !== 'owner') nonOwnerE2eeIds.push(artifactId);
        }
    }
    if (uniqueAudience.length === 0) return { ok: true, awaitingSignIn: [] };

    const e2eeRecipients = new Map<string, Readonly<{
        account: Parameters<typeof projectCurrentResourceRecipientEnvelope>[0] & { name: string | null; username: string | null };
        readiness: ReturnType<typeof deriveAccountRecipientEnvelopeReadinessFromRow>;
    }>>();
    const plainAccountIds = new Set<string>();
    if (e2eeArtifactIds.length > 0) {
        for (const ids of portableQueryChunks({ values: uniqueAudience, bindingsPerValue: 1, fixedBindings: 0 })) {
            const accounts = await tx.account.findMany({ where: { id: { in: [...ids] } },
                select: { ...RECIPIENT_READINESS_SELECT, name: true, username: true } });
            for (const account of accounts) {
                const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
                if (readiness.status === 'unavailable' && readiness.reason === 'plain_account') plainAccountIds.add(account.id);
                else e2eeRecipients.set(account.id, { account, readiness });
            }
        }
        if (e2eeRecipients.size + plainAccountIds.size !== uniqueAudience.length) return null;
    }

    if (fullInspectIds.length > 0) {
        const e2eeIds = new Set(e2eeArtifactIds);
        const audiencesByArtifact = await resolveArtifactAudiencesInTx(tx, fullInspectIds);
        for (const artifactId of fullInspectIds) {
            const artifactAudience = new Set(audiencesByArtifact.get(artifactId) ?? []);
            const readers = e2eeIds.has(artifactId) ? e2eeRecipients.keys() : uniqueAudience;
            for (const accountId of readers) if (!artifactAudience.has(accountId)) return null;
        }
    }

    if (e2eeArtifactIds.length === 0) return { ok: true, awaitingSignIn: [] };
    const recipientIds = [...e2eeRecipients.keys()];
    const currentRecipients = await readCurrentAccountResourceRecipientsInTx(tx, recipientIds);

    const ownerKeysById = new Map<string, Readonly<{
        dataEncryptionKey: Uint8Array;
        provenanceDataEncryptionKey: Uint8Array | null;
    }>>();
    for (const ids of portableQueryChunks({ values: nonOwnerE2eeIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.artifact.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, dataEncryptionKey: true, provenanceDataEncryptionKey: true },
        });
        for (const row of rows) ownerKeysById.set(row.id, row);
    }

    const envelopesByArtifactAndAccount = new Map<string, Readonly<{
        encryptedDataKey: Uint8Array;
        recipientContentPublicKeyFingerprint: string;
        encryptedProvenanceDataKey: Uint8Array | null;
    }>>();
    for (const recipientChunk of portableQueryChunks({ values: recipientIds, bindingsPerValue: 1, fixedBindings: 500 })) {
        for (const artifactChunk of portableQueryChunks({
            values: e2eeArtifactIds,
            bindingsPerValue: 1,
            fixedBindings: recipientChunk.length + 4,
        })) {
            const envelopes = await tx.artifactKeyEnvelope.findMany({
                where: { artifactId: { in: [...artifactChunk] }, recipientAccountId: { in: [...recipientChunk] } },
                select: {
                    artifactId: true,
                    recipientAccountId: true,
                    encryptedDataKey: true,
                    recipientContentPublicKeyFingerprint: true,
                    encryptedProvenanceDataKey: true,
                },
            });
            for (const envelope of envelopes) {
                envelopesByArtifactAndAccount.set(`${envelope.artifactId}\0${envelope.recipientAccountId}`, envelope);
            }
        }
    }

    const awaitingSignIn = new Map<string, DocumentRecipientAwaitingSignIn>();
    let ready = true;
    for (const artifactId of e2eeArtifactIds) {
        const read = headerReads.get(artifactId);
        if (!read?.ok) return null;
        const ownerKeys = read.artifact.access === 'owner'
            ? {
                dataEncryptionKey: read.artifact.dataEncryptionKey,
                provenanceDataEncryptionKey: read.artifact.provenanceDataEncryptionKey,
            }
            : ownerKeysById.get(artifactId);
        if (!ownerKeys) return null;
        const hasValidOwnerDataKey = parseEncryptedDataKeyEnvelopeV1(ownerKeys.dataEncryptionKey) !== null;
        for (const [accountId, { account, readiness }] of e2eeRecipients) {
            if (accountId === read.artifact.ownerAccountId && hasValidOwnerDataKey) continue;
            const current = currentRecipients.get(accountId);
            // The grant still has to cover this Account. Ordinary Artifact delivery starts owing a
            // copy once the first receiving key is published, as it does for a later Team member.
            if (!current && readiness.status === 'unavailable' && readiness.reason === 'encryption_setup_required' && destinationMembers.has(accountId)) {
                if (!awaitingSignIn.has(accountId)) awaitingSignIn.set(accountId, { accountId, displayName: resolveAccountDisplayLabelV1(account) });
                continue;
            }
            const envelope = envelopesByArtifactAndAccount.get(`${artifactId}\0${accountId}`);
            if (!envelope || !projectCurrentResourceRecipientEnvelope(account, envelope, readiness, current, true)) {
                ready = false;
            } else if (ownerKeys.provenanceDataEncryptionKey !== null && (envelope.encryptedProvenanceDataKey === null
                || !projectCurrentResourceRecipientEnvelope(account, {
                    ...envelope, encryptedDataKey: envelope.encryptedProvenanceDataKey,
                }, readiness, current, true))) {
                ready = false;
            }
        }
    }
    return { ok: ready, awaitingSignIn: [...awaitingSignIn.values()] };
}

/** Existing Source CAS consumes prepared custody; it never copies grants, content or CI authority. */
export async function readProjectSourceOwnerContinuityInTx(tx: Tx, actorAccountId: string,
    input: Readonly<{ source: ProjectSourceV1; owner: ProjectSourceOwnerV1 }>,
): Promise<ProjectSourceMoveContinuityFailureV1 | {
    documentRecipientsAwaitingSignIn: DocumentRecipientAwaitingSignIn[];
} | {
    error: 'source_move_documents_unavailable';
    details: { documentRecipientsAwaitingSignIn: DocumentRecipientAwaitingSignIn[] };
} | null> {
    const defaults = await readProjectDeploymentDefaultsContentInTx(tx, actorAccountId, input.source.id, input.owner);
    if (!defaults.ok) return 'source_move_documents_unavailable';
    const environments = await tx.deploymentEnvironment.findMany({ where: { projectSourceId: input.source.id }, select: {
        id: true, deletedAt: true, controllerMachineId: true, buildMachineId: true, edgeMachineId: true, telemetryMachineId: true,
        runtimeTargetLinkId: true, referencedSavedSecretRevisions: true,
        targetLinks: { include: { machines: { orderBy: { position: 'asc' } } } },
        deployments: { select: { id: true, targetLinkId: true, operation: true, state: true, startedAt: true, settledAt: true,
            teardownProof: true, requestedAt: true, acceptedControllerMachineId: true, acceptedControllerInstallationId: true,
            acceptedBuildMachineId: true, acceptedBuildInstallationId: true } },
    } });
    if (!defaults.content && !environments.length) return null;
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
                if (!accepted) return 'source_move_computers_unavailable';
                machines.push({ ...accepted.controller, role: 'controller' },
                    ...(accepted.builder ? [{ ...accepted.builder, role: 'build' as const }] : []));
            }
        }
        if (environment.deletedAt !== null) continue;
        if (environment.controllerMachineId === null && input.owner.kind !== 'account') return 'source_move_computers_unavailable';
        if (environment.controllerMachineId) machines.push({ machineId: environment.controllerMachineId, role: 'controller' });
        if (environment.buildMachineId) machines.push({ machineId: environment.buildMachineId, role: 'build' });
        if (environment.edgeMachineId) machines.push({ machineId: environment.edgeMachineId, role: 'target' });
        if (environment.telemetryMachineId) machines.push({ machineId: environment.telemetryMachineId, role: 'telemetry' });
        const required = await readDeploymentEnvironmentRequiredSecretUsesInTx(tx, environment, undefined,
            environment.targetLinks, currentMachines);
        if (required.status !== 'complete') return 'source_move_secrets_unavailable';
        const captures = readDeploymentBindingSavedSecretRevisionsV1(environment.referencedSavedSecretRevisions);
        if (!captures) return 'source_move_secrets_unavailable';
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
            if (error && typeof error === 'object' && 'code' in error && error.code === 'secret_missing') return 'source_move_secrets_unavailable';
            throw error;
        }
        for (const [environmentId, requiredSecretUses] of requiredSecretUsesByEnvironment) {
            const grants = grantsByEnvironment.get(environmentId) ?? [];
            if (requiredSecretUses.some(use => !grants.some(grant => grant.kind === 'secret'
                && grant.resourceId === use.resourceId && grant.resourceRevision === use.resourceRevision
                && grant.machineId === use.machineId && grant.installationId === use.installationId))) return 'source_move_secrets_unavailable';
        }
    }
    if (savedSecretRevisions.length) {
        const resourceIds = [...new Set(savedSecretRevisions.map(capture => capture.resourceId))];
        const resources = await readSavedSecretResourcesForPrincipalInTx(tx, input.owner, resourceIds);
        if (!validateSavedSecretResourceReferenceCapturesV1(resources, {
            references: resourceIds.map(formatSharedSavedSecretRefV1), savedSecretRevisions,
        })) return 'source_move_secrets_unavailable';
    }
    if (!(await admitDeploymentMachinesInTx(tx, input.owner, machines)).ok) return 'source_move_computers_unavailable';
    const references = await readProjectSourceContentReferencesInTx(tx, { sourceIds: [input.source.id] });
    const inputs: Parameters<typeof admitDeploymentStoredContentReadsInTx>[2][number][] = references
        .filter(reference => reference.expectedStoredKind !== PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1)
        .map(reference => ({ reference, expectedStoredKind: reference.expectedStoredKind, access: 'read', owner: input.owner,
            // A saved Version reference is already the Source's custody, including during Move.
            ...(reference.expectedStoredKind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 ? { sourceControlsContent: true } : {}),
        }));
    const uniqueArtifactIds = [...new Set(references.map(reference => reference.contentArtifactId))];
    const headerReads = uniqueArtifactIds.length === 0
        ? new Map<string, AdmittedHeaderRead>()
        : new Map((await readArtifactHeadersForCallerInTx(tx, { actorAccountId, artifactIds: uniqueArtifactIds }))
            .map(item => [item.artifactId, item.read]));
    if ((await admitDeploymentStoredContentReadsInTx(tx, headerReads, inputs)).some(Boolean)) return 'source_move_documents_unavailable';
    const [audience, destinationMembers] = await resolveProjectSourceAudiencesInTx(tx, [
        input.source,
        ...(input.owner.kind === 'team' ? [{ ...input.source, owner: input.owner, audience: [] }] : []),
    ]);
    const versionContents = new Set(references.flatMap(reference => reference.expectedStoredKind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1
        ? [reference.contentArtifactId] : []));
    const readiness = await recipientsReadyBatchInTx(tx, actorAccountId, uniqueArtifactIds, headerReads, audience, new Set(destinationMembers), versionContents);
    if (!readiness) return 'source_move_documents_unavailable';
    const details = readiness.awaitingSignIn.length ? { documentRecipientsAwaitingSignIn: readiness.awaitingSignIn } : null;
    if (!readiness.ok) return details ? { error: 'source_move_documents_unavailable', details } : 'source_move_documents_unavailable';
    return details;
}
