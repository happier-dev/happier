import type { TriageEntryRefV1, TriageEntryRepositoryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageListRowV1 } from './listWindow.js';

export type TriageListPreviewAddressV1 = Readonly<{ key: string; repository: TriageEntryRepositoryRefV1 }>;
export type TriageListRowPreviewV1 = TriageListPreviewAddressV1 & Readonly<{ headSha: string }>;
export type TriageListPreviewMemberV1 = Readonly<{ entryRef: TriageEntryRefV1; address: TriageListPreviewAddressV1 }>;

export function projectTriageRowPreview(row: TriageListRowV1): TriageListRowPreviewV1 | undefined {
    const observed = row.presence.kind === 'present' ? row.content?.outcome : undefined;
    const key = observed?.snapshot.previewKey;
    const headSha = observed?.snapshot.reviewRevision?.headSha;
    const repository = observed?.repository;
    return key === undefined || headSha === undefined || repository === undefined ? undefined : { key, repository, headSha };
}

/** A head change updates the row's badge without changing its live query. */
export function sameTriagePreviewAddressV1(left?: TriageListPreviewAddressV1, right?: TriageListPreviewAddressV1): boolean {
    return left?.key === right?.key && (left === undefined || right !== undefined
        && left.repository.kind === right.repository.kind
        && left.repository.deployment === right.repository.deployment
        && left.repository.repository === right.repository.repository);
}
