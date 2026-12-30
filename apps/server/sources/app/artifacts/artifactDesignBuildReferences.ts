import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { ArtifactDesignBuildPictureReferencesV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import type { ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';

export function readArtifactDesignBuildManifestBlobReferences(manifest: Extract<StoredJsonContentEnvelope, { t: 'plain' }>,
    blobIds: ReadonlySet<string>): readonly ArtifactBlobReferenceV1[] | null {
    const pictures = ArtifactDesignBuildPictureReferencesV1Schema.safeParse(manifest.v);
    if (!pictures.success) return null;
    const refs = pictures.data.views.flatMap(({ reference, built }) => [reference, built].filter(value => value !== undefined));
    const actual = new Set(refs.map(ref => ref.blobId));
    return actual.size === blobIds.size && refs.every(ref => blobIds.has(ref.blobId)) ? refs : null;
}

type Dialect = ReturnType<typeof storageSql>;
type Sql = ReturnType<Dialect['sql']['sql']>;

export function artifactDesignBuildBlobIndexContains(dialect: Dialect, ids: Sql, blobId: Sql): Sql {
    const { sql } = dialect;
    if (dialect.mysql) return sql.sql`JSON_CONTAINS(${ids}, JSON_QUOTE(${blobId}))`;
    if (dialect.dialect === 'sqlite') return sql.sql`EXISTS (SELECT 1 FROM json_each(${ids}) build_blob WHERE build_blob.value = ${blobId})`;
    return sql.sql`jsonb_exists(${ids}::jsonb, ${blobId})`;
}

export async function isArtifactDesignBuildBlobInTx(tx: Pick<Tx, '$queryRaw'>, artifactId: string, blobId: string): Promise<boolean> {
    const dialect = storageSql();
    const { sql, identifier: name } = dialect;
    const contains = artifactDesignBuildBlobIndexContains(dialect, sql.sql`d.${name('blobIds')}`, sql.sql`${blobId}`);
    const match = await tx.$queryRaw<ReadonlyArray<{ found: number }>>(sql.sql`
        SELECT 1 AS found FROM ${name('ArtifactDesignBuild')} d
        WHERE d.${name('artifactId')} = ${artifactId} AND d.${name('deletedAt')} IS NULL AND ${contains}
        LIMIT 1`);
    return match.length !== 0;
}

export function addArtifactDesignBuildBlobIds(ids: Set<string>, builds: readonly Readonly<{ blobIds: unknown }>[]): Set<string> {
    for (const build of builds) {
        if (!Array.isArray(build.blobIds)) continue;
        for (const id of build.blobIds) {
            if (typeof id === 'string') ids.add(id);
        }
    }
    return ids;
}

/** The clear picture index is retained with every live Build and outlives Design revision history. */
export async function readArtifactDesignBuildBlobIdsInTx(tx: Pick<Tx, 'artifactDesignBuild'>, artifactId: string): Promise<Set<string>> {
    return addArtifactDesignBuildBlobIds(new Set(), await tx.artifactDesignBuild.findMany({
        where: { artifactId, deletedAt: null },
        select: { blobIds: true },
    }));
}
