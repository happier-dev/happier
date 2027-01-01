import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { TriggerApprovalHostContext, type TriggerApprovalHost } from '@/components/workflows/triggers/triggerApprovalHost';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { EventSourceApprovalProfile } from './EventSourceApprovalProfile';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

const scope = { serverId: 'home-a', accountId: 'account-a' };
const COPY = 'workflows.triggers.guided.profile';
const ID = 'automation-event-approval-profile';

// Owner 12-23: where strangers can write, the person decides once, with both choices side by side and none preselected.
it('offers both ways a run can start, chooses neither, and saves the one picked', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(<EventSourceApprovalProfile scope={scope} strangersCanWrite value={undefined} onChange={onChange} />);
    expect(screen.findByType(SegmentedChoiceItem).props.value).toBeNull();
    expect(screen.getTextContent()).toContain(`${COPY}.stranger.reaches`);
    await screen.pressByTestIdAsync(`${ID}:run`);
    expect(onChange).toHaveBeenLastCalledWith(null);
    await screen.pressByTestIdAsync(`${ID}:ask`);
    expect(onChange).toHaveBeenLastCalledWith(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
});

const NOTHING_CHOSEN = { blocks: [], defaults: {} };
const lineFor = async (host: TriggerApprovalHost, value?: string | null, strangersCanWrite = true) => {
    const screen = await renderScreen(<TriggerApprovalHostContext.Provider value={host}>
        <EventSourceApprovalProfile scope={scope} strangersCanWrite={strangersCanWrite} value={value} onChange={() => {}} />
    </TriggerApprovalHostContext.Provider>);
    const chosen = screen.findByType(SegmentedChoiceItem).props.value;
    const text = screen.getTextContent();
    await screen.unmount();
    return { chosen, text };
};

it('shows the saved choice, and none for another profile chosen before', async () => {
    expect((await lineFor({ definition: NOTHING_CHOSEN }, null)).chosen).toBe('run');
    expect((await lineFor({ definition: NOTHING_CHOSEN }, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).chosen).toBe('ask');
    expect((await lineFor({ definition: NOTHING_CHOSEN }, 'custom:careful')).chosen).toBeNull();
    // A tool of the person's own keeps an earlier choice changeable, but no visitor writes there.
    expect((await lineFor({ definition: NOTHING_CHOSEN }, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, false)).text).not.toContain('stranger.reaches');
});

it('names the retained Read only profile when reopening a saved Event', async () => {
    const saved = await lineFor({ definition: NOTHING_CHOSEN }, READ_ONLY_APPROVAL_PROFILE_ID, false);
    expect(saved.chosen).toBeNull();
    expect(saved.text).toContain(`${COPY}.applies.runsFollowProfile(profile=settingsApiTokens.detail.readOnlyActions)`);
});

const KEPT = `workflows.conversation.existingSession · ${COPY}.applies.yourSettings`;
const existingSessionStep = (id: string, approvalProfileId?: string | null) => ({
    kind: 'step' as const, id, document: { text: 'Look', references: [], attachments: [] }, input: [], result: { kind: 'text' as const },
    execution: { conversation: { kind: 'origin_session' as const }, ...(approvalProfileId === undefined ? {} : { approvalProfileId }) },
});

// "Ask me" holds for the work a Run starts. In a Session that existed before, the step's own choice stands.
it('names what a step chose for an existing Session, where asking first does not hold', async () => {
    const line = async (steps: readonly ReturnType<typeof existingSessionStep>[], value: string | null) =>
        (await lineFor({ definition: { blocks: [...steps], defaults: {} } }, value)).text;
    const own = existingSessionStep('deliver', null);
    const only = await line([own], EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
    expect(only).toContain(KEPT);
    expect(only).not.toContain(`${COPY}.applies.triggerAsksExistingSession`);
    expect(await line([existingSessionStep('deliver', READ_ONLY_APPROVAL_PROFILE_ID), own], EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).toContain(KEPT);

    const mixed = await line([existingSessionStep('reply'), own], EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
    expect(mixed).toContain(`${COPY}.applies.triggerAsksExistingSession`);
    expect(mixed).toContain(KEPT);
});

it('adds nothing where the step asks too, starts new work, or the trigger does not ask', async () => {
    const line = async (step: unknown, value: string | null) =>
        (await lineFor({ definition: { blocks: [step], defaults: {} } as unknown as TriggerApprovalHost['definition'] }, value)).text;
    const own = existingSessionStep('deliver', null);
    for (const text of [
        await line(existingSessionStep('deliver', EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID), EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID),
        await line(existingSessionStep('deliver', READ_ONLY_APPROVAL_PROFILE_ID), EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID),
        await line({ ...own, execution: { ...own.execution, conversation: { kind: 'fresh' } } }, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID),
        await line(own, null),
    ]) expect(text).not.toContain('workflows.conversation.existingSession');
});

// Owner 12-14: step, then workflow, then trigger. A trigger must not promise what its workflow overrides; asking first is never overridden.
it('says which choice wins when the workflow or all of its triggers chose a profile', async () => {
    const workflowSettings = { definition: { blocks: [], defaults: { approvalProfileId: null } } };
    expect((await lineFor({ definition: { blocks: [], defaults: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } } }, null)).text)
        .toContain(`${COPY}.applies.runsFollowWorkflowInstead`);
    expect((await lineFor(workflowSettings, undefined, false)).text)
        .toContain(`${COPY}.applies.runsFollowWorkflowInstead(profile=${COPY}.applies.yourSettings)`);
    expect((await lineFor(workflowSettings, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).text).not.toContain(`${COPY}.applies.`);
    const restrictedSet = { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
    expect((await lineFor({ definition: NOTHING_CHOSEN, triggerSet: { ...restrictedSet, approvalProfileChosen: true } }, null)).text)
        .toContain(`${COPY}.applies.runsFollowTriggersInstead`);
    // A profile the set only carries was never chosen, so the trigger's own choice stands.
    expect((await lineFor({ definition: NOTHING_CHOSEN, triggerSet: restrictedSet }, null)).text).not.toContain(`${COPY}.applies.`);
});

it.each(['blocks', 'onRunFailure'] as const)('explains how a trigger profile applies to an existing Session reached from %s', async (list) => {
    const block = { kind: 'step' as const, id: 'deliver', document: { text: 'Look', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const host = { definition: { blocks: [{ ...block, id: 'start', execution: { conversation: { kind: 'fresh' as const } } }],
        defaults: { conversation: { kind: 'origin_session' as const } }, [list]: [block] } };
    expect((await lineFor(host, 'custom:careful')).text).toContain(`${COPY}.applies.triggerKeepsSession`);
    expect((await lineFor(host, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).text).toContain(`${COPY}.applies.triggerAsksExistingSession`);

    const withWorkflowChoice = { definition: { ...host.definition, defaults: { ...host.definition.defaults, approvalProfileId: null } } };
    const overridden = await lineFor(withWorkflowChoice, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
    expect(overridden.chosen).toBe('ask');
    expect(overridden.text).toContain('workflows.conversation.existingSession');
    expect(overridden.text).toContain(`${COPY}.applies.fromWorkflow(profile=${COPY}.applies.yourSettings)`);
    expect(overridden.text).not.toContain(`${COPY}.applies.triggerAsksExistingSession`);
});
