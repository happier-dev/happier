import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeV2SessionListCursorV1, encodeV2SessionListCursorV2 } from '../control/contract.js';
import { FeaturesResponseSchema, SessionListQueryV1Schema, SessionListUnavailableQueryV1Schema } from '../../index.js';
import { buildSessionListServerQueryV1, sessionListMembershipFilterFromQuery, supportsSessionListCheckoutWorkspaceSelectionV1 } from './query.js';
import { SessionListQueryResponseV1Schema } from './response.js';

const query = {
  v: 1,
  storage: 'active',
  includeInactive: false,
  scope: 'my_work',
  attention: 'any',
  audiences: { include: [], exclude: [] },
  tagIds: { include: [], exclude: [] },
} as const;

describe('SessionListQueryV1', () => {
  it('accepts one exact opaque checkout selector without changing ordinary listing queries', () => {
    expect(SessionListQueryV1Schema.parse({ ...query, workspaceId: 'checkout-one' }))
      .toHaveProperty('workspaceId', 'checkout-one');
    expect(SessionListQueryV1Schema.parse(query)).not.toHaveProperty('workspaceId');
    expect(SessionListQueryV1Schema.safeParse({ ...query, workspaceId: ' ' }).success).toBe(false);
  });
  it('uses the advertised checkout selector contract for both patch publication and listing', () => {
    const oldHome = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } } });
    const newHome = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, filteredListing: {
      enabled: true, checkoutWorkspaceSelectorVersion: 1,
    } } } });
    expect(supportsSessionListCheckoutWorkspaceSelectionV1(oldHome)).toBe(false);
    expect(supportsSessionListCheckoutWorkspaceSelectionV1(newHome)).toBe(true);
    expect(supportsSessionListCheckoutWorkspaceSelectionV1(FeaturesResponseSchema.parse({ features: { sessions: { enabled: true,
      filteredListing: { enabled: false, checkoutWorkspaceSelectorVersion: 1 } } } }))).toBe(false);
  });
  it('retains truthful partial smart-membership coverage alongside manual pages', () => {
    const response = { sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
      membershipUnavailableReason: 'following' };
    expect(SessionListQueryResponseV1Schema.parse(response)).toHaveProperty('membershipUnavailableReason', 'following');
    expect(SessionListQueryResponseV1Schema.safeParse({ ...response, membershipUnavailableReason: 'invented' }).success).toBe(false);
  });
  it('admits a closed smart-or-manual branch independently from fixed outer selectors', () => {
    const value = { ...query, audiences: { include: [{ kind: 'team', teamId: 'fixed' }], exclude: [] }, membership: {
      mode: 'filter_or_manual', tagIds: [' z ', 'a'], filter: { scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: ['smart'], exclude: [] } },
    } };
    expect(SessionListQueryV1Schema.parse(value)).toMatchObject({ audiences: { include: [{ kind: 'team', teamId: 'fixed' }], exclude: [] }, membership: { tagIds: ['a', 'z'] } });
    expect(SessionListQueryV1Schema.safeParse({ ...value, membership: { ...value.membership, filter: { ...value.membership.filter, storage: 'archived' } } }).success).toBe(false);
    expect(SessionListQueryV1Schema.parse({ ...query, membership: { mode: 'manual_only', tagIds: [] } })).toHaveProperty('membership.mode', 'manual_only');
  });
  it('normalizes include and exclude selectors independently and rejects legacy query arrays', () => {
    const selection = { ...query,
      tagIds: { include: [' z ', 'a'], exclude: [' hidden '] },
      audiences: { include: [{ kind: 'team', teamId: 't' }], exclude: [
        { kind: 'group', teamId: 'other', groupId: ' g ' }, { kind: 'team', teamId: 'other' },
      ] },
    };
    expect(SessionListQueryV1Schema.parse(selection)).toMatchObject({
      tagIds: { include: ['a', 'z'], exclude: ['hidden'] },
      audiences: { include: [{ kind: 'team', teamId: 't' }], exclude: [{ kind: 'team', teamId: 'other' }] },
    });
    for (const patch of [{ tagIds: [] }, { audiences: [] },
      { tagIds: { include: [], exclude: ['a', ' a '] } },
      { audiences: { include: [], exclude: [{ kind: 'team', teamId: ' t ' }, { kind: 'team', teamId: 't' }] } },
    ]) expect(SessionListQueryV1Schema.safeParse({ ...query, ...patch }).success).toBe(false);
  });
  it('admits and normalizes Home-local accepted Project selections without changing an omitted selector', () => {
    expect(SessionListQueryV1Schema.parse({ ...query, projectKeys: { include: [' z ', 'a'], exclude: ['other'] } }))
      .toMatchObject({ projectKeys: { include: ['a', 'z'], exclude: ['other'] } });
    expect(SessionListQueryV1Schema.parse(query)).not.toHaveProperty('projectKeys');
    for (const projectKeys of [
      { include: [' '], exclude: [] }, { include: ['a', ' a '], exclude: [] },
      { include: [], exclude: ['a', ' a '] }, { include: [], exclude: [], serverId: 'foreign' },
    ]) expect(SessionListQueryV1Schema.safeParse({ ...query, projectKeys }).success).toBe(false);
  });
  it('sends Bot-filter candidate queries without the client-only facet to supported older strict servers', () => {
    expect(buildSessionListServerQueryV1({ ...query, bot: 'bot' })).toEqual(query);
    expect(buildSessionListServerQueryV1(query)).toBe(query);
  });
  it('admits an optional client-projected Bot facet and keeps unset queries unchanged', () => {
    expect(SessionListQueryV1Schema.parse(query)).not.toHaveProperty('bot');
    expect(SessionListQueryV1Schema.parse({ ...query, bot: 'bot' }).bot).toBe('bot');
    expect(SessionListQueryV1Schema.parse({ ...query, bot: 'ordinary' }).bot).toBe('ordinary');
    expect(SessionListQueryV1Schema.safeParse({ ...query, bot: 'pinned' }).success).toBe(false);
  });
  it('initializes from its direct entrypoint before the Action catalog', () => {
    // A fresh Node graph catches cycles that a previously initialized root barrel hides.
    execFileSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval',
      `const { SessionListQueryV1Schema } = await import('./query.ts');
       const parsed = SessionListQueryV1Schema.parse(${JSON.stringify(query)});
       if (parsed.scope !== 'my_work') throw new Error('Query entrypoint did not initialize');`,
    ], { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'pipe' });
  }, 30_000);

  it('admits the ordinary first page only on the first active page and keeps it out of structural filters', () => {
    const ordinaryPage = { limit: 50, includeAttention: true };
    expect(SessionListQueryV1Schema.parse({ ...query, ordinaryPage })).toMatchObject({ ordinaryPage });
    const cursor = encodeV2SessionListCursorV2({ sessionId: 'session', meaningfulActivityAt: 1 });
    for (const invalid of [{ cursor }, { attentionCursor: cursor }, { storage: 'archived' }, { ordinaryPage: { limit: 50, extra: 1 } }]) {
      expect(SessionListQueryV1Schema.safeParse({ ...query, ordinaryPage, ...invalid }).success).toBe(false);
    }
    expect(sessionListMembershipFilterFromQuery(SessionListQueryV1Schema.parse({ ...query, ordinaryPage }))).not.toHaveProperty('ordinaryPage');
  });

  it('requires explicit inactive visibility and rejects unrecognized query or audience fields', () => {
    const { includeInactive: _includeInactive, ...missingInactive } = query;
    expect(SessionListQueryV1Schema.safeParse(missingInactive).success).toBe(false);
    for (const field of ['searchQuery', 'titleQuery', 'text', 'serverId']) {
      expect(SessionListQueryV1Schema.safeParse({ ...query, [field]: 'private' }).success).toBe(false);
    }
    expect(SessionListQueryV1Schema.safeParse({
      ...query, audiences: { include: [{ kind: 'team', teamId: 't', role: 'admin' }], exclude: [] },
    }).success).toBe(false);
  });

  it('normalizes IDs and removes redundant child Groups without losing other selections', () => {
    expect(SessionListQueryV1Schema.parse({
      ...query,
      audiences: { include: [
        { kind: 'group', teamId: ' t ', groupId: 'g' },
        { kind: 'team', teamId: 't' },
        { kind: 'group', teamId: 'other', groupId: ' g ' },
        { kind: 'outside_teams' },
      ], exclude: [] },
      tagIds: { include: [' tag '], exclude: [] },
    })).toMatchObject({
      audiences: { include: expect.arrayContaining([
        { kind: 'team', teamId: 't' },
        { kind: 'group', teamId: 'other', groupId: 'g' },
        { kind: 'outside_teams' },
      ]), exclude: [] },
      tagIds: { include: ['tag'], exclude: [] },
    });
    expect(SessionListQueryV1Schema.parse({
      ...query, audiences: { include: [{ kind: 'group', teamId: 't', groupId: 'g' }, { kind: 'team', teamId: 't' }], exclude: [] },
    }).audiences).toEqual({ include: [{ kind: 'team', teamId: 't' }], exclude: [] });
  });

  it('rejects empty IDs and duplicate normalized selectors', () => {
    for (const patch of [
      { tagIds: { include: [' '], exclude: [] } },
      { tagIds: { include: ['a', ' a '], exclude: [] } },
      { folderIds: [' '] },
      { folderIds: ['a', ' a '] },
      { audiences: { include: [{ kind: 'team', teamId: '' }], exclude: [] } },
      { audiences: { include: [{ kind: 'group', teamId: 't', groupId: ' ' }], exclude: [] } },
      { audiences: { include: [{ kind: 'outside_teams' }, { kind: 'outside_teams' }], exclude: [] } },
      { audiences: { include: [{ kind: 'team', teamId: 't' }, { kind: 'team', teamId: ' t ' }], exclude: [] } },
    ]) {
      expect(SessionListQueryV1Schema.safeParse({ ...query, ...patch }).success).toBe(false);
    }
  });

  it('normalizes exact folder selectors while keeping omission and empty selection unfiltered', () => {
    expect(SessionListQueryV1Schema.parse({ ...query, folderIds: [' z ', 'a'] })).toMatchObject({ folderIds: ['a', 'z'] });
    expect(SessionListQueryV1Schema.parse({ ...query, folderIds: [] })).toMatchObject({ folderIds: [] });
    expect(SessionListQueryV1Schema.parse(query)).not.toHaveProperty('folderIds');
  });

  it('accepts complete canonical cursor bytes for either family and rejects combined or malformed cursors', () => {
    const cursors = [
      encodeV2SessionListCursorV1('session'),
      encodeV2SessionListCursorV2({ sessionId: 's'.repeat(600), meaningfulActivityAt: 123 }),
    ];
    for (const cursor of cursors) {
      expect(SessionListQueryV1Schema.parse({ ...query, cursor }).cursor).toBe(cursor);
      expect(SessionListQueryV1Schema.parse({ ...query, attentionCursor: cursor }).attentionCursor).toBe(cursor);
    }
    expect(SessionListQueryV1Schema.safeParse({ ...query, cursor: cursors[0], attentionCursor: cursors[1] }).success).toBe(false);
    for (const cursor of ['', 'garbage', 'cursor_v1_', 'cursor_v2_bad']) {
      expect(SessionListQueryV1Schema.safeParse({ ...query, cursor }).success).toBe(false);
    }
  });

  it('uses the V2 page range without inventing selector caps or coercing input', () => {
    const many = Array.from({ length: 120 }, (_, i) => String(i));
    const mixedAudiences = [
      ...many.slice(0, 60).map((teamId) => ({ kind: 'team' as const, teamId })),
      ...many.slice(60).map((groupId) => ({ kind: 'group' as const, teamId: `group-only-${groupId}`, groupId })),
      { kind: 'outside_teams' as const },
    ];
    const parsed = SessionListQueryV1Schema.parse({
      ...query, limit: 200, tagIds: { include: many, exclude: [] }, audiences: { include: mixedAudiences, exclude: [] },
    });
    expect(parsed.tagIds.include).toHaveLength(120);
    expect(parsed.audiences.include).toHaveLength(121);
    for (const limit of [0, 201, 1.5, '50']) {
      expect(SessionListQueryV1Schema.safeParse({ ...query, limit }).success).toBe(false);
    }
    expect(SessionListQueryV1Schema.safeParse({ ...query, includeInactive: 'false' }).success).toBe(false);
  });

  it('owns the strict field-unavailable response shape', () => {
    expect(SessionListUnavailableQueryV1Schema.parse({
      error: 'not_found',
      code: 'filtered_session_listing_unavailable',
      reason: 'following',
    })).toEqual({
      error: 'not_found',
      code: 'filtered_session_listing_unavailable',
      reason: 'following',
    });
    expect(SessionListUnavailableQueryV1Schema.safeParse({ error: 'not_found' }).success).toBe(false);
    expect(SessionListUnavailableQueryV1Schema.safeParse({
      error: 'not_found',
      code: 'filtered_session_listing_unavailable',
      reason: 'feature',
    }).success).toBe(false);
  });
});
