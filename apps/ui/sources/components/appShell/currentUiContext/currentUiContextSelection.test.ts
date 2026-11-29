import { describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindContextualActionToolInput } from '@happier-dev/protocol/actions/actionToolContext';
import { resolveSelectedActionTargets } from './currentUiContextSelection';

describe('selected Action operands', () => {
    it('selects only declared entity kinds and deduplicates mirrored identities per Home', () => {
        const selected = resolveSelectedActionTargets(getActionSpec('discussion.archive'), [
            { kind: 'artifact', id: 'same-id', serverId: 'home-a', label: 'Document' },
            { kind: 'discussion', id: 'same-id', serverId: 'home-a', label: 'Discussion' },
            { kind: 'discussion', id: 'same-id', serverId: 'home-a', label: 'Mirror' },
            { kind: 'discussion', id: 'same-id', serverId: 'home-b', label: 'Other Home' },
        ]);
        expect(selected.map(({ target, context }) => ({ serverId: target.serverId,
            input: bindContextualActionToolInput({ actionId: 'discussion.archive', input: {}, context }) }))).toEqual([
            { serverId: 'home-a', input: { discussionId: 'same-id' } },
            { serverId: 'home-b', input: { discussionId: 'same-id' } },
        ]);
    });

    it('carries per-document revisions into the declared Artifact mutation', () => {
        const selected = resolveSelectedActionTargets(getActionSpec('artifact.delete'), [
            { kind: 'artifact', id: 'doc-a', serverId: 'home-a', label: 'First', artifactRevision: { headerVersion: 1, bodyVersion: 2 } },
            { kind: 'artifact', id: 'doc-b', serverId: 'home-a', label: 'Second', artifactRevision: { headerVersion: 3, bodyVersion: 4 } },
        ]);
        expect(selected.map(({ context }) => getActionSpec('artifact.delete').inputSchema.parse(
            bindContextualActionToolInput({ actionId: 'artifact.delete', input: {}, context }),
        ))).toEqual([
            { artifactId: 'doc-a', expectedRevision: { headerVersion: 1, bodyVersion: 2 } },
            { artifactId: 'doc-b', expectedRevision: { headerVersion: 3, bodyVersion: 4 } },
        ]);
    });
});
