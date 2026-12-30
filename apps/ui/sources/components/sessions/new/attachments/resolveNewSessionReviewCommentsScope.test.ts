import { describe, expect, it } from 'vitest';

import { resolveNewSessionReviewCommentsScope } from './resolveNewSessionReviewCommentsScope';

describe('resolveNewSessionReviewCommentsScope', () => {
    it('uses the selected folder relative to the selected machine home', () => {
        expect(resolveNewSessionReviewCommentsScope({
            targetServerId: 'server-a',
            selectedMachineId: 'machine-1',
            selectedMachineHomeDir: '/home/user',
            selectedPath: '~/repo/subdir',
        })).toEqual({
            serverId: 'server-a',
            machineId: 'machine-1',
            rootPath: '/home/user/repo/subdir',
        });
    });
});
