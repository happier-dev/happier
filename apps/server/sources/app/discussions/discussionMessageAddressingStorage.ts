import { z } from 'zod/mini';
import { DiscussionMessageAddressingV1Schema } from '@happier-dev/protocol/discussions/references';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';

// The writer distinguishes its Canvas recipients from general Follow watchers.
// This subset is private to the Home. Clients use the existing watcher projection.
export const StoredDiscussionMessageAddressingSchema = createStoredReadSchema(lazyZodSchema(() =>
    z.safeExtend(DiscussionMessageAddressingV1Schema, {
        informationalSessionIds: DiscussionMessageAddressingV1Schema.shape.watcherSessionIds,
        directlyAddressedByPersonSessionIds: DiscussionMessageAddressingV1Schema.shape.watcherSessionIds,
    }).check(z.refine(value => value.informationalSessionIds?.every(id => value.watcherSessionIds?.includes(id)) !== false,
        'Informational Canvas recipients must be admitted watchers'),
        z.refine(value => value.directlyAddressedByPersonSessionIds?.every(id => value.participantSessionIds.includes(id)) !== false,
            'Direct recipients must be admitted participants')),
));
export type StoredDiscussionMessageAddressing = z.infer<typeof StoredDiscussionMessageAddressingSchema>;
