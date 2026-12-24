import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { expect, it, vi } from 'vitest';

import { DESIGN_MIX_ATTACHMENT } from '../actions/designMixActions.js';
import { createFillTemplate } from '../testkit/fillTemplate.js';
import { designCanvasNodeRef, tellDesignAgent } from './designFeedback.js';

it('writes feedback in the person’s words and carries the design, revision and layer beside the text', async () => {
  const work = createFillTemplate();
  const frame = work.frames.og!;
  const nodeId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
  const ref = { kind: 'artifact' as const, serverId: 'home', artifactId: 'work-1' };
  const target = designCanvasNodeRef(work, { ref, revision: { headerVersion: 1, bodyVersion: 3 } }, { frameId: 'og', nodeId });
  const executeAction = vi.fn(async (_id: string, _input: unknown) => ({ kind: 'cancelled' }));
  const feedback = { serverId: 'home', title: 'Untitled design', work, target, note: 'Too small' };
  const options = { signal: new AbortController().signal };
  await tellDesignAgent(executeAction, feedback, options);
  await tellDesignAgent(executeAction, { ...feedback, sessionId: 'session-1' }, options);
  const [draft, sent] = executeAction.mock.calls.map(([, input]) => SessionInputHandoffInputV1Schema.parse(input));
  for (const handoff of [draft!, sent!]) expect(handoff.input.text).toBe('Feedback on "Untitled design", Logo: Too small');
  expect(draft!.newSession?.seed.currentUiContext).toMatchObject({
    navigation: { title: 'Untitled design · revision 3' }, entity: { label: 'Untitled design', reference: ref }, detail: { target },
  });
  // A Session that is already running reads the same facts from the design selection.
  expect(DESIGN_MIX_ATTACHMENT.value.parse(sent!.input.attachments?.[0]?.value.value)).toMatchObject({
    ref, expectedRevision: { bodyVersion: 3 }, frameId: 'og', nodeIds: [nodeId],
  });
});
