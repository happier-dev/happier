import { describe, expect, it } from 'vitest';

import {
  addRecipientsToShareStatementV1,
  removeAccountFromShareStatementV1,
  shareStatementAdmitsAudienceAccountV1,
  shareStatementNamesRecipientV1,
  ShareStatementV1Schema,
} from './shareStatementV1.js';

const alice = { kind: 'account', accountId: 'alice' } as const;
const bob = { kind: 'account', accountId: 'bob' } as const;
const team = { kind: 'team', teamId: 'team' } as const;

describe('share statement', () => {
  it('admits a listed Account only when a person named it, or named a Team', () => {
    const person = addRecipientsToShareStatementV1(null, [alice]);
    expect(shareStatementAdmitsAudienceAccountV1(person, 'alice')).toBe(true);
    expect(shareStatementAdmitsAudienceAccountV1(person, 'bob')).toBe(false);
    expect(shareStatementNamesRecipientV1(person, team)).toBe(false);
    const shared = addRecipientsToShareStatementV1(person, [team]);
    expect(shareStatementAdmitsAudienceAccountV1(shared, 'bob')).toBe(true);
    expect(shareStatementNamesRecipientV1(shared, bob)).toBe(false);
    expect(shareStatementAdmitsAudienceAccountV1(null, 'alice')).toBe(false);
  });

  it('withdraws one person, keeps the others, and disappears with the last name', () => {
    const both = addRecipientsToShareStatementV1(null, [alice, bob]);
    const one = removeAccountFromShareStatementV1(both, 'alice');
    expect(ShareStatementV1Schema.parse(one)).toEqual({ v: 1, teamIds: [], accountIds: ['bob'] });
    expect(removeAccountFromShareStatementV1(one, 'bob')).toBeNull();
    expect(removeAccountFromShareStatementV1(addRecipientsToShareStatementV1(both, [team]), 'carol')?.accountIds).toEqual(['alice', 'bob']);
    expect(ShareStatementV1Schema.safeParse({ v: 1, teamIds: [] }).success).toBe(false);
  });
});
