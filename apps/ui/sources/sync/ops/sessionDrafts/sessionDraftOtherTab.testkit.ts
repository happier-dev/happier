import * as records from '@/sync/domains/state/browserRecordStorage';
import { createSessionDraftPrivatePayloadV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createSessionDraftPersistenceStorage } from './sessionDraftPersistenceStorage';
import { createSessionDraftRepository, type SessionDraftRepository, type SessionDraftRepositoryCipher } from './sessionDraftRepository';

export const plainSessionDraftCipher: SessionDraftRepositoryCipher = {
    seal: async (address, document) => ({ t: 'plain', v: createSessionDraftPrivatePayloadV2(address, document) }),
    open: async (_address, content) => content.t === 'plain' ? content.v.document : null,
};

/** A second browser tab: its own drafts over the same stored records. The test mocks `browserRecordStorage`. */
export async function openOtherDraftTab(): Promise<SessionDraftRepository> {
    const storage = createSessionDraftPersistenceStorage({
        legacy: { getAllKeys: () => [], getString: () => undefined, delete: () => {} },
        records: { list: () => records.listBrowserRecords('session-drafts-repository-v1:'),
            read: records.readBrowserRecord, updateMany: records.updateBrowserRecords },
    });
    await storage.prepare();
    return createSessionDraftRepository({ storage, syncEnabled: false, cipher: plainSessionDraftCipher });
}
