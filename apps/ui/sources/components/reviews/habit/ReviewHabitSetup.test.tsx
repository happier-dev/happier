import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkflowTriggerAddRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { SessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// Match app startup: install transport boundaries, initialize Sync, then load runtime consumers.
await loadSyncSingletonForTests();
const { createSessionListQuerySourceHarness } = await import('@/dev/testkit/harness/sessionListQuerySourceHarness');
const { createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { parseDecryptedSessionMetadata } = await import('@/sync/engine/sessions/parsePlainSessionPayload');
const { storage } = await import('@/sync/domains/state/storageStore');
const { ReviewHabitReviewerSetup } = await import('./ReviewHabitSetup');
const { buildReviewHabitTriggerRequest, readReviewHabitReviewers } = await import('./reviewHabit');

it('reopens a Review habit with its built-in launch profile and matches only that profile', async () => {
    const { ReviewHabitLaunchProfileField } = await import('./ReviewHabitLaunchProfileField');
    const { readReviewHabitLaunchProfile } = await import('./reviewHabit');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { matchesAutomationSessionLifecycleFilter, projectAutomationSessionLifecycleLaunchProfileId,
        projectAutomationSessionLifecycleStructuralConfiguration } = await import('@happier-dev/protocol/automations/automationSessionLifecycle');
    let choice: string | null = null;
    const field = (profileId: string | null) => <ReviewHabitLaunchProfileField profileId={profileId} onChange={id => { choice = id; }} />;
    const screen = await renderScreen(field(null));
    try {
        await screen.pressByTestIdAsync('review-habit-launch-profile.trigger');
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-habit-launch-profile')!;
        expect(menu().props.items.map((row: { id: string }) => row.id)).toContain('profile:builtin:code');
        await act(async () => menu().props.onSelect('profile:builtin:code'));
        const request = WorkflowTriggerAddRequestV1Schema.parse(buildReviewHabitTriggerRequest({
            kind: 'account', project: { machineId: 'habit-host', directory: '/work' }, launchProfileId: choice ?? undefined,
        }, [{ kind: 'engine', engineId: 'claude' }]));
        if ('observationOnly' in request || request.trigger.kind !== 'sessionLifecycle') throw new Error('Expected a Review habit trigger');
        const saved = readReviewHabitLaunchProfile(request.trigger.filter);
        await act(async () => screen.update(field(saved)));
        expect(menu().props.items.find((row: { checked?: boolean }) => row.checked)?.id).toBe('profile:builtin:code');
        const { filter } = projectAutomationSessionLifecycleStructuralConfiguration(request.trigger);
        const matches = (id: string) => matchesAutomationSessionLifecycleFilter(filter,
            { changedFiles: true, launchProfileId: projectAutomationSessionLifecycleLaunchProfileId(id) });
        expect(matches('builtin:code')).toBe(true);
        expect(matches('builtin:work')).toBe(false);
    } finally { await screen.unmount(); }
});

let boundary: SessionListQuerySourceHarness;
beforeEach(async () => { boundary = await createSessionListQuerySourceHarness(); });
afterEach(async () => { await standardCleanup(); await boundary.dispose(); });

it('saves a Preset as who reviews each turn, on the Session\'s own Machine and folder, and reads it back', async () => {
  const home = boundary.serverIds[1]!;
  boundary.http.answer(home, '/v1/teams/list', { body: { items: [], nextCursor: null } });
  boundary.setRows(home, ['habit-session']);
  const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
  await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
  const accountLifetime = scope.getCurrent().get(home)!;
  storage.setState({ machineListByServerId: { [home]: [createMachineFixture({ id: 'first-host', active: true, activeAt: Date.now() }),
    createMachineFixture({ id: 'habit-host', active: true, activeAt: Date.now() })] } });
  const chosen: ReviewReviewerSelectionV1[] = [];
  const screen = await renderScreen(<ReviewHabitReviewerSetup accountLifetime={accountLifetime} consumerSessionId="habit-session"
    onChoose={reviewer => { chosen.push(reviewer); }} onCancel={() => undefined} />);
  await vi.waitFor(() => expect(screen.findByTestId('start-as-row:preset:builtin:work')).not.toBeNull());
  // Adding an agent stays one press away, in the same picker.
  expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull();
  // The Session opens after the picker did; the reviewer still starts where the Session runs.
  await vi.waitFor(() => expect(storage.getState().sessionListRowsByServerId[home]?.['habit-session']).toBeDefined());
  await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'habit-session', serverId: home,
    encryptionMode: 'plain', seq: 2, metadataVersion: 2, metadataLayoutVersion: 1,
    metadata: parseDecryptedSessionMetadata({ v: 1, agentPresentation: { agentId: 'codex' } }, 1),
    ownerMetadataView: { machineId: 'habit-host', path: '/work', host: 'habit-host' }, access: createSessionAccessFixture('owner') })]));
  await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
  expect(chosen).toEqual([{ kind: 'agent', choice: { kind: 'preset', presetId: 'builtin:work', presetName: expect.any(String) },
    placement: { executionTarget: { serverId: home, machineId: 'habit-host' }, directory: { kind: 'path', path: '/work' } } }]);

  const request = WorkflowTriggerAddRequestV1Schema.parse(
    buildReviewHabitTriggerRequest({ kind: 'session', homeId: home, sessionId: 'habit-session' }, chosen));
  if ('observationOnly' in request) throw new Error('The habit runs a Workflow; it never only observes');
  expect(readReviewHabitReviewers({ context: { inputs: request.inputs } } as never)).toEqual(chosen);
  await screen.unmount();
  await scope.unmount();
});

it('saves testers with the app they open and the size they use, and says so when they are opened again', async () => {
  const { ReviewHabitTesterSetup } = await import('./ReviewHabitTesting');
  const { readReviewHabitTestingStep, readReviewHabitTesting } = await import('./reviewHabit');
  const { createReviewTryItStep } = await import('@/components/reviews/start/reviewTryItDraft');
  const home = boundary.serverIds[1]!;
  boundary.http.answer(home, '/v1/teams/list', { body: { items: [], nextCursor: null } });
  boundary.setRows(home, ['habit-session']);
  const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
  await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
  const accountLifetime = scope.getCurrent().get(home)!;
  storage.setState({ machineListByServerId: { [home]: [createMachineFixture({ id: 'habit-host', active: true, activeAt: Date.now() })] } });
  await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'habit-session', serverId: home,
    encryptionMode: 'plain', seq: 2, metadataVersion: 2, metadataLayoutVersion: 1,
    metadata: parseDecryptedSessionMetadata({ v: 1, agentPresentation: { agentId: 'codex' } }, 1),
    ownerMetadataView: { machineId: 'habit-host', path: '/work', host: 'habit-host' }, access: createSessionAccessFixture('owner') })]));
  const saved: import('./reviewHabit').ReviewHabitTesting[] = [];
  function Setup(props: Readonly<{ initial: ReturnType<typeof createReviewTryItStep> }>) {
    const [step, setStep] = React.useState(props.initial);
    return <ReviewHabitTesterSetup accountLifetime={accountLifetime} consumerSessionId="habit-session"
      place={{ machineId: 'habit-host', directory: '/work' }} step={step} onStepChange={setStep} saving={false}
      onSave={testing => { saved.push(testing); }} onCancel={() => undefined} />;
  }
  const empty = createReviewTryItStep();
  const screen = await renderScreen(<Setup initial={{ ...empty, tryIt: { ...empty.tryIt, app: { url: 'http://localhost:5173/' }, signIn: { profileId: 'work-login' } } }} />);
  await vi.waitFor(() => expect(screen.findByTestId('start-as-row:preset:builtin:work')).not.toBeNull());
  expect(screen.findByTestId('review-habit-tester-save')?.props.disabled).toBe(true);
  await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
  await screen.pressByTestIdAsync('review-habit-tester-save');
  expect(saved).toMatchObject([{ testers: [{ kind: 'agent', choice: { kind: 'preset', presetId: 'builtin:work' },
    placement: { executionTarget: { serverId: home, machineId: 'habit-host' }, directory: { kind: 'path', path: '/work' } } }],
    tryIt: { app: { url: 'http://localhost:5173/' }, signIn: { profileId: 'work-login' }, targets: [{ kind: 'browser' }] } }]);
  await screen.unmount();

  // The same choice, saved in a habit and opened again, is what Save would write unchanged.
  const reopened = readReviewHabitTesting({ context: { inputs: { testers: saved[0]!.testers, tryIt: saved[0]!.tryIt } } } as never)!;
  const again = await renderScreen(<Setup initial={readReviewHabitTestingStep(reopened)} />);
  await vi.waitFor(() => expect(again.findByTestId('review-habit-tester-save')?.props.disabled).toBe(false));
  await again.pressByTestIdAsync('review-habit-tester-save');
  expect(saved[1]).toEqual(saved[0]);
  await again.unmount();
  await scope.unmount();
});
