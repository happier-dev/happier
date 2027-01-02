import { SessionPlanOfferV1Schema } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { expect, it } from 'vitest';

import { formatSessionPlanOfferText } from './sessionPlanOfferState';

it('names the shared Workflow steps together in the text of the offer', () => {
  const offer = SessionPlanOfferV1Schema.parse({
    offerId: 'offer', mode: 'wait', status: 'waiting', held: true,
    plan: { summary: 'Repair the parts', sections: [], sharedWorkflow: {
      version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'group', id: 'setup', name: 'Prepare', body: [
          { kind: 'step', id: 'repair', name: 'Repair', document: { text: 'Repair it', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ] },
        { kind: 'step', id: 'review', name: 'Review', document: { text: 'Review it', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      ],
    } },
  });
  const lines = formatSessionPlanOfferText(offer).split('\n');
  expect(lines).toContain('Workflow steps: Prepare → Repair → Review');
});
