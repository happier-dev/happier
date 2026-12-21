import { describe, expect, it } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { RegistryItemSummaryV1Schema } from '../../registries/registryItemsV1.js';

describe('Community Index Follow & Following producer contract (B7)', () => {
  it('exposes an approval-required irreversible purge through every Action surface', () => {
    const spec = getActionSpec('operator.community_index.listing.purge');
    expect(spec).toBeDefined();
    expect(spec?.surfaces).toMatchObject({ ui: true, cli: true, agent: true, mcp: true });
    expect(spec?.approval).toEqual({ result: 'required' });
    expect(spec?.irreversible).toBe(true);
    expect(spec?.serverTransport).toMatchObject({ method: 'POST', path: '/v1/community-index/operator/listings/:slug/purge' });
    expect(spec?.inputSchema.safeParse({ slug: 'waves', reason: 'legal removal', version: '1.0.0' }).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ slug: 'waves', reason: '' }).success).toBe(false);
  });
  it('registers the requester-owned listing engagement read as a canonical GET Action', () => {
    expect(COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead).toBe('store.listing.engagement.read');
    const spec = getActionSpec('store.listing.engagement.read');
    expect(spec).toBeDefined();
    expect(spec?.sideEffectClass).toBe('read');
    expect(spec?.serverTransport).toMatchObject({
      method: 'GET',
      path: '/v1/community-index/listings/:slug/engagement',
    });
  });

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
