import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { expandDisclosureAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');

afterEach(() => standardCleanup());

it('reads the start of a Crew member by its name and how it takes part, with its ids in Technical details', async () => {
    const slot = '426a8f41-f165-4b8f-a628-8bbe3cec17eb';
    const crewId = '0c27975a-2844-443b-9ba2-6d905303ef50';
    const machineId = 'd3334296-2db3-4d1c-9fee-5b579a9a249e';
    const screen = await renderScreen(<ApprovalReviewFacts actionId="discussion.invite" preview={null} status="open" serverId="home"
        testID="crew-member-review" actionArgs={{
            discussionId: 'discussion-1', answerPolicy: 'when_addressed', startNow: true,
            participant: { kind: 'model', participantSlotId: slot, launch: { kind: 'crew_member', crewId, crewRowId: 'lead',
                display: { name: 'Campaign lead', agentIdentity: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, modelId: 'fixture' } } },
            placementFallback: { machineId, directory: { kind: 'managed' } },
        }} />);
    const text = screen.getTextContent();
    expect(text).toContain('Campaign lead');
    expect(text).toContain(t('session.collaboration.discussion.controls.crewAnswers'));
    for (const raw of [slot, crewId, machineId, 'happier.agent.opencode', 'when_addressed']) expect(text).not.toContain(raw);
    await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
    expect(screen.getTextContent()).toContain(crewId);
});
