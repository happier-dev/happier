import { expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import { filterVisibleTranscriptMessageIds } from './runtimeIssueRepeatProjection';

it('draws no row for a person who wrote to a helper, only for what the helper reports', () => {
    const told = (id: string, input: object) => ({ kind: 'user-text', id, localId: id, createdAt: 1, text: 'for the Agent', meta: {
        happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
        happierInputAuthorityV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: { admittedPermissionCeiling: 'default' },
            followDeliveryV1: SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', ...input }) },
    } }) as unknown as Message;
    const messages = {
        wrote: told('wrote', { original: { sourceSessionId: 'page', sourceMessage: { localId: 'words', seq: 3 } }, event: { kind: 'person_wrote' } }),
        finished: told('finished', { original: { sourceSessionId: 'page', sourceTurn: { id: 'turn', status: 'completed' } }, event: { kind: 'finished' } }),
    };
    expect(filterVisibleTranscriptMessageIds(['wrote', 'finished'], messages)).toEqual(['finished']);
});
