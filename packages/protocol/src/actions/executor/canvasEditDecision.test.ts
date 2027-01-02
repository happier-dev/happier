import { describe, expect, it, vi } from 'vitest';

import { executeCanvasEditDecisionV1 } from './canvasEditDecision.js';
import type { ActionExecutorContext } from './types.js';

const proposalRef = { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'proposal' };
const context = { surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } } satisfies ActionExecutorContext;
const revision = { headerVersion: 1, bodyVersion: 3 };
const target = { v: 1, ref: { serverId: 'home', artifactId: 'canvas' }, baseRevision: revision, frameId: 'desktop',
  frameRevision: 3, nodeId: 'label' } as const;
const operation = { op: 'set_text', nodeId: 'label', text: 'Reviewed heading' } as const;
const proposal = { v: 1, target, operations: [operation] } as const;
const decidedBy = { accountId: 'editor', atMs: 42 };

describe('Canvas review on a keyholding host', () => {
  it('prepares only the committed candidate, and declines without opening the scene', async () => {
    const readDiscussion = vi.fn(async () => ({
      v: 1, serverId: 'home', discussionId: 'thread', messages: [{
        id: 'proposal', discussionId: 'thread', messageRef: proposalRef, localId: 'candidate', seq: 1,
        authorAccountId: 'agent-owner', content: { kind: 'canvas_edit_proposal', proposal },
        accountActor: { v: 1, accountId: 'agent-owner', profile: null }, producerV1: null, mentionedAccountIds: [], createdAt: 1,
        docEditProposalDispositionV1: { state: 'open' },
      }], hasMoreOlder: false, messageSeq: 1, incomplete: false,
    }));
    const accept = vi.fn(async () => ({ proposalRef, docEditProposalDispositionV1: { state: 'accepted',
      acceptedRevision: { ...revision, bodyVersion: 4 }, decidedBy } }));
    const decline = vi.fn(async () => ({ proposalRef, docEditProposalDispositionV1: { state: 'declined', decidedBy } }));
    const ports = { readDiscussion, accept, decline };
    expect(await executeCanvasEditDecisionV1({ decision: 'accept', proposalRef, expectedRevision: revision }, context, ports))
      .toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
    expect(accept).toHaveBeenCalledExactlyOnceWith({ proposalRef, expectedRevision: revision }, proposal,
      expect.objectContaining({ message: expect.objectContaining({ messageRef: proposalRef }) }));
    expect(await executeCanvasEditDecisionV1({ decision: 'decline', proposalRef }, context, ports))
      .toMatchObject({ docEditProposalDispositionV1: { state: 'declined' } });
    expect(readDiscussion).toHaveBeenCalledTimes(1);
    expect(decline.mock.calls).toEqual([[{ proposalRef }]]);
    // A new title leaves the drawing the edit was made for; a new drawing does not.
    const renamed = { ...revision, headerVersion: 2 };
    expect(await executeCanvasEditDecisionV1({ decision: 'accept', proposalRef, expectedRevision: renamed }, context, ports))
      .toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
    expect(accept).toHaveBeenLastCalledWith({ proposalRef, expectedRevision: renamed }, proposal,
      expect.objectContaining({ message: expect.objectContaining({ messageRef: proposalRef }) }));
    expect(await executeCanvasEditDecisionV1({ decision: 'accept', proposalRef, expectedRevision: { ...revision, bodyVersion: 4 } }, context, ports))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(accept).toHaveBeenCalledTimes(2);
    expect(await executeCanvasEditDecisionV1({ decision: 'decline', proposalRef }, { ...context, authority: 'account_automation' }, ports))
      .toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_present_person_required' });
    expect(decline).toHaveBeenCalledTimes(1);
  });
});
