import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createScmCapabilities } from '@happier-dev/protocol/scm';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit';

describe('createActionExecutor', () => {
    it('rejects disabled actions before executing', async () => {
        let enabled = true;
        const executionRunStart = vi.fn(async () => ({
            runId: 'review-run', callId: 'review-call', sidechainId: 'review-call',
        }));
        const records = createInMemoryReviewRecordPortV1();
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            executionRunStart,
            reviewRecords: () => records,
            sessionStatusGet: async ({ sessionId }) => ({ session: {
                id: sessionId, active: true, activeAt: 1, createdAt: 1, updatedAt: 1,
                encryption: null, path: '/repo', machineId: 'machine-1',
            } }),
            scmActionExecute: async ({ actionId }) => {
                expect(actionId).toBe('scm.status.snapshot');
                return { success: true, snapshot: {
                    projectKey: 'review-fixture', fetchedAt: 1, detail: 'facts',
                    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
                    capabilities: createScmCapabilities(),
                    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                    hasConflicts: false, entries: [],
                    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                        includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                } };
            },
            reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
            isActionEnabled: (actionId, context) =>
                actionId !== 'review.start' || context?.surface !== 'voice' || enabled,
        }));
        const execute = () => executor.execute('review.start', {
            scope: 'repository',
            sessionId: 'session-1', reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Review this task.',
        }, { surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' } });

        await expect(execute()).resolves.toMatchObject({
            ok: true,
            result: { results: [{ ok: true, result: { runId: 'review-run' } }] },
        });

        executionRunStart.mockClear();
        enabled = false;
        await expect(execute()).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
        expect(executionRunStart).not.toHaveBeenCalled();
    });
});
