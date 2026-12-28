import { describe, expect, it } from 'vitest';

import { resolveNewSessionReviewCommentsScope } from './resolveNewSessionReviewCommentsScope';

describe('resolveNewSessionReviewCommentsScope', () => {
    it('uses the discovered repository root for a selected subdirectory', () => {
        expect(resolveNewSessionReviewCommentsScope({
            targetServerId: 'server-a',
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/subdir',
            repositoryRootPath: '/repo',
        })).toEqual({
            serverId: 'server-a',
            machineId: 'machine-1',
            rootPath: '/repo',
        });
    });

    it('uses the selected path while repository discovery is pending', () => {
        expect(resolveNewSessionReviewCommentsScope({
            targetServerId: 'server-a',
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/subdir',
        })).toEqual({
            serverId: 'server-a',
            machineId: 'machine-1',
            rootPath: '/repo/subdir',
        });
    });
});
