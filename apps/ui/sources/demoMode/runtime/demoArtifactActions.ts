import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactAccessActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { isArtifactReadHeaderVersionAvailableV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readMemoryDocInLibrary, readPromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ReviewListRequestV1Schema, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { normalizePlainArtifactRow } from '@/sync/domains/artifacts/normalizePlainArtifactRow';
import { storage } from '@/sync/domains/state/storage';
import { demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';

export function registerDemoArtifactActions(backend: DemoBackend, story: DemoStory): void {
    // Use the same plain wire envelope and inventory writer as the other story Artifacts.
    const template = story.artifacts[0];
    const projectDocs = [
        { id: 'demo-checkout-prompt', title: 'Review the mobile checkout', kind: 'prompt_doc.v2',
            body: { v: 1, markdown: 'Review the mobile checkout at 390 px. Check the order total, keyboard navigation, and payment errors.',
                createdAtMs: story.nowMs, updatedAtMs: story.nowMs } },
        { id: 'demo-checkout-memory', title: 'Northstar checkout notes', kind: 'memory_doc.v1',
            body: { v: 1, topics: [], index: [{ id: 'mobile-review-width', text: 'Use a 390 px viewport for the mobile checkout review.',
                createdAtMs: story.nowMs, sourceSessionRef: { serverId: story.serverId, sessionId: story.featuredSessionId } }] } },
    ];
    const artifactRows = [...story.artifacts, ...projectDocs.map(doc => ({
        ...template, id: doc.id,
        provenance: null,
        provenanceDataEncryptionKey: null,
        header: encodePlainArtifactStoredContent({ v: 1, title: doc.title, kind: doc.kind, draft: false, sessions: [story.featuredSessionId] }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(doc.body) }),
    }))];
    const artifacts = artifactRows.map(row => normalizePlainArtifactRow(row, { includeBody: true }));
    const byId = new Map(artifacts.map(artifact => [artifact.id, artifact]));
    const { applyArtifacts, artifacts: previous } = storage.getState();
    applyArtifacts(artifacts, previous);

    const revision = (artifact: (typeof artifacts)[number]) => ({
        headerVersion: artifact.headerVersion ?? 0, bodyVersion: artifact.bodyVersion ?? 0,
    });
    const store = {
        read: async (id: string) => {
            const artifact = byId.get(id);
            return artifact ? { id, header: artifact.rawHeader ?? artifact.header ?? null,
                body: typeof artifact.body === 'string' ? artifact.body : null, revision: revision(artifact) } : null;
        },
    };
    backend.registerAction('artifact.get', (input, _context, options) => {
        const { artifactId, revision: requested } = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
        const artifact = byId.get(artifactId);
        if (!artifact) return requested
            ? { ok: false, errorCode: 'not_found', error: 'not_found' }
            : { ok: true, result: { artifact: null } };
        if (requested && (artifact.bodyVersion !== requested.bodyVersion
            || !isArtifactReadHeaderVersionAvailableV1(artifact.headerVersion, requested.headerVersion))) {
            return { ok: false, errorCode: 'artifact_revision_unavailable', error: 'The exact Artifact revision is unavailable.' };
        }
        const view = options?.artifactView;
        if (view?.artifactId === artifactId && requested?.headerVersion === undefined && view.revision?.bodyVersion === requested?.bodyVersion) {
            view.capture(artifact, requested ? { latest: artifact, savedAt: artifact.updatedAt } : undefined);
        }
        return { ok: true, result: { artifact: { artifactId, header: artifact.rawHeader, body: artifact.body,
            ownerAccountId: artifact.ownerAccountId, access: artifact.access, publicAudience: artifact.publicAudience,
            seq: artifact.seq, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt, revision: revision(artifact) } } };
    });
    backend.registerAction('artifact.access.grants.list', input => {
        const { artifactId } = ArtifactAccessActionInputSchemasV1['artifact.access.grants.list'].parse(input);
        const ownerAccountId = artifactId === story.workflow.id ? story.profile.id : byId.get(artifactId)?.ownerAccountId;
        if (ownerAccountId !== story.profile.id) return demoUnavailableResult();
        return { ok: true, result: { artifactId, ownerAccountId, access: 'owner', grants: [] } };
    });
    // The story has no Reviews. Pages that list them beside other work read an empty list.
    backend.registerAction('reviews.list', input => {
        ReviewListRequestV1Schema.parse(input);
        return { ok: true, result: { items: [], cursor: null } satisfies ReviewListResponseV1 };
    });
    backend.registerAction('prompts.library.list', input => {
        const parsed = getActionSpec('prompts.library.list').inputSchema.parse(input) as { query?: string };
        const doc = projectDocs[0];
        const matches = !parsed.query || doc.title.toLowerCase().includes(parsed.query.toLowerCase());
        return { ok: true, result: { items: matches ? [{ artifactId: doc.id, title: doc.title, folderId: null,
            tags: [], favorite: false, updatedAtMs: story.nowMs }] : [], coverage: 'complete' } };
    });
    backend.registerAction('prompt_doc.get', async (input, context) => {
        const { artifactId } = getActionSpec('prompt_doc.get').inputSchema.parse(input) as { artifactId: string };
        const result = await readPromptDocInLibrary({ store, artifactId, signal: context?.signal });
        return result.ok ? { ok: true, result } : { ok: false, errorCode: result.errorCode, error: result.errorCode };
    });
    backend.registerAction('memory.read', async (input, context) => {
        const parsed = getActionSpec('memory.read').inputSchema.parse(input) as { ref: { artifactId: string }; topic?: string };
        try {
            const result = await readMemoryDocInLibrary({ store, artifactId: parsed.ref.artifactId, topic: parsed.topic,
                nowMs: () => story.nowMs, signal: context?.signal });
            return { ok: true, result };
        } catch (error) {
            if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
                return { ok: false, errorCode: error.code, error: error.code };
            }
            throw error;
        }
    });
}
