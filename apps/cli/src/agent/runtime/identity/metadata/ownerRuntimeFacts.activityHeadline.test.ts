import { expect, it } from 'vitest';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildSessionAgentActivityHeadline } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineBuild';
import { readSessionAgentActivityHeadlineFromMetadata } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';

import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { applySessionOwnerRuntimeFacts } from './ownerRuntimeFacts';

it('settles only the owning Run’s helpers and keeps them when the workflow snapshot changes', () => {
    const helper = { entryId: 'subagent:run-a:child', kind: 'subagent', runId: 'run-a', title: 'Search', status: 'running', updatedAt: 1 } as const;
    const observed = applySessionOwnerRuntimeFacts(createTestMetadata(), {
        runHelperActivity: { kind: 'observe', backendId: 'opencode', entry: helper },
    });
    const withWorkflow = applySessionOwnerRuntimeFacts(observed, {
        activityHeadline: {
            workflow: { v: 1, backendId: 'opencode', updatedAt: 2, activeRuns: [], primaryRunId: null },
            agentActivity: buildSessionAgentActivityHeadline({
                backendId: 'opencode', updatedAt: 2,
                entries: [{ entryId: 'workflow_agent:wf:tool', kind: 'workflow_agent', title: 'Review', status: 'running', updatedAt: 2 }],
            }),
        },
    });
    expect(readSessionAgentActivityHeadlineFromMetadata(withWorkflow)?.activeEntries.map(e => e.entryId))
        .toEqual([helper.entryId, 'workflow_agent:wf:tool']);
    const settled = applySessionOwnerRuntimeFacts(withWorkflow, {
        runHelperActivity: { kind: 'settle', runId: 'run-a', updatedAt: 3 },
    });
    expect(readSessionAgentActivityHeadlineFromMetadata(settled)).toMatchObject({
        activeEntries: [{ entryId: 'workflow_agent:wf:tool' }],
        recentEntries: [{ entryId: helper.entryId, status: 'cancelled' }],
    });
});

it('retains the first workflow through a helper publication and the owner metadata round trip', () => {
    const helper = { entryId: 'subagent:run-a:child', kind: 'subagent', runId: 'run-a', title: 'Private helper', status: 'running', updatedAt: 2 } as const;
    const workflow = { entryId: 'workflow_agent:wf:tool', kind: 'workflow_agent', title: 'Review', status: 'running', updatedAt: 1 } as const;
    const initial = applySessionOwnerRuntimeFacts(createTestMetadata(), {
        activityHeadline: {
            workflow: { v: 1, backendId: 'opencode', updatedAt: 1, activeRuns: [], primaryRunId: null },
            agentActivity: buildSessionAgentActivityHeadline({ backendId: 'opencode', updatedAt: 1, entries: [workflow] }),
        },
    });
    const combined = applySessionOwnerRuntimeFacts(initial, { runHelperActivity: { kind: 'observe', backendId: 'opencode', entry: helper } });
    const owner = createSessionOwnerMetadataV1({ metadata: combined });
    expect(owner).toMatchObject({ ok: true });
    if (!owner.ok) throw new Error(owner.unsupportedFields.join(', '));
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: combined });
    expect(sharedMetadata).toEqual(projectSessionSharedMetadataV1({ metadata: initial }));
    const reopened = projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
    expect(readSessionAgentActivityHeadlineFromMetadata(reopened)?.activeEntries)
        .toEqual([expect.objectContaining({ entryId: helper.entryId }), expect.objectContaining({ entryId: workflow.entryId })]);
});
