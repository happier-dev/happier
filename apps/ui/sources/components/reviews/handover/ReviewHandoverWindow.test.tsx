import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deriveSessionRecordAssociationKeyV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { createDeferred, createMachineFixture, standardCleanup } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { AccountStorageCurrentnessUnavailableError } from '@/sync/encryption/accountStorageReadFailure';

const seams = vi.hoisted(() => ({ execute: vi.fn(), push: vi.fn(), refuseAssociation: vi.fn() }));
const scope = { serverId: 'home', accountId: 'person' };

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push: seams.push }) }));
// The Home and the reviewed computer are the boundaries; choosing and starting stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => seams.execute,
}));
vi.mock('@/sync/domains/session/listing/recordHistory', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/session/listing/recordHistory')>(),
    resolveSessionRecordAssociationKey: async (input: { record: { kind: string; id: string } }) => {
        seams.refuseAssociation();
        return deriveSessionRecordAssociationKeyV1({ accountId: 'person', record: input.record });
    },
}));

import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { Modal, ModalProvider } from '@/modal';
import { t } from '@/text';
import { openReviewHandover } from './ReviewHandoverWindow';
import { reviewHandoverRecord, type ReviewHandoverAttempt } from './reviewHandover';

const lifetime: ServerAccountScopeLifetime = {
    scope,
    isCurrent: () => true,
    onRetire: () => ({ dispose: () => undefined }),
};
const round = (ordinal: number): ReviewArtifactV1['rounds'][number] => ({ ordinal, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1'], runs: [],
    reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', agentId: 'codex', displayName: 'Codex', outcome: 'completed' }] });
const started = { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'goes-on',
    executionTarget: { serverId: 'home', machineId: 'laptop' }, organizationPlacement: { sectionId: null, tagIds: [] },
    initialInput: { status: 'accepted', localId: 'first' } } };

beforeEach(() => { for (const seam of Object.values(seams)) seam.mockReset(); });
afterEach(standardCleanup);

async function open(options: { canGive?: () => boolean; attempt?: React.MutableRefObject<ReviewHandoverAttempt | null>; task?: TaskResourceAddressV1 } = {}) {
    const screen = await renderScreenWithHappierUi(<ModalProvider><React.Fragment /></ModalProvider>);
    await act(async () => { openReviewHandover({ canGive: options.canGive ?? (() => true), attempt: options.attempt ?? { current: null }, task: options.task, lifetime, askedAccountIds: [], givePerson: async () => null, reviewId: 'review', roundOrdinal: 2, rounds: [round(1), round(2)], workerAgentId: 'claude',
        handover: { branch: 'fix/postcode', openTitles: ['Finland is refused'], seed: { prompt: 'All that was tried',
            placement: { kind: 'exactTarget', serverId: 'home', machineId: 'laptop', directory: '/shop' } } } }); });
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).not.toBeNull());
    return screen;
}
// The Home answers a refused Take of the Task with its reason as the code.
it.each([
    ['on_hold', () => t('reviewImprove.taskOnHold', { action: t('plugins.triage.tasks.hold.allow') })],
    ['task_not_found', () => t('reviewImprove.taskNotShared')],
])('says how to go on when the Task refuses with %s', async (code, words) => {
    seams.execute.mockResolvedValue({ ok: false, errorCode: code, error: code, effectAttempted: false });
    const screen = await open({ task: { ownerAccountId: 'mira', taskId: 'job' } });
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(words()));
    await act(async () => Modal.hideAll());
    await screen.unmount();
});

const sent = () => seams.execute.mock.calls.filter(([action]) => action === 'session.spawn_new').map(([, input]) => input);

it('starts the Agent that already checked the change, in its folder, with the message and all that was tried', async () => {
    seams.execute.mockResolvedValue(started);
    const screen = await open();
    const text = screen.getTextContent();
    expect(text).toContain(t('reviewImprove.giveKnows', { count: 2 }));
    expect(text).toContain(t('reviewImprove.giveTo', { name: 'Codex' }));
    expect(text).toContain(t('reviewImprove.giveBranch', { branch: 'fix/postcode', round: 2 }));
    expect(text).not.toContain('Claude');
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ directory: { kind: 'path', path: '/shop' }, executionTarget: { serverId: 'home', machineId: 'laptop' },
        agentTarget: { identity: { localId: 'codex' } },
        recordAssociationKey: deriveSessionRecordAssociationKeyV1({ accountId: 'person', record: reviewHandoverRecord('review', 2) }),
        initialInput: { text: `${t('reviewImprove.giveMessage', { count: 1, titles: 'Finland is refused' })}\n\nAll that was tried` } });
    // The Review says who has it now, so the person stays there.
    expect(seams.push).not.toHaveBeenCalled();
    await screen.unmount();
});

it('keeps the message and asks a start with a lost answer again as the same one', async () => {
    seams.execute.mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(started);
    const screen = await open();
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.failure')).not.toBeNull());
    expect(screen.findHostByTestId('review-handover.message')?.props.value).toContain('Finland is refused');
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    const [lost, again] = sent();
    expect(again).toEqual(lost);
    await screen.unmount();
});

it('asks for the Review edit right when Give is pressed', async () => {
    let canEdit = true;
    seams.execute.mockResolvedValue(started);
    const screen = await open({ canGive: () => canEdit });
    canEdit = false;
    await screen.pressByTestIdAsync('review-handover.give');
    expect(sent()).toHaveLength(0);
    expect(screen.findHostByTestId('review-handover.give')).toBeNull();
    await screen.unmount();
});

it('admits only one of two quick direct confirmations', async () => {
    const response = createDeferred<typeof started>();
    seams.execute.mockReturnValue(response.promise);
    const screen = await open();
    await act(async () => {
        screen.pressByTestId('review-handover.give');
        screen.pressByTestId('review-handover.give');
    });
    response.resolve(started);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    expect(sent()).toHaveLength(1);
    await screen.unmount();
});

it('uses the same creation key after reopen while a Start answer is unconfirmed', async () => {
    seams.execute.mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(started);
    const attempt = { current: null };
    const first = await open({ attempt });
    await first.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(first.findHostByTestId('review-handover.failure')).not.toBeNull());
    await act(async () => Modal.hideAll());
    await first.unmount();
    const reopened = await open({ attempt });
    await reopened.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(reopened.findHostByTestId('review-handover.give')).toBeNull());
    const [lost, again] = sent();
    expect(again).toEqual(lost);
    await reopened.unmount();
});

it('keeps the way to the Session when the Task is refused to it for good, and starts anew on the next Give', async () => {
    const attempt = { current: null };
    const task = { ownerAccountId: 'mira', taskId: 'job' };
    seams.execute.mockResolvedValueOnce({ ok: false, errorCode: 'task_claim_lost', error: 'task_claim_lost', effectAttempted: true,
        details: { reviewHandoverSessionId: 'made-for-it', retryReviewHandover: false } }).mockResolvedValueOnce(started);
    const first = await open({ attempt, task });
    await first.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(first.findHostByTestId('review-handover.failure')).not.toBeNull());
    await first.pressByTestIdAsync('review-handover.open-session');
    expect(seams.push).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('made-for-it'));
    await act(async () => Modal.hideAll());
    await first.unmount();

    const reopened = await open({ attempt, task });
    expect(reopened.findHostByTestId('review-handover.open-session')).not.toBeNull();
    expect(reopened.getTextContent()).toContain(t('reviewImprove.giveTo', { name: 'Codex' }));
    await reopened.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(reopened.findHostByTestId('review-handover.give')).toBeNull());
    const [refused, again] = sent();
    expect(again.creationKey).not.toBe(refused.creationKey);
    await reopened.unmount();
});

it('offers exact-folder Give again when the computer comes online after Start refused it', async () => {
    seams.execute.mockResolvedValueOnce({ ok: true, result: { type: 'error', code: 'machine_offline', retryable: true } })
        .mockResolvedValueOnce(started);
    const screen = await open();
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(t('reviewImprove.giveOffline'));
        expect(screen.getTextContent()).toContain(t('reviewImprove.handOverInComposer'));
    });
    expect(sent()).toHaveLength(1);

    await act(async () => publishMachineInventoryForTest(scope, [
        createMachineFixture({ id: 'laptop', active: true, activeAt: Date.now() }),
    ]));
    await vi.waitFor(() => {
        expect(screen.findHostByTestId('review-handover.failure')).toBeNull();
        expect(screen.getTextContent()).toContain(t('reviewImprove.giveTo', { name: 'Codex' }));
    });
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({
        directory: { kind: 'path', path: '/shop' },
        executionTarget: { serverId: 'home', machineId: 'laptop' },
    });
    await screen.unmount();
});

it('shows the association owner’s material refusal and can retry before starting', async () => {
    seams.refuseAssociation.mockImplementationOnce(() => {
        throw new AccountStorageCurrentnessUnavailableError(undefined, 'encryption-material-unavailable');
    });
    seams.execute.mockResolvedValue(started);
    const screen = await open();
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('automations.detail.runDetail.materialUnavailable')));
    expect(sent()).toHaveLength(0);
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    expect(sent()).toHaveLength(1);
    await screen.unmount();
});

it('shows that the Home could not be reached to read the association before Start', async () => {
    seams.refuseAssociation.mockImplementationOnce(() => {
        throw new AccountStorageCurrentnessUnavailableError(undefined, 'unreachable');
    });
    seams.execute.mockResolvedValue(started);
    const screen = await open();
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('settingsPlugins.targetSelection.unreachableThisHome')));
    expect(sent()).toHaveLength(0);
    await screen.pressByTestIdAsync('review-handover.give');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
    expect(sent()).toHaveLength(1);
    await screen.unmount();
});
