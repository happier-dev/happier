import type { ResourceContextStorageAdapter } from '@/app/session/access/sessionContextInjection';
import { resolveResourceGrantAccessFromFacts, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { artifactGrantStorageAdapter } from './artifactGrantStorageAdapter';
import { projectArtifactPublicAudience, resolveArtifactAccessBatchInTx, resolveArtifactAccessInTx, resolveArtifactAudiencesInTx } from './artifactAccessService';

/**
 * The existing Artifact HTTP/socket or signed Action-effect boundary admits the credential.
 * This adapter supplies that admitted writer's grants, never independent credential authority.
 */
export const artifactContextStorageAdapter: ResourceContextStorageAdapter = {
    // Delegate at call time: the grant adapter sits in a runtime import cycle (teams ↔ discussions ↔ artifacts).
    readAccessFactsBatchInTx: (tx, resourceIds, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsBatchInTx(tx, resourceIds, actorAccountId),
    readAccessFactsInTx: (tx, resourceId, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsInTx(tx, resourceId, actorAccountId),
    readStructuralAudiencesInTx: (tx, artifactIds) => resolveArtifactAudiencesInTx(tx, artifactIds),
    resolveConfigurerAccessInTx(tx, { resourceId, ...input }) {
        return resolveArtifactAccessInTx(tx, { artifactId: resourceId, ...input });
    },
    async resolveConfigurerAccessBatchInTx(tx, { resourceIds, ...input }) {
        const access = await resolveArtifactAccessBatchInTx(tx, { artifactIds: resourceIds, ...input });
        return new Map(resourceIds.map(resourceId => [resourceId, access.get(resourceId) ?? null] as const));
    },
    async hasPublicAudienceInTx(tx, artifactId) {
        const links = await tx.artifact.findUnique({ where: { id: artifactId },
            select: { publicShare: { select: { expiresAt: true } }, signedInLink: { select: { artifactId: true } } } });
        return links !== null && projectArtifactPublicAudience(links.publicShare, links.signedInLink !== null) === 'retained';
    },
};

/** A new Artifact has exactly its transaction-admitted owner, before any grant exists. */
export function newArtifactContextStorageAdapter(input: Readonly<{
    artifactId: string; ownerAccountId: string; encryptionMode: 'plain' | 'e2ee';
}>): ResourceContextStorageAdapter {
    const facts: ResourceGrantAccessFacts = { ownerAccountId: input.ownerAccountId, encryptionMode: input.encryptionMode,
        accountGrants: [], teamGrants: [], groupGrants: [] };
    return {
        async readAccessFactsBatchInTx(_tx, artifactIds) {
            return new Map(artifactIds.includes(input.artifactId) ? [[input.artifactId, facts]] : []);
        },
        async readAccessFactsInTx(tx, artifactId, actorAccountId) {
            return (await this.readAccessFactsBatchInTx(tx, [artifactId], actorAccountId)).get(artifactId) ?? null;
        },
        async resolveConfigurerAccessInTx(_tx, request) {
            return request.resourceId === input.artifactId ? resolveResourceGrantAccessFromFacts(facts, request.actorAccountId) : null;
        },
        async resolveConfigurerAccessBatchInTx(_tx, request) {
            return new Map(request.resourceIds.map(resourceId => [
                resourceId,
                resourceId === input.artifactId ? resolveResourceGrantAccessFromFacts(facts, request.actorAccountId) : null,
            ] as const));
        },
    };
}
