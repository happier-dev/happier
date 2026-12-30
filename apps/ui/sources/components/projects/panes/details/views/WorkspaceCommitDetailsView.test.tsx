import * as React from 'react';
import { act } from 'react-test-renderer';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { storage } from '@/sync/domains/state/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import type { machineScmDiffCommit } from '@/sync/ops/scm/machineScm';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type MachineScmDiffCommit = typeof machineScmDiffCommit;

const machineScmDiffCommitSpy = vi.fn<MachineScmDiffCommit>(async () => ({
    success: true,
    diff: [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '',
    ].join('\n'),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'ios' },
        View: React.forwardRef((props: any, ref: any) => React.createElement('View', { ...props, ref }, props.children)),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => key === 'detailsSurface.history.filesChanged' ? `files: ${params?.count}` : key });
});

vi.mock('@/sync/ops/scm/machineScm', () => ({
    machineScmDiffCommit: (...args: Parameters<MachineScmDiffCommit>) => machineScmDiffCommitSpy(...args),
}));

vi.mock('@/components/ui/code/WrapLinesToggleButton', () => ({ WrapLinesToggleButton: 'WrapLinesToggleButton' }));

describe('WorkspaceCommitDetailsView', () => {
    beforeEach(() => {
        storage.setState(storage.getInitialState(), true);
        machineScmDiffCommitSpy.mockReset();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('folds one changed file at a time and resets the disclosure for another commit', async () => {
        const { WorkspaceCommitDetailsView } = await import('./WorkspaceCommitDetailsView');
        const diff = ['a', 'b'].map(file => [
            `diff --git a/src/${file}.ts b/src/${file}.ts`, `--- a/src/${file}.ts`, `+++ b/src/${file}.ts`,
            '@@ -1 +1 @@', '-old', `+new ${file}`, '',
        ].join('\n')).join('');
        machineScmDiffCommitSpy.mockResolvedValueOnce({ success: true, diff }).mockResolvedValueOnce({ success: true, diff });

        const view = (sha: string) => <WorkspaceCommitDetailsView scopeId="project:wr_1" workspaceRefId="wr_1"
            workspaceCacheKey="wk_1" machineId="machine-a" rootPath="/repo" serverId="server-a" sha={sha} />;
        const screen = await renderScreen(view('abc123'));
        await flushHookEffects();
        const fileDiffs = () => screen.findAllByType(DiffViewer).map(node => node.props.unifiedDiff);
        const toggleFirst = async () => {
            const control = screen.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityRole === 'button'
                && node.findAll(child => child.children.includes('a.ts')).length > 0)[0]!;
            await act(async () => control.props.onPress());
        };
        expect(fileDiffs()).toHaveLength(2);
        await toggleFirst();
        expect(fileDiffs()).toEqual([expect.stringContaining('+new b')]);
        await toggleFirst();
        expect(fileDiffs()).toHaveLength(2);
        await toggleFirst();
        await screen.update(view('def456'));
        await flushHookEffects();
        expect(fileDiffs()).toHaveLength(2);
    });

    it('shows zero changed files for Git commit metadata and retains a binary change', async () => {
        const { WorkspaceCommitDetailsView } = await import('./WorkspaceCommitDetailsView');
        const metadata = ['commit ' + 'a'.repeat(40), 'Author: Reviewer <reviewer@example.test>',
            'AuthorDate: Tue Dec 29 00:00:00 2026 +0000', 'Commit: Reviewer <reviewer@example.test>',
            'CommitDate: Tue Dec 29 00:00:00 2026 +0000', '', '    Commit message', ''].join('\n');
        const binary = 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n';
        machineScmDiffCommitSpy.mockResolvedValueOnce({ success: true, diff: metadata })
            .mockResolvedValueOnce({ success: true, diff: `${metadata}\n${binary}` });
        const view = (sha: string) => <WorkspaceCommitDetailsView scopeId="project:wr_1" workspaceRefId="wr_1"
            workspaceCacheKey="wk_1" machineId="machine-a" rootPath="/repo" serverId="server-a" sha={sha} />;
        const screen = await renderScreen(view('abc123'));
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('files: 0');
        expect(screen.findAllByType(DiffViewer)).toHaveLength(0);
        await screen.update(view('def456'));
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('files: 1');
        expect(screen.getTextContent()).toContain('logo.png');
    });

    it('keeps workspace server scope when loading a commit diff', async () => {
        const { WorkspaceCommitDetailsView } = await import('./WorkspaceCommitDetailsView');
        const screen = await renderScreen(
            <WorkspaceCommitDetailsView
                scopeId="project:wr_1"
                workspaceRefId="wr_1"
                workspaceCacheKey="wk_1"
                machineId="machine-a"
                rootPath="/repo"
                serverId="server-a"
                sha="abc123"
            />,
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(machineScmDiffCommitSpy).toHaveBeenCalledWith(
            'machine-a',
            {
                cwd: '/repo',
                commit: 'abc123',
            },
            { serverId: 'server-a' },
        );
        expect(screen.findAllByType('WrapLinesToggleButton' as never)).toHaveLength(1);
    });
});
