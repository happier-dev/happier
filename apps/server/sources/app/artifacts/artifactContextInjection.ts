import { isPublicSessionShareActive } from '@/app/share/publicSessionSharePublication';
import type { ResourceContextStorageAdapter } from '@/app/session/access/sessionContextInjection';
import { resolveResourceGrantAccessBatchInTx, resolveResourceGrantAccessInTx, resolveResourceGrantAccessFromFacts, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { artifactGrantStorageAdapter } from './artifactGrantStorageAdapter';

/**
 * The existing Artifact HTTP/socket or signed Action-effect boundary admits the credential.
 * This adapter supplies that admitted writer's grants, never independent credential authority.
 */
export const artifactContextStorageAdapter: ResourceContextStorageAdapter = {
    // Delegate at call time: the grant adapter sits in a runtime import cycle (teams ↔ discussions ↔ artifacts).
    readAccessFactsBatchInTx: (tx, resourceIds, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsBatchInTx(tx, resourceIds, actorAccountId),
    readAccessFactsInTx: (tx, resourceId, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsInTx(tx, resourceId, actorAccountId),
    resolveConfigurerAccessInTx(tx, input) {
        return resolveResourceGrantAccessInTx(tx, artifactGrantStorageAdapter, input);
    },
    async resolveConfigurerAccessBatchInTx(tx, input) {
        if (input.factsById) {
            return new Map(input.resourceIds.map(resourceId => {
                const facts = input.factsById!.get(resourceId);
                return [resourceId, facts ? resolveResourceGrantAccessFromFacts(facts, input.actorAccountId) : null] as const;
            }));
        }
        const decisions = await resolveResourceGrantAccessBatchInTx(tx, artifactGrantStorageAdapter, input);
        return new Map(input.resourceIds.map((resourceId, index) => [resourceId, decisions[index] ?? null] as const));
    },
    async hasPublicAudienceInTx(tx, artifactId) {
        const publication = await tx.publicSessionShare.findUnique({ where: { artifactId }, select: { expiresAt: true } });
        return isPublicSessionShareActive(publication);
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
