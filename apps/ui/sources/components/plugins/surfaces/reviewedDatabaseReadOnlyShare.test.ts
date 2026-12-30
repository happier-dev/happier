import { describe, expect, it } from 'vitest';
import { DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1 as action } from '@happier-dev/database-protocol';
import { readReviewedDatabaseReadOnlyShare } from './reviewedDatabaseReadOnlyShare';

const identity = { pluginId: action.pluginId, localId: action.localId };
const target = { ownerAccountId: 'guest', connectionId: 'checkout-database' };
const input = { target, machineId: 'foreign-machine', audience: { teamGrants: ['team-2', 'team-1', 'team-1'] } };

describe('reviewed App database login creation', () => {
    it('captures only the reviewed Account, connection, receiving Machine and Team audience', () => {
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input }, input, 'guest')).toEqual({
            target, machineId: 'foreign-machine', teams: ['team-1', 'team-2'],
        });
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input }, input, 'host')).toBeUndefined();
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input }, { ...input, machineId: 'other' }, 'guest')).toBeUndefined();
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input }, { ...input, audience: { teamGrants: ['other'] } }, 'guest')).toBeUndefined();
        const attempt = { ...input, attemptId: '516f07c0-8816-4bfc-a0aa-bc1cb5b1fe9a' };
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input: attempt }, attempt, 'guest')).toBeUndefined();
        const withPassword = { ...input, password: 'should-never-be-an-action-input' };
        expect(readReviewedDatabaseReadOnlyShare(identity, { action: identity, input: withPassword }, withPassword, 'guest')).toBeUndefined();
    });
});
