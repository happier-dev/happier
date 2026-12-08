import { describe, expect, it } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { RegistryItemSummaryV1Schema } from '../../registries/registryItemsV1.js';

describe('Community Index Follow & Following producer contract (B7)', () => {
  it('registers community.following.list as a canonical GET read Action spec', () => {
    expect(COMMUNITY_INDEX_ACTION_IDS_V1.following).toBe('community.following.list');
    const spec = getActionSpec('community.following.list');
    expect(spec).toBeDefined();
    expect(spec?.sideEffectClass).toBe('read');
    expect(spec?.serverTransport).toMatchObject({
      method: 'GET',
      path: '/v1/community-index/following',
    });
  });

  it('admits creator accountId on RegistryItemSummaryV1.publisher', () => {
    const parsed = RegistryItemSummaryV1Schema.parse({
      sourceId: 'community',
      kind: 'asset',
      itemId: 'crew-emoji',
      title: 'Crew Emoji',
      publisher: { name: 'Creator', accountId: 'acct_creator_1' },
    });
    expect(parsed.publisher).toEqual({ name: 'Creator', accountId: 'acct_creator_1' });
  });
});
