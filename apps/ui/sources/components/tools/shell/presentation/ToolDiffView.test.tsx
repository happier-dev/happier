import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installToolShellPresentationCommonModuleMocks } from './toolShellPresentationTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const diffViewerSpy = vi.fn();
let wrapLinesSetting: boolean = true;
let reviewCommentsFeatureEnabled = false;
const workspaceScopeCalls: Array<readonly [string | null | undefined, string | null | undefined]> = [];

installToolShellPresentationCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'web',
                select: ((value: any) => value?.web ?? value?.default ?? null),
            },
            useWindowDimensions: (() => ({ width: 1024, height: 768, scale: 1, fontScale: 1 })),
        });
    },
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: (key: string) => {
                if (key === 'wrapLinesInDiffs') return wrapLinesSetting;
                if (key === 'filesDiffIntraLineWordDiffEnabled') return true;
                return undefined;
            },
            useWorkspaceReviewCommentsDrafts: () => [],
        });
    },
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'files.reviewComments' ? reviewCommentsFeatureEnabled : false,
}));

vi.mock('@/sync/domains/session/resolveWorkspaceScopeForSession', () => ({
    useWorkspaceScopeForSession: (sessionId?: string | null, serverId?: string | null) => {
        workspaceScopeCalls.push([sessionId, serverId]);
        return (
        sessionId === 'session-1'
            ? { serverId: 'server-1', machineId: 'machine-1', rootPath: '/tmp/repo' }
            : null
        );
    },
}));

vi.mock('@/components/ui/code/diff/DiffViewer', () => ({
    DiffViewer: (props: any) => {
        diffViewerSpy(props);
        return React.createElement('DiffViewer', props);
    },
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

const toolDiffViewModule = import('./ToolDiffView');

describe('ToolDiffView', () => {
    beforeEach(() => {
        wrapLinesSetting = true;
        reviewCommentsFeatureEnabled = false;
        workspaceScopeCalls.length = 0;
        diffViewerSpy.mockClear();
    });

    it('qualifies review-comment workspace reads with the mounted Home', async () => {
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
            sessionId: 'session-1',
            serverId: 'server-1',
            filePath: 'src/foo.ts',
            oldText: 'before',
            newText: 'after',
        }));

        expect(workspaceScopeCalls).toContainEqual(['session-1', 'server-1']);
    });

    it('plumbs filePath and wrapLines into DiffViewer', async () => {
        wrapLinesSetting = true;
        const { ToolDiffView } = await toolDiffViewModule;

        const screen = await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/foo.ts',
                    oldText: 'const x = 1;\n',
                    newText: 'const x = 2;\n',
                }));

        const rootView = screen.findAllByType('View' as any)[0];
        expect(flattenStyle(rootView.props.style).flex).toBeUndefined();
        expect(diffViewerSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'text',
                filePath: 'src/foo.ts',
                wrapLines: true,
            }),
        );
    });

    it('passes wrapLines=false through to DiffViewer', async () => {
        wrapLinesSetting = false;
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/foo.ts',
                    oldText: 'const x = 1;\n',
                    newText: 'const x = 2;\n',
                }));

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ wrapLines: false }));
    });

    it('virtualizes large tool diffs to avoid rendering thousands of rows inline', async () => {
        wrapLinesSetting = true;
        const { ToolDiffView } = await toolDiffViewModule;

        const oldLines: string[] = [];
        const newLines: string[] = [];
        for (let i = 0; i < 900; i++) {
            oldLines.push(`const a${i} = ${i};`);
            newLines.push(`const a${i} = ${i + 1};`);
        }

        const screen = await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/huge.ts',
                    oldText: oldLines.join('\n') + '\n',
                    newText: newLines.join('\n') + '\n',
                }));

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ virtualized: true }));
        const rootView = screen.findAllByType('View' as any)[0];
        const rootStyle = flattenStyle(rootView.props.style);
        expect(rootStyle.height).toBe(rootStyle.maxHeight);
    });

    it('does not virtualize diffs below the line and byte thresholds', async () => {
        wrapLinesSetting = true;
        const { ToolDiffView } = await toolDiffViewModule;

        const oldLines: string[] = [];
        const newLines: string[] = [];
        for (let i = 0; i < 100; i++) {
            oldLines.push(`const a${i} = ${i};`);
            newLines.push(`const a${i} = ${i + 1};`);
        }

        await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/huge.ts',
                    oldText: oldLines.join('\n') + '\n',
                    newText: newLines.join('\n') + '\n',
                }));

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ virtualized: false }));
    });

    it('virtualizes diffs above the byte threshold even when line count is below the line threshold', async () => {
        wrapLinesSetting = true;
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/minified.js',
                    oldText: 'a'.repeat(120_001),
                    newText: 'b',
                }));

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ virtualized: true }));
    });

    it('forces unified presentation for creation/deletion diffs to avoid empty split columns', async () => {
        wrapLinesSetting = true;
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
                    filePath: 'src/new.ts',
                    oldText: '',
                    newText: 'export const x = 1;\n',
                }));

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ presentationStyleOverride: 'unified' }));
    });

    it('enables review comments for scoped transcript tool diffs with a file path', async () => {
        reviewCommentsFeatureEnabled = true;
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
            sessionId: 'session-1',
            filePath: 'src/foo.ts',
            oldText: 'const x = 1;\n',
            newText: 'const x = 2;\n',
        }));

        const props = diffViewerSpy.mock.calls.at(-1)?.[0];
        expect(props.onPressLine).toEqual(expect.any(Function));
        expect(props.pressLineWhenNotSelectable).toBe(true);
        expect(props.onPressAddComment).toEqual(expect.any(Function));
        expect(props.isCommentActive).toEqual(expect.any(Function));
        expect(props.renderAfterLine).toEqual(expect.any(Function));
    });

    it('does not enable review comments when the tool diff has no file path', async () => {
        reviewCommentsFeatureEnabled = true;
        const { ToolDiffView } = await toolDiffViewModule;

        await renderScreen(React.createElement(ToolDiffView, {
            sessionId: 'session-1',
            oldText: 'const x = 1;\n',
            newText: 'const x = 2;\n',
        }));

        const props = diffViewerSpy.mock.calls.at(-1)?.[0];
        expect(props.onPressLine).toBeUndefined();
        expect(props.pressLineWhenNotSelectable).toBe(false);
        expect(props.onPressAddComment).toBeUndefined();
        expect(props.isCommentActive).toBeUndefined();
        expect(props.renderAfterLine).toBeUndefined();
    });

    it('passes matching precomputedLines to DiffViewer mode="text" when review comments are enabled and omits them otherwise', async () => {
        const { ToolDiffView } = await toolDiffViewModule;
        const { buildTextDiffDisplayLines } = await import('@/components/ui/code/diff/happier/textDiffDisplayLines');
        const { INTRA_LINE_WORD_DIFF_LIMITS } = await import('@/components/ui/code/diff/useIntraLineWordDiffConfig');
        const oldText = 'const x = 1;\n';
        const newText = 'const x = 2;\n';

        // Neither review comments nor Find active -> no precomputed lines allocated or passed.
        reviewCommentsFeatureEnabled = false;
        await renderScreen(React.createElement(ToolDiffView, {
            sessionId: 'session-1',
            filePath: 'src/foo.ts',
            oldText,
            newText,
        }));
        expect(diffViewerSpy.mock.calls.at(-1)?.[0]?.precomputedLines).toBeUndefined();

        // Review comments active -> passes precomputedLines matching exact context & intra-line config.
        reviewCommentsFeatureEnabled = true;
        await renderScreen(React.createElement(ToolDiffView, {
            sessionId: 'session-1',
            filePath: 'src/foo.ts',
            oldText,
            newText,
        }));
        const props = diffViewerSpy.mock.calls.at(-1)?.[0];
        const expected = buildTextDiffDisplayLines({
            oldText,
            newText,
            contextLines: 3,
            intraLineDiff: { enabled: true, ...INTRA_LINE_WORD_DIFF_LIMITS },
        });
        expect(expected[0]?.renderIntraLineDiffSegments).not.toBeNull();
        expect(props.precomputedLines).toEqual(expected);
    });
});
