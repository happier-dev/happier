import * as React from 'react';

import { describe, expect, it, vi } from 'vitest';

import { makeToolCall, makeToolViewProps } from '@/dev/testkit';
import { renderScreen } from '@/dev/testkit';
import {
    installFileOpsRendererCommonModuleMocks,
    resetFileOpsRendererCommonModuleMockState,
} from './fileOpsRendererTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const diffFilesListSpy = vi.fn();

resetFileOpsRendererCommonModuleMockState();
installFileOpsRendererCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: (key: string) => {
                if (key === 'showLineNumbersInToolViews') return false;
                if (key === 'wrapLinesInDiffs') return true;
                return undefined;
            },
            useSessionReviewCommentsDrafts: () => [],
            storage: {
                getState: () => ({
                    upsertSessionReviewCommentDraft: () => {},
                    deleteSessionReviewCommentDraft: () => {},
                }),
            },
        });
    },
});

vi.mock('@/components/ui/code/diff/DiffPresentationStyleToggleButton', () => ({
    DiffPresentationStyleToggleButton: 'DiffPresentationStyleToggleButton',
}));

vi.mock('@/components/ui/code/diff/DiffFilesListView', () => ({
    DiffFilesListView: (props: any) => {
        diffFilesListSpy(props);
        return React.createElement('DiffFilesListView', props);
    },
}));

vi.mock('@/components/ui/code/model/diff/diffViewModel', () => ({
    buildDiffBlocks: () => [],
    buildDiffFileEntries: () => Array.from({ length: 20 }, (_, index) => ({
        key: String(index), filePath: `file-${index}.ts`, added: 2, removed: 1,
        unifiedDiff: null, oldText: null, newText: null, kind: null,
    })),
}));

vi.mock('@/sync/domains/settings/settings', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        settingsDefaults: {
            ...actual.settingsDefaults,
            filesDiffFileListVirtualizationMinFiles: 20,
        },
    };
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

describe('DiffView (file list virtualization)', () => {
    it('enables file-list virtualization when file count exceeds threshold', async () => {
        diffFilesListSpy.mockClear();
        const { DiffView } = await import('./DiffView');

        const tool = makeToolCall({
            name: 'Diff',
            state: 'completed',
            input: { files: [] },
            result: null,
        });

        await renderScreen(React.createElement(DiffView, makeToolViewProps(tool, { detailLevel: 'full' })));

        expect(diffFilesListSpy).toHaveBeenCalledWith(expect.objectContaining({
            virtualizeFileList: true,
            virtualizedListLayout: 'intrinsic',
        }));
    });
});
