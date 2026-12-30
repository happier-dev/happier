import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { isDeepStrictEqual } from 'node:util';
import * as privacyKit from 'privacy-kit';
import { ProjectDeploymentDefaultsPayloadV1Schema, type ProjectDeploymentDefaultsReadInputV1,
    type ProjectDeploymentDefaultsSetInputV1, type ProjectDeploymentDefaultsChangeHintV1,
    type ProjectDeploymentDefaultsOutputV1 } from '@happier-dev/protocol';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1,
    PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { projectSourceContentTeamCustodyLevels } from './sources/projectSourceContentReferences';
import { isDeploymentBackupConfigureNativeAdmissionV1, isDeploymentTelemetryNativeAdmissionV1, type ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readDeploymentConfigurationDefaultsAdmission } from '@/app/deployments/deploymentConfigurationDefaultsAdmission';
import { readArtifactForCallerInTx, resolveArtifactAudienceInTx } from '@/app/artifacts/artifactAccessService';
import { markAccountChangesBatch } from '@/app/changes/markAccountChanged';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { sessionAccessAuthenticationFromTeamOperation } from '@/app/session/access/sessionAccessAuthentication';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import type { Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prismaErrors';
import { lockProjectSourceForDefaultsInTx } from './sources/projectSourceWriteLock';
import { resolveProjectSourceAccessInTx, readProjectSourceCustodyInTx, readProjectSourcesCustodyInTx, resolveProjectSourceAudienceInTx } from './sources/projectSourceService';

type ContentReference = NonNullable<ProjectDeploymentDefaultsSetInputV1['content']>;
export type ProjectDeploymentDefaultsReadInput = ProjectDeploymentDefaultsReadInputV1;
export type ProjectDeploymentDefaultsSetInput = ProjectDeploymentDefaultsSetInputV1;
type FailureCode = Extract<ProjectDeploymentDefaultsOutputV1, { ok: false }>['error'];
const failure = (error: FailureCode) => ({ ok: false as const, error });
type Authentication = Partial<TeamOperationAuthenticationContext>;
type DefaultsRow = NonNullable<Awaited<ReturnType<Tx['projectDeploymentDefaults']['findUnique']>>>;

function reference(row: DefaultsRow | null): ContentReference | null {
    return row?.contentArtifactId && row.contentHeaderVersion !== null && row.contentBodyVersion !== null
        && row.contentHeaderVersion > 0 && row.contentBodyVersion > 0
        ? { contentArtifactId: row.contentArtifactId, contentHeaderVersion: row.contentHeaderVersion, contentBodyVersion: row.contentBodyVersion }
        : null;
}

function malformedReference(row: DefaultsRow | null, content: ContentReference | null): boolean {
    return row !== null && (row.contentArtifactId !== null || row.contentHeaderVersion !== null || row.contentBodyVersion !== null) && content === null;
}

/** The existing Artifact owner alone decides mode, key custody and recipient readiness. */
async function admitContentInTx(tx: Tx, actorAccountId: string, projectSourceId: string, content: ContentReference,
    audience: readonly string[] | null, access: 'read' | 'write', authentication?: Authentication,
) {
    const artifactInput = { actorAccountId, artifactId: content.contentArtifactId,
        authentication: sessionAccessAuthenticationFromTeamOperation(authentication) };
    const read = access === 'write'
        ? await readArtifactForCallerInTx(tx, artifactInput)
        : await readArtifactForCallerInTx(tx, { ...artifactInput, projection: 'headers' });
    if (!read.ok || read.artifact.publicAudience !== 'none' || read.artifact.kindHint !== PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1
        || (access === 'write' && !hasResourceAccessLevelV1(read.artifact.access, 'edit'))) return failure('project_defaults_content_unavailable');
    if (read.artifact.headerVersion !== content.contentHeaderVersion || read.artifact.bodyVersion !== content.contentBodyVersion) {
        return failure('project_defaults_conflict');
    }
    if (audience) {
        // The Project's people read these defaults once it refers to them; nobody else may read them already.
        const projectReaders = new Set(audience);
        if ((await resolveArtifactAudienceInTx(tx, content.contentArtifactId)).some(accountId => !projectReaders.has(accountId))) {
            return failure('project_defaults_content_unavailable');
        }
    }
    if (access === 'write' && read.artifact.encryptionMode === 'plain') {
        if (!read.artifact.body) return failure('project_defaults_content_unavailable');
        const envelope = ArtifactBodyEnvelopeV1StoredSchema.safeParse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(read.artifact.body)));
        if (!envelope.success || typeof envelope.data.body !== 'string') return failure('project_defaults_content_unavailable');
        let body: unknown;
        try { body = JSON.parse(envelope.data.body); } catch { return failure('project_defaults_content_unavailable'); }
        const opened = ProjectDeploymentDefaultsPayloadV1Schema.safeParse(body);
        if (!opened.success || opened.data.projectSourceId !== projectSourceId) return failure('project_defaults_content_unavailable');
    }
    return { ok: true as const };
}

/** Admit new Source demand once; signed preparation consumes its captured Source before the same content read. */
export async function readProjectDeploymentDefaultsInTx(tx: Tx, actorAccountId: string, input: ProjectDeploymentDefaultsReadInput,
    authentication: Authentication = {},
    admittedBinding?: ExternalActionExecutionAuthorizationBindingV1,
): Promise<ProjectDeploymentDefaultsOutputV1> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) return failure('project_defaults_unavailable');
    let sourceRevision: number;
    const native = admittedBinding?.deploymentNativeAdmission;
    if (admittedBinding && (isDeploymentBackupConfigureNativeAdmissionV1(native) || isDeploymentTelemetryNativeAdmissionV1(native)
        || readDeploymentConfigurationDefaultsAdmission(admittedBinding))) {
        // The HTTP purpose owner already bound this exact Source to the admitted Environment.
        // Consume custody for the response revision; do not re-admit Source management.
        if (admittedBinding.accountId !== actorAccountId || admittedBinding.serverIdentityId !== input.serverId)
            return failure('project_defaults_unavailable');
        const custody = await readProjectSourceCustodyInTx(tx, input.projectSourceId);
        if (!custody) return failure('project_defaults_unavailable');
        sourceRevision = custody.source.revision;
    } else if (admittedBinding?.deploymentPreparationAdmission) {
        const preparation = admittedBinding.deploymentPreparationAdmission;
        const source: Readonly<{ id: string; revision?: number }> | undefined = preparation.operation === 'setup'
            ? preparation.catalogSources?.find(selected => selected.source.id === input.projectSourceId)?.source
            : 'source' in preparation ? preparation.source : undefined;
        if (admittedBinding.accountId !== actorAccountId || admittedBinding.serverIdentityId !== input.serverId
            || !source || source.id !== input.projectSourceId) return failure('project_defaults_unavailable');
        if (source.revision !== undefined) {
            sourceRevision = source.revision;
        } else {
            // Setup/create capture Source identity only; the response still needs its metadata revision.
            const custody = await readProjectSourceCustodyInTx(tx, source.id);
            if (!custody) return failure('project_defaults_unavailable');
            sourceRevision = custody.source.revision;
        }
    } else {
        const source = await resolveProjectSourceAccessInTx(tx, actorAccountId, input.projectSourceId, authentication);
        if (!source.ok) return failure('project_defaults_unavailable');
        sourceRevision = source.source.revision;
    }
    const loaded = await readProjectDeploymentDefaultsContentInTx(tx, actorAccountId, input.projectSourceId, undefined, authentication);
    return loaded.ok ? { ...loaded, projectSourceId: input.projectSourceId, sourceRevision } : loaded;
}

/** Exact content admission after the caller has admitted the Source in this transaction. */
export async function readProjectDeploymentDefaultsContentInTx(tx: Tx, actorAccountId: string, projectSourceId: string,
    prospectiveOwner?: ProjectSourceOwnerV1, authentication?: Authentication,
) {
    const row = await tx.projectDeploymentDefaults.findUnique({ where: { projectSourceId } });
    const content = reference(row);
    if (malformedReference(row, content)) return failure('project_defaults_content_unavailable');
    if (content) {
        const admitted = await admitContentInTx(tx, actorAccountId, projectSourceId, content, null, 'read', authentication);
        if (!admitted.ok) return admitted;
        // A member's direct grant cannot replace the future Team's durable write grant.
        if (prospectiveOwner?.kind === 'team' && !await tx.artifactGrant.findFirst({ where: { principalKind: 'team',
            artifactId: content.contentArtifactId, teamId: prospectiveOwner.teamId,
            accessLevel: { in: projectSourceContentTeamCustodyLevels(PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1) },
            team: { archivedAt: null },
        }, select: { artifactId: true } })) return failure('project_defaults_content_unavailable');
        if (prospectiveOwner?.kind === 'account') {
            const ownerRead = await admitContentInTx(tx, prospectiveOwner.accountId, projectSourceId, content, null, 'write');
            if (!ownerRead.ok) return ownerRead;
        }
    }
    return { ok: true as const, revision: row?.revision ?? 0, content };
}

function storedDefaultsContent(content: ContentReference | null) {
    return content ?? { contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null };
}

async function updateExistingDefaultsInTx(tx: Tx, projectSourceId: string,
    expected: { revision: number } | { contentArtifactId: string }, content: ContentReference | null,
) {
    try {
        return await tx.projectDeploymentDefaults.update({
            where: { projectSourceId, ...expected },
            data: { ...storedDefaultsContent(content), revision: { increment: 1 } },
            select: { revision: true },
        });
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2025')) return null;
        throw error;
    }
}

async function publishDefaultsChangeInTx(tx: Tx, projectSourceId: string, revision: number, audience: readonly string[]) {
    await markAccountChangesBatch(tx, [{
        accountIds: audience,
        entityId: `projects:${projectSourceId}:deploymentDefaults`,
        hint: { projectSourceId, key: 'deploymentDefaults', revision } satisfies ProjectDeploymentDefaultsChangeHintV1,
    }]);
}

/** Clear only the retired Artifact and keep the surviving Project's revision history. */
export async function clearProjectDeploymentDefaultsForErasedArtifactInTx(tx: Tx, projectSourceId: string, contentArtifactId: string) {
    const changed = await updateExistingDefaultsInTx(tx, projectSourceId, { contentArtifactId }, null);
    if (!changed) return;
    const source = (await readProjectSourcesCustodyInTx(tx, [projectSourceId])).get(projectSourceId)?.source;
    if (source) await publishDefaultsChangeInTx(tx, projectSourceId, changed.revision, await resolveProjectSourceAudienceInTx(tx, [source]));
}

/** Source and content revisions bind one prepared defaults leaf; configured domain records are untouched. */
export async function setProjectDeploymentDefaultsInTx(tx: Tx, actorAccountId: string, input: ProjectDeploymentDefaultsSetInput,
    authentication: Authentication = {},
): Promise<ProjectDeploymentDefaultsOutputV1> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) return failure('project_defaults_unavailable');
    // Serialize the first leaf insertion with Source authority changes at its existing parent.
    await lockProjectSourceForDefaultsInTx(tx, input.projectSourceId);
    const source = await resolveProjectSourceAccessInTx(tx, actorAccountId, input.projectSourceId, authentication);
    if (!source.ok) return failure('project_defaults_unavailable');
    if (!source.canManage) return failure('project_defaults_access_denied');
    const row = await tx.projectDeploymentDefaults.findUnique({ where: { projectSourceId: input.projectSourceId } });
    const previous = reference(row);
    if (malformedReference(row, previous)) return failure('project_defaults_content_unavailable');
    if (source.source.revision !== input.expectedSourceRevision || (row?.revision ?? 0) !== input.expectedRevision) {
        return failure('project_defaults_conflict');
    }
    const audience = await resolveProjectSourceAudienceInTx(tx, [source.source]);
    if (input.content) {
        const admitted = await admitContentInTx(tx, actorAccountId, input.projectSourceId, input.content, audience, 'write', authentication);
        if (!admitted.ok) return admitted;
    }
    if (isDeepStrictEqual(previous, input.content)) {
        return { ok: true as const, projectSourceId: input.projectSourceId, sourceRevision: source.source.revision, revision: row?.revision ?? 0, content: input.content };
    }
    const saved = row
        ? await updateExistingDefaultsInTx(tx, input.projectSourceId, { revision: input.expectedRevision }, input.content)
        : await tx.projectDeploymentDefaults.create({
            data: { projectSourceId: input.projectSourceId, ...storedDefaultsContent(input.content) },
            select: { revision: true },
        });
    if (!saved) return failure('project_defaults_conflict');
    const { revision } = saved;
    await publishDefaultsChangeInTx(tx, input.projectSourceId, revision, audience);
    return { ok: true as const, projectSourceId: input.projectSourceId, sourceRevision: source.source.revision, revision, content: input.content };
}
