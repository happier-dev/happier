import { describe, expect, it } from 'vitest';

import { runWithBackendRuntimeServices, type BackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { saplingCommitCreate } from './commitOperations';

describe.skipIf(process.platform === 'win32')('saplingCommitCreate path selection', () => {
    it.each([
        ['the file whose name contains a backslash', { include: ['notes\\draft.txt'] }, ['notes\\draft.txt']],
        ['the file inside the folder', { include: ['notes/draft.txt'] }, ['notes/draft.txt']],
        ['the folder', { include: ['notes'] }, ['notes/draft.txt']],
        ['everything but the file in the folder', { include: ['notes', 'notes\\draft.txt'], exclude: ['notes/draft.txt'] }, ['notes\\draft.txt']],
    ])('commits only %s', async (_selection, scope, expected) => {
        const commits: string[][] = [];
        // The host command adapter is the process boundary; selection and argument building stay real.
        const runCommand: BackendRuntimeServices['runCommand'] = async (input) => {
            const args = [...input.args];
            if (args[0] === 'commit') commits.push(args);
            return { success: true, stdout: args[0] === 'status' ? 'M notes/draft.txt\nM notes\\draft.txt\n' : '', stderr: '', exitCode: 0 };
        };
        const response = await runWithBackendRuntimeServices({ runCommand }, async () => await saplingCommitCreate({
            context: { cwd: '/repo', projectKey: 'test', detection: { isRepo: true, rootPath: '/repo', mode: '.sl' } },
            request: { message: 'Notes', scope: { kind: 'paths', ...scope } },
        }));
        expect(response).toMatchObject({ success: true });
        expect(commits).toEqual([['commit', '-A', '-m', 'Notes', ...expected]]);
    });
});
