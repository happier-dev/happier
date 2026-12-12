import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  freezeRegistryWorkflowV1,
  hashRegistryCopyContentV1,
  type RegistryCopyLineageV1,
} from '@happier-dev/protocol/registries';

const mockExecute = vi.fn();
const mockConfirmed = vi.fn();
const mockUpdateWorkflow = vi.fn();
const mockCreateWorkflow = vi.fn();

vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({
  scopedHomeActionExecutor: () => Object.assign(mockExecute, { confirmed: mockConfirmed }),
}));

vi.mock('@/sync/domains/workflows/workflowDefinitionActions', () => ({
  createWorkflowDefinition: (...args: unknown[]) => mockCreateWorkflow(...args),
  updateWorkflowDefinition: (...args: unknown[]) => mockUpdateWorkflow(...args),
}));

const { checkStoreCopyUpdate, applyStoreCopyWorkflowUpdate } = await import('./storeCopyUpdate');
const { publishCommunityListingVersionToDestination } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');

describe('storeCopyUpdate (Plan B FB3)', () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };
  const recipient = { scope, isCurrent: () => true } as unknown as Parameters<typeof applyStoreCopyWorkflowUpdate>[0]['recipient'];
  const v1Definition = {
    version: 1 as const,
    inputs: [],
    defaults: {},
    blocks: [{ kind: 'wait' as const, id: 'step-1', document: { text: 'Review v1', references: [], attachments: [] } }],
  };
  const v2Definition = {
    version: 1 as const,
    inputs: [],
    defaults: {},
    blocks: [{ kind: 'wait' as const, id: 'step-1', document: { text: 'Review v2', references: [], attachments: [] } }],
  };
  const v1Hash = hashRegistryCopyContentV1(v1Definition);
  const lineage: RegistryCopyLineageV1 = {
    source: { sourceId: 'community', itemId: 'weekly-review', version: '1' },
    baseContentHash: v1Hash,
  };

  beforeEach(() => {
    mockExecute.mockReset();
    mockConfirmed.mockReset();
    mockUpdateWorkflow.mockReset();
    mockCreateWorkflow.mockReset();
  });

  it('checks source on open without writing, distinguishing unedited replace, edited choice, and restricted source', async () => {
    const v2Payload = freezeRegistryWorkflowV1({ version: '2', definition: v2Definition })!;
    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'weekly-review', kind: 'workflow', title: 'Weekly review v2', version: '2' },
          payload: v2Payload,
          fetchedAt: 1,
        },
      },
    });

    const unedited = await checkStoreCopyUpdate({
      kind: 'workflow',
      lineage,
      definition: v1Definition,
      recipient,
    });
    expect(unedited).toEqual({
      state: 'update_available',
      currentVersion: '1',
      latestVersion: '2',
      locallyModified: false,
      recommendedAction: 'replace',
      latestTitle: 'Weekly review v2',
    });
    expect(mockUpdateWorkflow).not.toHaveBeenCalled();
    expect(mockCreateWorkflow).not.toHaveBeenCalled();

    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'weekly-review', kind: 'workflow', title: 'Weekly review v2', version: '2' },
          payload: v2Payload,
          fetchedAt: 1,
        },
      },
    });

    const edited = await checkStoreCopyUpdate({
      kind: 'workflow',
      lineage,
      definition: { ...v1Definition, inputs: [{ name: 'branch', required: false }] },
      recipient,
    });
    expect(edited).toEqual({
      state: 'needs_choice',
      currentVersion: '1',
      latestVersion: '2',
      locallyModified: true,
      recommendedAction: 'compare_or_copy',
      latestTitle: 'Weekly review v2',
    });

    mockExecute.mockResolvedValueOnce({ ok: false, errorCode: 'restricted', error: 'Moderation hold' });
    const restricted = await checkStoreCopyUpdate({
      kind: 'workflow',
      lineage,
      definition: v1Definition,
      recipient,
    });
    expect(restricted).toEqual({
      state: 'restricted',
      currentVersion: '1',
      locallyModified: false,
    });
  });

  it('replaces an unedited Workflow copy in place with updated lineage and zero active triggers, or keeps a separate copy', async () => {
    const v2Payload = freezeRegistryWorkflowV1({
      version: '2',
      definition: v2Definition,
      automations: [{ name: 'Daily check', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }],
    })!;
    mockExecute.mockResolvedValue({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'weekly-review', kind: 'workflow', title: 'Weekly review v2', version: '2' },
          payload: v2Payload,
          fetchedAt: 1,
        },
      },
    });
    mockUpdateWorkflow.mockResolvedValue({ definitionId: 'wf-copy-1' });
    mockCreateWorkflow.mockResolvedValue({ definitionId: 'wf-copy-2' });

    await applyStoreCopyWorkflowUpdate({
      definitionId: 'wf-copy-1',
      expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'My weekly review', description: 'Keep my local purpose' },
      lineage,
      latestVersion: '2',
      mode: 'replace_unedited',
      definition: v1Definition,
      recipient,
    });

    expect(mockUpdateWorkflow).toHaveBeenCalledTimes(1);
    const updateCall = mockUpdateWorkflow.mock.calls[0]![0] as Record<string, unknown>;
    expect(updateCall.definitionId).toBe('wf-copy-1');
    expect(updateCall.intendedTriggers).toEqual([]);
    expect((updateCall.metadata as { storeCopy: { lineage: RegistryCopyLineageV1; automations: unknown[] } }).storeCopy.lineage).toEqual({
      source: { sourceId: 'community', itemId: 'weekly-review', version: '2' },
      baseContentHash: hashRegistryCopyContentV1(v2Definition),
    });
    expect((updateCall.metadata as { storeCopy: { automations: unknown[] } }).storeCopy.automations).toHaveLength(1);

    const separate = await applyStoreCopyWorkflowUpdate({
      definitionId: 'wf-copy-1',
      expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'My weekly review', description: 'Keep my local purpose' },
      lineage,
      latestVersion: '2',
      mode: 'copy_separate',
      recipient,
    });
    expect(separate.version).toBe('2');
    expect(mockCreateWorkflow).toHaveBeenCalledTimes(1);
    expect((mockCreateWorkflow.mock.calls[0]![0] as { intendedTriggers: unknown[] }).intendedTriggers).toEqual([]);
  });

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
