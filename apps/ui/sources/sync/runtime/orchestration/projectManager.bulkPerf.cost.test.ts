import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { projectManager } from './projectManager';

beforeEach(() => {
    projectManager.clear();
});

afterEach(() => {
    vi.restoreAllMocks();
    projectManager.clear();
});

describe('projectManager: O(N) bulk session indexing cost contract', () => {
    it('adds, reconciles, and prunes 1,000 sessions in one workspace without O(N^2) includes/indexOf/splice scans', () => {
        const count = 1_000;
        const sessions = Array.from({ length: count }, (_, i) =>
            createSessionFixture({
                id: `pm-sess-${i}`,
                metadata: {
                    machineId: 'machine-1',
                    path: '/workspace/monorepo',
                    host: 'devbox',
                } as any,
            }),
        );

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
        const spliceSpy = vi.spyOn(Array.prototype, 'splice');

        // 1. Cold bulk load
        projectManager.updateSessions(sessions, undefined, 'server-1');
        // 2. Steady-state bulk update (all 1,000 already present in same workspace)
        projectManager.updateSessions(sessions, undefined, 'server-1');
        // 3. Bulk removal of 500 sessions from the workspace
        const surviving = sessions.slice(500);
        projectManager.updateSessions(surviving, undefined, 'server-1');

        const projectSessionIncludes = includesSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && typeof instance[0] === 'string' && instance[0].startsWith('pm-sess-'),
        ).length;
        const projectSessionIndexOf = indexOfSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && typeof instance[0] === 'string' && instance[0].startsWith('pm-sess-'),
        ).length;
        const projectSessionSplices = spliceSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && typeof instance[0] === 'string' && instance[0].startsWith('pm-sess-'),
        ).length;

        expect(projectSessionIncludes).toBe(0);
        expect(projectSessionIndexOf).toBe(0);
        expect(projectSessionSplices).toBe(0);

        const project = projectManager.getProjectForSession('pm-sess-500');
        expect(project).not.toBeNull();
        expect(project!.sessionIds).toHaveLength(500);
        expect(project!.sessionIds[0]).toBe('pm-sess-500');
        expect(project!.sessionIds[499]).toBe('pm-sess-999');
        expect(projectManager.getProjectForSession('pm-sess-0')).toBeNull();
        expect(projectManager.getStats()).toEqual({
            projectCount: 1,
            sessionCount: 500,
            avgSessionsPerProject: 500,
        });
    });
});
