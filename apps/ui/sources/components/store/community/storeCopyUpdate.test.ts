import { describe, expect, it, vi, beforeEach } from 'vitest';
import { freezeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';

const mockExecute = vi.fn();
const mockConfirmed = vi.fn();
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({
  scopedHomeActionExecutor: () => Object.assign(mockExecute, { confirmed: mockConfirmed }),
}));
const { publishCommunityListingVersionToDestination } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');

describe('Store next-version publication', () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };
  const v2Definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{
    kind: 'wait' as const, id: 'step-1', document: { text: 'Review v2', references: [], attachments: [] },
  }] };
  beforeEach(() => { mockExecute.mockReset(); mockConfirmed.mockReset(); });

  it('routes same-source next version publication through the selected destination (B-C4)', async () => {
    const v2Payload = freezeRegistryWorkflowV1({ version: '2', definition: v2Definition })!;
    mockConfirmed.mockResolvedValueOnce({
      ok: true,
      result: { slug: 'weekly-review', version: '2' },
    });

    const published = await publishCommunityListingVersionToDestination({
      kind: 'home',
      id: 'home:home-1',
      label: 'Home',
      scope,
    }, 'weekly-review', {
      version: '2',
      payload: v2Payload,
    });
    expect(published).toEqual({ ok: true, value: { slug: 'weekly-review', version: '2' } });
    expect(mockConfirmed).toHaveBeenCalledWith(
      'store.listing.publish_version',
      { slug: 'weekly-review', version: '2', payload: v2Payload },
      { surface: 'ui', authority: 'present_user' },
    );
  });
});
