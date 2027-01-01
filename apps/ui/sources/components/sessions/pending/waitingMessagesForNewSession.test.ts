import { expect, it } from 'vitest';

import { hydratePendingMessageComposerAttachmentDrafts } from '@/components/sessions/shell/pendingMessageComposerEditSnapshot';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';

import { readWaitingMessagesForNewSession } from './waitingMessagesForNewSession';

it('drops the previous dispatch context when continuing a waiting message in a new Session', () => {
    const viewer = { serverId: 'home', accountId: 'requester' };
    const attachment = { v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
        key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42', typeLabel: 'Issue' } };
    const delivered = { ...attachment, presentation: { ...attachment.presentation, dispatchContext: 'Earlier issue text' } };
    const text = 'Continue [Issue #42](happier-ref:attachment:issue-42)';
    const meta = { happierStructuredInputV1: { v: 1, composerAttachments: [delivered] } };
    const row: PendingMessage = { id: 'waiting', localId: 'original', createdAt: 1, updatedAt: 1, text,
        authorAccountId: viewer.accountId, source: 'server_pending', deliveryStatus: 'queued', rawRecord: { meta } };

    const continued = readWaitingMessagesForNewSession({ messages: [row], discarded: [] }, viewer, undefined);
    expect(continued.messages).toEqual([{ localId: 'original', text, attachmentInstanceIds: ['issue-42'] }]);
    expect(continued.document.composerAttachments).toEqual([attachment]);
    expect(hydratePendingMessageComposerAttachmentDrafts(meta, text)).toMatchObject({
        status: 'ready', attachments: [delivered],
    });
});
