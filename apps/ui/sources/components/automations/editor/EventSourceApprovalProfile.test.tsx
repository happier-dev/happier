import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { TriggerApprovalHostContext, type TriggerApprovalHost } from '@/components/workflows/triggers/triggerApprovalHost';
import { formatTriggerApprovalOutcome } from '@/components/approvals/approvalProfileOutcome';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { EventSourceApprovalProfile } from './EventSourceApprovalProfile';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

const scope = { serverId: 'home-a', accountId: 'account-a' };
const COPY = 'workflows.triggers.guided.profile.applies';

// Owner 12-14: the trigger says what its runs do, where the profile is chosen.
it('says runs ask first while nothing is chosen, and follow the person\'s settings once they choose those', async () => {
    const unset = await renderScreen(<EventSourceApprovalProfile scope={scope} value={undefined} onChange={() => {}} />);
    expect(unset.getTextContent()).toContain(`${COPY}.runsAsk`);
    await unset.unmount();

    const account = await renderScreen(<EventSourceApprovalProfile scope={scope} value={null} onChange={() => {}} />);
    expect(account.getTextContent()).toContain(`${COPY}.runsFollowSettings`);
    expect(account.getTextContent()).not.toContain(`${COPY}.runsAsk`);
});

it('names a chosen profile and makes no promise for one it cannot name', () => {
    const profiles = [{ id: 'custom:careful', name: 'Careful' }];
    expect(formatTriggerApprovalOutcome('custom:careful', profiles)).toBe(`${COPY}.runsFollowProfile(profile=Careful)`);
    expect(formatTriggerApprovalOutcome('custom:deleted', profiles)).toBeUndefined();
    // Choosing External / Restricted by hand means the same as the default it replaces.
    expect(formatTriggerApprovalOutcome(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, profiles)).toBe(`${COPY}.runsAsk`);
});

const NOTHING_CHOSEN = { blocks: [], defaults: {} };
const lineFor = async (host: TriggerApprovalHost, value?: string | null) => {
    const screen = await renderScreen(<TriggerApprovalHostContext.Provider value={host}>
        <EventSourceApprovalProfile scope={scope} value={value} onChange={() => {}} />
    </TriggerApprovalHostContext.Provider>);
    const text = screen.getTextContent();
    await screen.unmount();
    return text;
};

it('shows that nothing is chosen, rather than the profile that then applies', async () => {
    const unset = await lineFor({ definition: NOTHING_CHOSEN });
    expect(unset).toContain(`${COPY}.notChosen`);
    expect(unset).not.toContain('External / Restricted');
    expect(await lineFor({ definition: NOTHING_CHOSEN }, null)).not.toContain(`${COPY}.notChosen`);
});

// Owner 12-14: step, then workflow, then trigger. A trigger must not promise what its workflow overrides.
it('says which choice wins when the workflow or all of its triggers chose a profile', async () => {
    const workflow = await lineFor({ definition: { blocks: [], defaults: { approvalProfileId: null } } }, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
    expect(workflow).toContain(`${COPY}.runsFollowWorkflowInstead(profile=workflows.triggers.guided.profile.applies.yourSettings)`);
    expect(workflow).not.toContain(`${COPY}.runsAsk`);

    const restrictedSet = { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
    expect(await lineFor({ definition: NOTHING_CHOSEN, triggerSet: { ...restrictedSet, approvalProfileChosen: true } }, null))
        .toContain(`${COPY}.runsFollowTriggersInstead(profile=External / Restricted)`);
    // A profile the set only carries was never chosen, so the trigger's own choice stands.
    expect(await lineFor({ definition: NOTHING_CHOSEN, triggerSet: restrictedSet }, null)).toContain(`${COPY}.runsFollowSettings`);
});

// The daemon drops a profile an Agent saved into a Workflow (`readOutsideStartWorkflowApprovalProfileV1`), so the trigger can't promise it.
it('names what the trigger itself gives when an Agent saved the workflow\'s profile', async () => {
    const definition = { blocks: [], defaults: { approvalProfileId: null } };
    const byAgent = await lineFor({ definition, savedBy: { kind: 'agent', accountId: 'account-a' } });
    expect(byAgent).toContain(`${COPY}.runsAsk`);
    expect(byAgent).not.toContain(`${COPY}.runsFollowWorkflowInstead`);
    expect(await lineFor({ definition, savedBy: null })).toContain(`${COPY}.runsAsk`);
    expect(await lineFor({ definition, savedBy: { kind: 'person', accountId: 'account-a' } })).toContain(`${COPY}.runsFollowWorkflowInstead`);
});

it('says a step that writes into an existing Session keeps that Session\'s settings', async () => {
    const block = { kind: 'step' as const, id: 'deliver', document: { text: 'Look', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    expect(await lineFor({ definition: { blocks: [block], defaults: { conversation: { kind: 'origin_session' } } } }, null)).toContain(`${COPY}.triggerKeepsSession`);
    expect(await lineFor({ definition: { blocks: [block], defaults: { conversation: { kind: 'fresh' } } } }, null)).not.toContain(`${COPY}.triggerKeepsSession`);
});
