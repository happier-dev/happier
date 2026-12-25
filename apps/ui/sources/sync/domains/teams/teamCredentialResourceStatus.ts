import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';

/** The catalog owns currentness; missing data never establishes Home reachability. */
export type TeamCredentialResourceStatus =
    | Readonly<{ kind: 'pending' }>
    | Readonly<{ kind: 'current' }>
    | Readonly<{ kind: 'failed'; code: string; reason?: ScopedSnapshotError['kind'] }>
    | Readonly<{ kind: 'homeUnreachable' }>;

/** A shared Provider connection that its owner's computer has not been asked about, or did not answer for. Nothing is known against it. */
export function isTeamCredentialSourceUnobserved(resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1): boolean {
    return resource.sourcePresentation === null && resource.readiness.kind === 'broker_unavailable'
        && resource.readiness.reason === 'projection_unavailable';
}

export type TeamCredentialResourceStatusByKey = ReadonlyMap<string, TeamCredentialResourceStatus>;
