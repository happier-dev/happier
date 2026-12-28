import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { createThemeFixture, renderScreen } from '@/dev/testkit';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { gitRemoteSetUrl } from '../../../../../../../packages/plugins/scm-git/src/operations/remoteManagementOperations';
import { parseGitRemoteVerbose } from '../../../../../../../packages/plugins/scm-git/src/remoteListParser';
import { runWithRealGitScmRuntime } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';

import { SourceControlRemotesSection } from './SourceControlRemotesSection';
import type { SourceControlUpdateTheme } from './SourceControlUpdateControls';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

it.each([
    { mode: 'inherited', explicit: false, clear: false },
    { mode: 'explicit and equal', explicit: true, clear: false },
    { mode: 'cleared', explicit: true, clear: true },
])('pushes to the expected repository after a fetch URL edit ($mode)', async ({ explicit, clear }) => {
    const folder = mkdtempSync(join(tmpdir(), 'remote-editor-'));
    const cwd = join(folder, 'work');
    const oldRemote = join(folder, 'old.git');
    const newRemote = join(folder, 'new.git');
    const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
        mkdirSync(cwd);
        git(['init', '-q']);
        git(['init', '-q', '--bare', oldRemote]);
        git(['init', '-q', '--bare', newRemote]);
        git(['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial', '--allow-empty']);
        git(['remote', 'add', 'origin', oldRemote]);
        if (explicit) git(['remote', 'set-url', '--push', 'origin', oldRemote]);
        const projectKey = 'machine:repo';
        const detection = { isRepo: true, rootPath: cwd, mode: '.git' } as const;
        const snapshot: ScmWorkingSnapshot = {
            fetchedAt: 1,
            projectKey,
            repo: { ...detection, backendId: 'git', remotes: parseGitRemoteVerbose(git(['remote', '-v'])), worktrees: [] },
            capabilities: { writeRemoteSetUrl: true } as ScmWorkingSnapshot['capabilities'],
            branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
            stashCount: 0,
            hasConflicts: false,
            entries: [],
            totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
        };
        const unused = async () => { throw new Error('Unexpected remote operation'); };
        const screen = await renderScreen(<SourceControlRemotesSection
            theme={createThemeFixture() as SourceControlUpdateTheme}
            snapshot={snapshot}
            writeEnabled
            onAddRemote={unused}
            onRemoveRemote={unused}
            onSetRemoteUrl={async (request) => {
                const result = await runWithRealGitScmRuntime(() => gitRemoteSetUrl({ context: { cwd, projectKey, detection }, request }));
                expect(result).toMatchObject({ success: true });
                return result;
            }}
        />);
        await act(async () => screen.findByTestId('scm-update-remote-edit')!.props.onPress());
        await act(async () => screen.findByTestId('scm-remote-editor-fetch-url')!.props.onChangeText(newRemote));
        if (clear) {
            await act(async () => screen.findByTestId('scm-remote-editor-push-url')!.props.onChangeText(''));
        }
        await act(async () => screen.findByTestId('scm-remote-editor-save')!.props.onPress());
        const expected = explicit && !clear ? oldRemote : newRemote;
        const other = expected === oldRemote ? newRemote : oldRemote;
        const pushUrl = git(['remote', 'get-url', '--push', 'origin']);
        git(['push', '-q', 'origin', 'HEAD:refs/heads/topic']);
        expect(pushUrl).toBe(expected);
        expect(git(['-C', expected, 'rev-parse', 'refs/heads/topic'])).toBe(git(['rev-parse', 'HEAD']));
        expect(git(['-C', other, 'for-each-ref', 'refs/heads'])).toBe('');
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
