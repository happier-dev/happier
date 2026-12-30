import React, { act } from 'react';
import type { WorkspaceAnchorsResolveResponseV1 } from '@happier-dev/protocol/workspace/anchors/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';

import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import type { WorkspaceFileOpen } from '@/components/workspaces/files/useWorkspaceFileOpener';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: ({ children, ...props }: any) => React.createElement('View', props, children),
        ScrollView: ({ children, ...props }: any) => React.createElement('ScrollView', props, children),
        Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
        Text: ({ children, ...props }: any) => React.createElement('Text', props, children),
        TextInput: (props: any) => React.createElement('TextInput', props),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return await createUnistylesMock({
        theme: {
            colors: {
                button: {
                    primary: { background: '#fff', tint: '#000' },
                },
                divider: '#333',
                surface: '#111',
                surfaceHigh: '#1a1a1a',
                text: '#eee',
                textSecondary: '#aaa',
                textDestructive: '#f00',
            },
        },
    });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

const openFile = vi.fn<WorkspaceFileOpen>(async () => true);
const resolveWorkspaceAnchors = vi.fn<() => Promise<WorkspaceAnchorsResolveResponseV1>>();

vi.mock('@/components/ui/text/Text', () => ({
    Text: ({ children, ...props }: any) => React.createElement('Text', props, children),
    TextInput: (props: any) => React.createElement('TextInput', props),
}));

vi.mock('@/sync/ops/workspaceAnchors', () => ({
    resolveWorkspaceAnchors,
}));

afterEach(() => {
    openFile.mockClear();
    resolveWorkspaceAnchors.mockReset();
});

describe('ReviewCommentsDraftsModal', () => {
    it('jumps to the anchored file line from the draft card', async () => {
        const { ReviewCommentsDraftsModal } = await import('./ReviewCommentsDraftsModal');

        const draft = {
            id: 'draft-1',
            filePath: 'src/middleware/requestId.test.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                side: 'after',
                startLine: 8,
                newLine: 8,
                oldLine: null,
                lineHash: 'lh1:868452fa92233a56',
            },
            snapshot: {
                beforeContext: [],
                selectedLines: ["+process.env.JWT_SECRET = 'test-secret-with-at-least-thirty-two-chars';"],
                afterContext: [],
            },
            body: 'change this',
            createdAt: 1,
        } satisfies ReviewCommentDraft;

        const screen = await renderScreen(
            <ReviewCommentsDraftsModal
                onClose={() => {}}
                sessionId="session-1"
                openFile={openFile}
                reviewScope={{ serverId: 'home-b', machineId: 'machine-1', rootPath: '/repo' }}
                reviewCommentDrafts={[draft]}
                onUpdateDraft={() => {}}
                onDeleteDraft={() => {}}
            />,
        );

        screen.findByTestId('review-comment-draft-jump:draft-1')!.props.onPress();

        expect(openFile).toHaveBeenCalledWith({ kind: 'session', sessionId: 'session-1', serverId: 'home-b', path: draft.filePath },
            { view: 'changes', anchor: draft.anchor, anchorSource: 'diff' });
    });

    it('places the editable comment at the anchored line inside the context preview', async () => {
        const { ReviewCommentsDraftsModal } = await import('./ReviewCommentsDraftsModal');

        const draft = {
            id: 'draft-1',
            filePath: 'src/middleware/requestId.test.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                side: 'after',
                startLine: 8,
                newLine: 8,
                oldLine: null,
                lineHash: 'lh1:test',
            },
            snapshot: {
                beforeContext: [
                    "+import { handleAppError } from '../lib/errors.js';",
                    '+',
                ],
                selectedLines: [
                    "+process.env.JWT_SECRET = 'test-secret-with-at-least-thirty-two-chars';",
                ],
                afterContext: [
                    '+',
                    "+let requestId: typeof import('./requestId.js').requestId;",
                ],
            },
            body: 'change this',
            createdAt: 1,
        } satisfies ReviewCommentDraft;

        const screen = await renderScreen(
            <ReviewCommentsDraftsModal
                onClose={() => {}}
                sessionId="session-1"
                reviewCommentDrafts={[draft]}
                onUpdateDraft={() => {}}
                onDeleteDraft={() => {}}
            />,
        );

        const serialized = JSON.stringify(screen.tree.toJSON());
        const selectedLineIndex = serialized.indexOf("JWT_SECRET = 'test-secret");
        const commentIndex = serialized.indexOf('change this');
        const followingContextIndex = serialized.indexOf('requestId.js');

        expect(selectedLineIndex).toBeGreaterThanOrEqual(0);
        expect(commentIndex).toBeGreaterThan(selectedLineIndex);
        expect(followingContextIndex).toBeGreaterThan(commentIndex);
    });

    it('refreshes the anchor preview while keeping edits and deletions made during the read', async () => {
        const { ReviewCommentsDraftsModal } = await import('./ReviewCommentsDraftsModal');
        const draft = {
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'file',
            anchor: { kind: 'line', filePath: 'src/a.ts', line: 1 },
            snapshot: {
                beforeContext: [],
                selectedLines: ['const stale = true;'],
                afterContext: [],
            },
            body: 'original comment',
            createdAt: 1,
        } satisfies ReviewCommentDraft;
        const deleted = { ...draft, id: 'draft-2', body: 'delete this comment' };
        const stored = new Map([[draft.id, draft], [deleted.id, deleted]] as [string, ReviewCommentDraft][]);
        let finishRead!: (value: WorkspaceAnchorsResolveResponseV1) => void;
        resolveWorkspaceAnchors.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
        resolveWorkspaceAnchors.mockResolvedValue({ success: true, resolutions: [] });

        const open = () => renderScreen(
            <ReviewCommentsDraftsModal
                onClose={() => {}}
                sessionId="session-1"
                reviewScope={{ serverId: 'server-1', machineId: 'machine-1', rootPath: '/repo' }}
                reviewCommentDrafts={[...stored.values()]}
                onUpdateDraft={(next) => { stored.set(next.id, next); }}
                onDeleteDraft={(id) => { stored.delete(id); }}
            />,
        );
        const screen = await open();
        await act(async () => { screen.findByTestId('review-comment-draft-body:draft-1')!.props.onChangeText('edited comment'); });
        await act(async () => { screen.findByTestId('review-comment-draft-delete:draft-2')!.props.onPress(); });
        finishRead({
            success: true,
            resolutions: [{
                id: draft.id,
                filePath: draft.filePath,
                originalAnchor: draft.anchor,
                resolvedAnchor: { kind: 'line', filePath: draft.filePath, line: 3 },
                status: 'hash',
                confidence: 0.85,
                preview: {
                    beforeContext: [],
                    selectedLines: ['const resolved = true;'],
                    afterContext: [],
                },
            }],
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(JSON.stringify(screen.tree.toJSON())).toContain('const resolved = true;');
        await act(async () => { screen.findByTestId('review-comment-draft-include:draft-1')!.props.onPress(); });
        expect(screen.findByTestId('review-comment-draft:draft-2')).toBeNull();

        const reopened = await open();
        expect(reopened.findByTestId('review-comment-draft:draft-2')).toBeNull();
        expect(reopened.findByTestId('review-comment-draft-body:draft-1')!.props.value).toBe('edited comment');
        expect(reopened.findByTestId('review-comment-draft-include:draft-1')!.props.accessibilityState.checked).toBe(false);
    });
});
