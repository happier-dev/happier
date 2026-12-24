import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { artifactVisibleWhere } from './artifactClassification';

export type ArtifactTeamAudiencePair = Readonly<{ artifactId: string; teamId: string }>;

export type ArtifactTeamAudience = ArtifactTeamAudiencePair & Readonly<{ relationship: 'ownership' | 'grant' }>;

export function artifactTeamAudiencePairKey(artifactId: string, teamId: string): string {
    return `${artifactId}\0${teamId}`;
}

type PairSelection = Readonly<{
    artifactWhere?: Prisma.ArtifactWhereInput;
    artifactBindings?: number;
} & (
    { candidatePairs: readonly ArtifactTeamAudiencePair[]; artifactIds?: never; teamIds?: never }
    | { candidatePairs?: never; artifactIds: readonly string[]; teamIds?: readonly string[] }
    | { candidatePairs?: never; artifactIds?: readonly string[]; teamIds: readonly string[] }
)>;

/** An exact source narrows candidate Teams before the membership owner admits the caller. */
export function artifactTeamAudienceMembershipWhere(artifactIds: readonly string[]): Prisma.TeamWhereInput {
    return { OR: [
        { artifactGrants: { some: { principalKind: 'team', artifactId: { in: [...artifactIds] } } } },
        { ownedArtifacts: { some: { accountId: null, id: { in: [...artifactIds] } } } },
    ] };
}

/** A Team participates structurally through native ownership or an explicit Team grant.
 * The caller still consumes the effective membership and Artifact access owners for admission. */
export async function readArtifactTeamAudiencePairsInTx(tx: Tx, input: PairSelection): Promise<ArtifactTeamAudience[]> {
    const selectPairs = async (filters: Readonly<{ artifact: Prisma.ArtifactWhereInput; grant: Prisma.ArtifactGrantWhereInput }>) => {
        const scope = [artifactVisibleWhere, ...(input.artifactWhere ? [input.artifactWhere] : [])];
        // One after the other: a transaction has one connection.
        const teamOwned = await tx.artifact.findMany({
            where: { accountId: null, ownerTeamId: { not: null }, AND: [...scope, filters.artifact] },
            select: { id: true, ownerTeamId: true },
        });
        const teamGranted = await tx.artifactGrant.findMany({
            where: { principalKind: 'team', ...filters.grant, artifact: { AND: scope } },
            select: { artifactId: true, teamId: true },
        });
        return [
            ...teamOwned.flatMap(row => row.ownerTeamId ? [{ artifactId: row.id, teamId: row.ownerTeamId, relationship: 'ownership' as const }] : []),
            ...teamGranted.flatMap(row => row.teamId ? [{ artifactId: row.artifactId, teamId: row.teamId, relationship: 'grant' as const }] : []),
        ];
    };

    const fixedBindings = (input.artifactBindings ?? 0) + 2;
    const pairs = new Map<string, ArtifactTeamAudience>();
    const retain = (rows: readonly ArtifactTeamAudience[]) => {
        for (const pair of rows) {
            const key = artifactTeamAudiencePairKey(pair.artifactId, pair.teamId);
            if (pair.relationship === 'ownership' || !pairs.has(key)) pairs.set(key, pair);
        }
    };
    if (input.candidatePairs !== undefined) {
        const uniquePairs = new Map(input.candidatePairs.map(pair => [artifactTeamAudiencePairKey(pair.artifactId, pair.teamId), pair]));
        for (const chunk of portableQueryChunks({ values: [...uniquePairs.values()], bindingsPerValue: 2, fixedBindings })) {
            retain(await selectPairs({
                artifact: { OR: chunk.map(pair => ({ id: pair.artifactId, ownerTeamId: pair.teamId })) },
                grant: { OR: chunk.map(pair => ({ artifactId: pair.artifactId, teamId: pair.teamId })) },
            }));
        }
    } else {
        const teamChunks = input.teamIds === undefined ? [undefined] : portableQueryChunks({
            values: [...new Set(input.teamIds)], bindingsPerValue: 2, fixedBindings,
        });
        for (const teams of teamChunks) {
            const team = teams === undefined ? undefined : { in: [...teams] };
            const artifactChunks = input.artifactIds === undefined ? [undefined] : portableQueryChunks({
                values: [...new Set(input.artifactIds)], bindingsPerValue: 1, fixedBindings: fixedBindings + (teams?.length ?? 0),
            });
            for (const artifacts of artifactChunks) {
                const artifact = artifacts === undefined ? undefined : { in: [...artifacts] };
                retain(await selectPairs({
                    artifact: { ...(artifact ? { id: artifact } : {}), ...(team ? { ownerTeamId: team } : {}) },
                    grant: { ...(artifact ? { artifactId: artifact } : {}), ...(team ? { teamId: team } : {}) },
                }));
            }
        }
    }
    return [...pairs.values()];
}
