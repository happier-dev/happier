import type { TeamCredentialReshareInputV1, TeamCredentialShareInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialShareStateV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import type { TeamCredentialSourceCandidateListOutputV1 } from '@happier-dev/protocol/teams';

/** What only the sharer decides; the Action records it and never sends it to the Home. */
export type TeamCredentialShareInput = TeamCredentialShareInputV1;

/** Changing an existing share also names its Team, as the person has it open. */
export type TeamCredentialReshareInput = TeamCredentialReshareInputV1;

/** Somebody in the Team whose Account doesn't use encryption. */
export type TeamCredentialUnencryptedMember = TeamCredentialSourceCandidateListOutputV1['unencryptedMembers'][number];

/** How the person's own share stands on this device; `loading` while its read runs. */
export type TeamCredentialShareState = TeamCredentialShareStateV1 | Readonly<{ kind: 'loading' | 'unavailable' | 'needs_key' }>;

/** Whether this device can share at all, before any share exists. */
export type TeamCredentialShareAvailability = Readonly<{ kind: 'loading' | 'unavailable' | 'needs_key' | 'ready' }>;
