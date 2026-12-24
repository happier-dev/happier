import { describe, expect, it } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1, type ActionId } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { bindHomeDomainActionHttpRequestV1 } from '../homeDomainActionFamily.js';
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

  it('requires the connected publisher host before binding a publication to the HTTP effect', () => {
    const id = COMMUNITY_INDEX_ACTION_IDS_V1.withdraw;
    const destination = { kind: 'account_service', endpoint: 'https://directory.example.test',
      serverIdentityId: 'directory-service', accountId: 'connected-publisher' };
    expect(getActionSpec(id).inputSchema.safeParse({ slug: 'release-notes', destination }).success).toBe(true);
    expect(() => bindHomeDomainActionHttpRequestV1(id, { slug: 'release-notes', destination })).toThrow();
    expect(bindHomeDomainActionHttpRequestV1(id, { slug: 'release-notes' })).toMatchObject({
      method: 'DELETE', path: '/v1/community-index/listings/release-notes/withdraw',
    });
  });

  it('asks about a listing as a listing, and only names it from the Index that owns it', () => {
    const listingOf = (actionId: ActionId, actionArgs: Record<string, unknown>) => describeApprovalActionFields({ actionId, actionArgs })
      .rows.flatMap(row => row.kind === 'value' && row.path === 'slug' ? [row.reference] : []);
    const slug = 'release-notes';
    for (const id of [COMMUNITY_INDEX_ACTION_IDS_V1.verificationGrant, COMMUNITY_INDEX_ACTION_IDS_V1.restrict, COMMUNITY_INDEX_ACTION_IDS_V1.purge]) {
      expect(listingOf(id, { slug, reason: 'Reviewed' })).toEqual([{ kind: 'storeListing', id: slug }]);
    }
    expect(listingOf(COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug })).toEqual([{ kind: 'storeListing', id: slug }]);
    // The same link on this Home can be somebody else's listing.
    expect(listingOf(COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug, destination: { kind: 'account_service',
      endpoint: 'https://directory.example.test', serverIdentityId: 'directory-service', accountId: 'connected-publisher' } }))
      .toEqual([{ kind: 'storeListing', id: slug, elsewhere: true }]);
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
