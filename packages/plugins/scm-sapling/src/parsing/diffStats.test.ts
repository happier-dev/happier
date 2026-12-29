import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseGitPatchDiffStats } from './diffStats';

describe('parseGitPatchDiffStats', () => {
    it('counts added/removed lines per file in git-style patches', () => {
        const diff = [
            'diff --git a/foo.txt b/foo.txt',
            'index 123..456 100644',
            '--- a/foo.txt',
            '+++ b/foo.txt',
            '@@ -1,2 +1,2 @@',
            '-old',
            '+new',
            ' unchanged',
            'diff --git a/new.txt b/new.txt',
            'new file mode 100644',
            '--- /dev/null',
            '+++ b/new.txt',
            '@@ -0,0 +1,2 @@',
            '+hello',
            '+world',
            'diff --git a/bin.dat b/bin.dat',
            'GIT binary patch',
            'literal 0',
            'HcmV?d00001',
            '',
        ].join('\n');

        const stats = parseGitPatchDiffStats(diff);

        expect(stats.get('foo.txt')).toEqual({ pendingAdded: 1, pendingRemoved: 1, isBinary: false });
        expect(stats.get('new.txt')).toEqual({ pendingAdded: 2, pendingRemoved: 0, isBinary: false });
        expect(stats.get('bin.dat')).toEqual({ pendingAdded: 0, pendingRemoved: 0, isBinary: true });
    });

    it('counts signed file content across hunks without counting headers or binary data', () => {
        const cwd = mkdtempSync(join(tmpdir(), 'sapling-diff-stats-'));
        const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
        try {
            git('init', '--quiet');
            const unchanged = ['=====\n', ...Array.from({ length: 10 }, (_, index) => `line ${index}\n`)].join('');
            mkdirSync(join(cwd, 'dir b'));
            const filename = 'dir b/file.md';
            writeFileSync(join(cwd, filename), `-- Old\n${unchanged}--counter;\n`);
            writeFileSync(join(cwd, 'z-binary.dat'), Buffer.from([0, 1, 2]));
            git('add', '.');
            git('-c', 'user.name=Happier Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'Add files');

            writeFileSync(join(cwd, filename), `++ New\n${unchanged}++counter;\n`);
            writeFileSync(join(cwd, 'new.txt'), 'new file\n');
            writeFileSync(join(cwd, 'z-binary.dat'), Buffer.from([0, 3, 4]));
            git('add', '.');
            const stats = parseGitPatchDiffStats(git('diff', '--cached', '--binary', '--unified=1'));

            expect.soft(stats.get(filename)).toEqual({ pendingAdded: 2, pendingRemoved: 2, isBinary: false });
            expect.soft(stats.get('new.txt')).toEqual({ pendingAdded: 1, pendingRemoved: 0, isBinary: false });
            expect(stats.get('z-binary.dat')).toEqual({ pendingAdded: 0, pendingRemoved: 0, isBinary: true });
        } finally {
            rmSync(cwd, { force: true, recursive: true });
        }
    });
});
