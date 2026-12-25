import { createArtifactReadBatchHttpResponse } from './artifactStoreBoundary';

/**
 * A Home's answers for one encrypted item whose key this Account doesn't have yet: its content is refused and only
 * its header row says it is locked. Every other request is `null`, so the caller's own boundary answers it.
 */
export function createLockedArtifactHttpHandler(item: Readonly<{ id: string; kindHint: string }>) {
    let reads = 0;
    const row = { id: item.id, kind: 'other', kindHint: item.kindHint, ownerAccountId: 'manager', access: 'view', encryptionMode: 'e2ee',
        publicAudience: 'retained', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
    return {
        /** What the Home lists for it. */
        row,
        /** How often this item's content was asked for. */
        reads: () => reads,
        handle: (path: string, init?: RequestInit): Response | null => {
            if (path === `/v1/artifacts/${item.id}`) {
                reads += 1;
                return Response.json({ error: 'artifact_content_unavailable' }, { status: 409 });
            }
            if (path !== '/v1/artifacts/read') return null;
            const request = JSON.parse(String(init?.body));
            if (!request.artifactIds.includes(item.id)) return null;
            if (request.projection !== 'headers') reads += 1;
            return createArtifactReadBatchHttpResponse(request, artifactId => artifactId !== item.id
                ? { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }
                : request.projection === 'headers' ? { artifactId, ok: true, recipientCensus: null, artifact: row }
                    : { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false });
        },
    };
}
