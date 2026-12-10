import { ARTIFACT_PEOPLE_SHARING_DISALLOWED_KINDS_V1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { ArtifactCoarseKindV1Schema, artifactKindHasIndexedChildrenV1, decodeArtifactKindV1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { storageSql } from '@/storage/storageSql';

const classifiedKindPrefixes = ArtifactCoarseKindV1Schema.options.map(kind => `v1:${kind}:`);
const deniedExactKinds = ARTIFACT_PEOPLE_SHARING_DISALLOWED_KINDS_V1.flatMap(kindHint => [kindHint,
    ...ArtifactCoarseKindV1Schema.options.map(kind => encodeArtifactKindV1({ kind, kindHint }))]);
const deniedKindPrefixes = ARTIFACT_PEOPLE_SHARING_DISALLOWED_KINDS_V1.filter(artifactKindHasIndexedChildrenV1)
    .flatMap(kindHint => [`${kindHint}#`, ...ArtifactCoarseKindV1Schema.options.map(kind => encodeArtifactKindV1({ kind, kindHint: `${kindHint}#` }))]);
const deniedExactKindSet = new Set(deniedExactKinds);

/** Use the stored, server-readable kind to apply the protocol's People-sharing policy. */
export function artifactKindAllowsFolderInheritance(storedKind: string | null): boolean {
    return storedKind !== null
        && decodeArtifactKindV1(storedKind).classified
        && !deniedExactKindSet.has(storedKind)
        && !deniedKindPrefixes.some(prefix => storedKind.startsWith(prefix));
}

/** Same byte-exact stored-kind selection for aggregates that cannot load Artifact rows. */
export function artifactFolderKindSqlPredicate() {
    const { sql, identifier, mysql } = storageSql();
    const column = sql.sql`a.${identifier('kind')}`;
    const exact = mysql ? sql.sql`CAST(${column} AS BINARY)` : column;
    const literal = (value: string) => mysql ? sql.sql`CAST(${value} AS BINARY)` : sql.sql`${value}`;
    const hasPrefix = (prefix: string) => mysql ? sql.sql`LEFT(${exact}, ${prefix.length}) = ${literal(prefix)}`
        : sql.sql`substr(${exact}, 1, ${prefix.length}) = ${literal(prefix)}`;
    const lacksPrefix = (prefix: string) => mysql ? sql.sql`LEFT(${exact}, ${prefix.length}) <> ${literal(prefix)}`
        : sql.sql`substr(${exact}, 1, ${prefix.length}) <> ${literal(prefix)}`;
    return sql.sql`(${column} IS NOT NULL AND (${sql.join(classifiedKindPrefixes.map(hasPrefix), ' OR ')})
        AND ${exact} NOT IN (${sql.join(deniedExactKinds.map(literal))})
        ${deniedKindPrefixes.length === 0 ? sql.empty : sql.sql`AND ${sql.join(deniedKindPrefixes.map(lacksPrefix), ' AND ')}`})`;
}
