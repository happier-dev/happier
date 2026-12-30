import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { computeLineContentHash } from '@/utils/text/lineContentHash';

installSessionFilesViewBoundaries();
await prepareSessionFilesViewTestkit();
const { useFileEditorInlineComment } = await import('./FileEditorInlineComment');
const { ReviewCommentInlineComposer } = await import('@/components/ui/code/reviewComments/ReviewCommentInlineComposer');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

it('anchors an inline comment to the text selected before the file was edited and saved', async () => {
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo' });
    let text = 'alpha\nbeta\ngamma';
    const handle = { getValue: () => text, flushPendingChange: async () => {} };
    let comment!: ReturnType<typeof useFileEditorInlineComment>;
    function Probe({ savedText }: { savedText: string }) {
        comment = useFileEditorInlineComment({ enabled: true, scope: fixture.scope, filePath: 'notes.txt',
            handle, savedText, onError: message => { throw new Error(message); } });
        return <>{comment.comment?.content}</>;
    }

    const screen = await fixture.render(<Probe savedText={text} />);
    await act(async () => { comment.onCommentSelection?.({ startLine: 2, endLine: 2, text: 'beta' }); });
    text = 'inserted\n' + text;
    await screen.update(fixture.wrap(<Probe savedText={text} />));
    await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onChange('Check this line'); });
    await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onSave(); });

    const drafts = () => fixture.storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[buildWorkspaceCacheKey(fixture.scope)];
    await vi.waitFor(() => expect(drafts()).toHaveLength(1));
    expect(drafts()[0]).toMatchObject({
        anchor: { startLine: 2, selectedTextHash: computeLineContentHash('beta') },
        snapshot: { selectedLines: ['beta'] },
    });
});
