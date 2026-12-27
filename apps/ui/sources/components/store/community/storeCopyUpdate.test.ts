import { describe, expect, it, vi, beforeEach } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { freezeRegistryWorkflowV1, type CommunityIndexRepublishReceiptV1 } from '@happier-dev/protocol/registries';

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
    const receipt = { slug: 'weekly-review', version: '2', status: 'live' } satisfies CommunityIndexRepublishReceiptV1;
    mockConfirmed.mockResolvedValueOnce({
      ok: true,
      result: receipt,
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
    expect(published).toEqual({ ok: true, value: receipt });
    expect(mockConfirmed).toHaveBeenCalledWith(
      COMMUNITY_INDEX_ACTION_IDS_V1.publishVersion,
      { slug: 'weekly-review', version: '2', payload: v2Payload },
      { surface: 'ui', authority: 'present_user' },
    );
  });
});
