import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { DiscussionParticipantManagement } from '@/components/discussions/DiscussionParticipantsPopover';
import type { SessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { HappierInputPickerPort } from '@happier-dev/plugin-ui/presentation';
import type { DiscussionInitialParticipantV1 } from '@happier-dev/protocol/discussions/participants';

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  Platform: { OS: 'android', select: <T,>(options: { android?: T; default?: T; native?: T }) => options.android ?? options.native ?? options.default },
}));

// Match app startup: install transport boundaries, initialize Sync, then load runtime consumers.
await loadSyncSingletonForTests();
const { AuthoredExecutableParticipantSelectionV1Schema, ExecutableParticipantSelectionV1Schema } = await import('@happier-dev/protocol/discussions/executableParticipants');
const { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
const { storage } = await import('@/sync/domains/state/storageStore');
const { DiscussionParticipantsListResponseV1Schema } = await import('@happier-dev/protocol/discussions/participants');
const { DiscussionInviteButton } = await import('@/components/discussions/DiscussionInviteSheet');
const { useDraftDiscussionAgents } = await import('@/components/discussions/draftDiscussionAgents');
const { DiscussionAgentsPanel } = await import('@/components/discussions/DiscussionParticipantsPopover');
const { ListOptionPressable } = await import('@/components/ui/lists/listOptionSetPosition');
const { createSessionListQuerySourceHarness } = await import('@/dev/testkit/harness/sessionListQuerySourceHarness');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { useInlineExecutableParticipantPicker } = await import('./useInlineExecutableParticipantPicker');
const { ContextualStartComposerBody } = await import('./ContextualStartComposer');
let openParticipantPicker: ReturnType<typeof useInlineExecutableParticipantPicker>['pick'];
function InlinePickerHost() {
  const picker = useInlineExecutableParticipantPicker();
  React.useLayoutEffect(() => { openParticipantPicker = picker.pick; }, [picker.pick]);
  return picker.body;
}
const { useExecutableParticipantSections } = await import('@/components/discussions/useExecutableParticipantSections');
const { SessionServerStartSpawnDraftV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { parseDecryptedSessionMetadata } = await import('@/sync/engine/sessions/parsePlainSessionPayload');
const { Modal } = await import('@/modal');
let boundary: SessionListQuerySourceHarness;
beforeEach(async () => {
  boundary = await createSessionListQuerySourceHarness();
});
afterEach(async () => { await act(async () => Modal.hideAll()); await standardCleanup(); await boundary.dispose(); });

async function captureHome(home = boundary.serverIds[1]!) {
  boundary.http.answer(home, '/v1/teams/list', { body: { items: [], nextCursor: null } });
  const hook = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
  await vi.waitFor(() => expect(hook.getCurrent().get(home)?.isCurrent()).toBe(true));
  return hook.getCurrent().get(home)!;
}

describe('inline executable participant selection', () => {
  it('authors a later Review step from the shared Session inventory without replacing the first roster', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['review-step-peer']);
    const { ReviewStartBody } = await import('@/components/sessions/runs/launcher/ReviewStartBody');
    const { compileReviewLauncherInput } = await import('@/components/sessions/runs/launcher/reviewLauncherSelection');
    const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
    let draft: Record<string, unknown> = { reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    function Host() {
      const [input, setInput] = React.useState(draft);
      draft = input;
      return <ReviewStartBody input={input} onChange={setInput} choices={[]} disabled={false}
        transcriptAvailable walkthrough={false} source={{ enabled: true, sections: [], selectedIds: new Set(),
          where: { accountLifetime, target: null, machineName: null, testIDPrefix: 'review-test' } }} />;
    }
    const screen = await renderScreen(<Host />);
    await screen.pressByTestIdAsync('review-start-add-step');
    // Keep the two real step pickers mounted: a choice in the later one must stay there.
    const laterPeer = () => screen.findByTestId('review-start-step:1')?.findAll(node =>
      node.props.testID === 'second-opinion.reviewer:review-step-peer' && typeof node.props.onPress === 'function')[0];
    await vi.waitFor(() => expect(laterPeer()).toBeDefined());
    const peer = laterPeer();
    await act(async () => peer!.props.onPress());
    await act(async () => screen.changeTextByTestId('review-start-step:1:focus', 'Verify security findings'));
    const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput(draft, 'Inspect the patch', { serverId: home, sessionId: 'source' }));
    expect(parsed.steps).toEqual([
      { kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Inspect the patch' },
      { kind: 'verify', reviewers: [{ kind: 'session', session: { serverId: home, sessionId: 'review-step-peer' } }], instructions: 'Verify security findings' },
    ]);
    expect(parsed.sourceSession).toBeUndefined();
    expect(boundary.http.requests.some(request => request.path.includes('/spawn') || request.path.includes('/participants/invite'))).toBe(false);
    await screen.unmount();
  });
  it('finds a renamed owner Session by its current title while Browse is open', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['renamed-reviewer']);
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: false,
      signal: new AbortController().signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:renamed-reviewer')).not.toBeNull());
    await act(async () => storage.getState().applySessions([createSessionFixture({
      id: 'renamed-reviewer', serverId: home, encryptionMode: 'plain', seq: 2, metadataVersion: 2,
      metadataLayoutVersion: 1, metadata: parseDecryptedSessionMetadata({ v: 1 }, 1),
      ownerMetadataView: { name: 'REPLAY3-ASK-1107', machineId: 'run-host', path: '/work', host: 'run-host' },
      access: createSessionAccessFixture('owner'),
    })]));
    await screen.changeTextByTestId('contextual-start-who:header:input', 'REPLAY3');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:renamed-reviewer')).not.toBeNull());
    await screen.pressByTestIdAsync('second-opinion.reviewer:renamed-reviewer');
    await expect(result).resolves.toEqual({ kind: 'session', session: { serverId: home, sessionId: 'renamed-reviewer' } });
    await screen.unmount();
  });

  it('cancels Back and unmount through the existing pending input port, retaining the caller value', async () => {
    const accountLifetime = await captureHome();
    const selected = ExecutableParticipantSelectionV1Schema.parse({ kind: 'session', session: {
      serverId: accountLifetime.scope.serverId, sessionId: 'existing-reviewer',
    } });
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: true, selected,
      signal: new AbortController().signal }); });
    await screen.pressByTestIdAsync('executable-participant-picker-back');
    await expect(result).resolves.toBeNull();
    expect(screen.findByTestId('executable-participant-picker')).toBeNull();
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: true, selected,
      signal: new AbortController().signal }); });
    await screen.pressByTestIdAsync('executable-participant-picker-done');
    await expect(result).resolves.toEqual([selected]);
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: false,
      signal: new AbortController().signal }); });
    await screen.unmount();
    await expect(result).resolves.toBeNull();
  });

  it('browses Back and selects a capture step participant inline without starting work', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['capture-reviewer']);
    const { DiscussionPatternCapturePanel } = await import('@/components/discussions/DiscussionPatternCapturePanel');
    const { WorkflowDefinitionCaptureResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const discussion = { serverId: home, discussionId: 'captured-discussion' };
    const source = { kind: 'discussion', discussion, messageId: 'captured-answer' } as const;
    const draft = WorkflowDefinitionCaptureResultV1Schema.parse({ status: 'needs_review', name: 'Review', definition: null,
      steps: [{ messageId: source.messageId, source, role: 'step', text: 'Review the patch',
        dependsOnMessageIds: [], perRun: true }], inputs: {},
      unresolved: [{ messageId: source.messageId, reason: 'participant_required' }],
      provenance: { discussion, messages: [{ source, authorAccountId: accountLifetime.scope.accountId }] } });
    const review = vi.fn(async () => undefined);
    const capture: React.ComponentProps<typeof DiscussionPatternCapturePanel>['capture'] = {
      state: { status: 'review', request: { discussion, messageIds: [source.messageId] }, draft, error: null },
      canOpenEditor: false, open: async () => undefined, close: () => undefined, review,
      setInputPerRun: () => undefined, openEditor: () => undefined,
    };
    const before = vi.mocked(Modal.show).mock.calls.length;
    const screen = await renderScreen(<DiscussionPatternCapturePanel capture={capture} accountLifetime={accountLifetime}
      anchorRef={React.createRef()} discussionTitle="Review" messages={[]} />);
    await screen.pressByTestIdAsync('discussion-pattern-capture-participant:captured-answer');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:capture-reviewer')).not.toBeNull());
    await screen.pressByTestIdAsync('executable-participant-picker-back');
    expect(review).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('discussion-pattern-capture-participant:captured-answer');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:capture-reviewer')).not.toBeNull());
    await screen.pressByTestIdAsync('second-opinion.reviewer:capture-reviewer');
    expect(review).toHaveBeenCalledWith({ choices: [{ messageId: source.messageId, role: 'step', participant: {
      kind: 'session', session: { serverId: home, sessionId: 'capture-reviewer' },
    } }] });
    expect(screen.findByTestId('executable-participant-picker')).toBeNull();
    expect(vi.mocked(Modal.show).mock.calls).toHaveLength(before);
    expect(boundary.http.requests.filter(request => /spawn|participants\/invite/.test(request.path))).toHaveLength(0);
    await screen.unmount();
  });

  it('shows a passed-on guest message in a capture step as people read it', async () => {
    const accountLifetime = await captureHome();
    const { DiscussionPatternCapturePanel } = await import('@/components/discussions/DiscussionPatternCapturePanel');
    const { captureWorkflowDiscussionV1 } = await import('@happier-dev/protocol/workflows');
    const { DiscussionOpenedMessageV1Schema } = await import('@happier-dev/protocol/discussions/actions');
    const discussion = { serverId: accountLifetime.scope.serverId, discussionId: 'captured-discussion' };
    const message = DiscussionOpenedMessageV1Schema.parse({ id: 'guest-words', seq: 1,
      discussionId: discussion.discussionId, localId: null, authorAccountId: accountLifetime.scope.accountId, accountActor: null,
      producerV1: null, content: { v: 1, parts: [{ t: 'text', text: 'The dark ones look good' }], forwardedGuest: { name: 'Lea' } },
      mentionedAccountIds: [], createdAt: 1, messageRef: { kind: 'discussion', discussion, messageId: 'guest-words' } });
    const draft = captureWorkflowDiscussionV1({ discussion, messageIds: [message.id] }, [message]);
    expect(draft.inputs.question).toContain('unverified');
    const capture: React.ComponentProps<typeof DiscussionPatternCapturePanel>['capture'] = {
      state: { status: 'review', request: { discussion, messageIds: [message.id] }, draft, error: null },
      canOpenEditor: false, open: async () => undefined, close: () => undefined, review: async () => undefined,
      setInputPerRun: () => undefined, openEditor: () => undefined,
    };
    const screen = await renderScreen(<DiscussionPatternCapturePanel capture={capture} accountLifetime={accountLifetime}
      anchorRef={React.createRef()} discussionTitle="Review"
      messages={[{ id: message.id, author: 'Lea', text: 'The dark ones look good' }]} />);
    expect(screen.getTextContent()).toContain('The dark ones look good');
    expect(screen.getTextContent()).not.toContain('unverified');
    await screen.unmount();
  });

  it.each([
    { needsNewAgent: true, permissionMode: undefined },
    { needsNewAgent: false, permissionMode: 'read-only' },
  ])('lets a new agent change files only for a step that works in its own folder ($needsNewAgent)', async ({ needsNewAgent, permissionMode }) => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'inline-model', active: false, activeAt: 0 })] } });
    const screen = await renderScreen(<InlinePickerHost />);
    await act(async () => { void openParticipantPicker({ accountLifetime, multiple: false, needsNewAgent, signal: new AbortController().signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    await screen.pressByTestIdAsync('contextual-start-add-agent');
    const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
    await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
    expect(screen.findByType(SessionServerStartDraftRecipeEditor).props.seed.permissionMode).toBe(permissionMode);
    await screen.unmount();
  });

  it('authors a selected model in its current host with no nested modal and no Session admission', async () => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'inline-model', active: false, activeAt: 0 })] } });
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    const resolved = vi.fn();
    await act(async () => {
      result = openParticipantPicker({ accountLifetime, multiple: true, signal: new AbortController().signal });
      void result.then(resolved);
    });
    const before = vi.mocked(Modal.show).mock.calls.length;
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    await screen.pressByTestIdAsync('contextual-start-add-agent');
    const { SessionServerStartDraftComposerBody } = await import('@/components/sessions/new/SessionServerStartDraftComposerBody');
    await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftComposerBody)).toHaveLength(1));
    expect(screen.findByTestId('participant-recipe.keep')).not.toBeNull();
    expect(screen.findByTestId('executable-participant-picker')).not.toBeNull();
    expect(vi.mocked(Modal.show).mock.calls).toHaveLength(before);
    expect(resolved).not.toHaveBeenCalled();
    expect(boundary.http.requests.some(request => request.path.includes('/spawn') || request.path.includes('/participants/invite'))).toBe(false);
    await screen.pressByTestIdAsync('participant-recipe.cancel');
    expect(screen.findAllByType(SessionServerStartDraftComposerBody)).toHaveLength(0);
    expect(screen.findByTestId('executable-participant-picker')).not.toBeNull();
    expect(resolved).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('executable-participant-picker-back');
    await expect(result).resolves.toBeNull();
    await screen.unmount();
  });

  it('takes an agent saved as a preset as that preset, on the place it was set up for', async () => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'run-host', active: false, activeAt: 0 })] } });
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: false, signal: new AbortController().signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    await screen.pressByTestIdAsync('contextual-start-add-agent');
    const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
    await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
    const place = { executionTarget: { serverId, machineId: 'run-host' }, directory: { kind: 'path' as const, path: '/work' } };
    const draft = SessionServerStartSpawnDraftV1Schema.parse({ ...place, profileId: 'saved-preset',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    const preset = { presetId: 'saved-preset', presetName: 'Release checks' };
    await act(async () => screen.findByType(SessionServerStartDraftRecipeEditor).props.onResolve(draft, preset));
    await expect(result).resolves.toEqual({ kind: 'agent', choice: { kind: 'preset', ...preset }, placement: place });
    await screen.unmount();
  });

  it.each([
    { target: 'run-host', active: true, expected: 'run-host', offline: false },
    { target: 'run-host', active: false, expected: 'run-host', offline: true },
    { target: 'foreign-only', active: true, expected: 'prior-host', offline: false },
  ])('keeps public presenter target $target with active=$active on its captured Home', async ({ target, active, expected, offline }) => {
    const accountLifetime = await captureHome();
    const foreign = await captureHome(boundary.serverIds[0]!);
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['prior-agent']);
    await publishMachineInventoryForTest(accountLifetime.scope, [
      createMachineFixture({ id: 'prior-host', active: true, activeAt: Date.now() }),
      createMachineFixture({ id: 'run-host', active, activeAt: active ? Date.now() : 0 }),
    ]);
    await publishMachineInventoryForTest(foreign.scope, [
      createMachineFixture({ id: 'foreign-only', active: true, activeAt: Date.now() }),
    ]);
    const session = createSessionFixture({ id: 'prior-agent', serverId: home,
      encryptionMode: 'plain', seq: 2, metadataVersion: 2, metadataLayoutVersion: 1,
      metadata: parseDecryptedSessionMetadata({ v: 1, agentPresentation: { agentId: 'codex' } }, 1),
      ownerMetadataView: { machineId: 'prior-host', path: '/work', host: 'prior-host' },
      access: createSessionAccessFixture('owner') });
    const screen = await renderScreen(<InlinePickerHost />);
    const controller = new AbortController();
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, machineId: target,
      multiple: false, signal: controller.signal }); });
    await vi.waitFor(() => expect(storage.getState().sessionListRowsByServerId[home]?.['prior-agent']).toBeDefined());
    await act(async () => storage.getState().applySessions([session]));
    
    // Add an agent starts on the run's Machine when this Home has it, else on one of this Home's Machines.
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    await screen.pressByTestIdAsync('contextual-start-add-agent');
    const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
    await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
    const machineId = screen.findByType(SessionServerStartDraftRecipeEditor).props.target.machineId;
    if (target === 'foreign-only') expect(['prior-host', 'run-host']).toContain(machineId);
    else expect(machineId).toBe(expected);
    // A Machine that cannot start the agent says so under the chips.
    await vi.waitFor(() => expect(screen.findByTestId('server-start-draft-machine-not-ready') !== null).toBe(offline));
    await act(async () => controller.abort());
    await expect(result).resolves.toBeNull();
    await screen.unmount();
  });

  it('passes the invoking Run machine rather than the plugin projection relay to participant setup', async () => {
    const accountLifetime = await captureHome();
    const { InputTypePickerHostProvider } = await import('@/components/sessions/actions/InputTypePickerHostProvider');
    const { useHappierInputPickerPort } = await import('@happier-dev/plugin-ui/presentation');
    const picker: { current: HappierInputPickerPort | null } = { current: null };
    function ParticipantPortProbe() {
      const port = useHappierInputPickerPort();
      React.useEffect(() => { picker.current = port; }, [port]);
      return null;
    }
    const pickAgentParticipant = vi.fn(async () => null);
    const screen = await renderScreen(<InputTypePickerHostProvider enabled
      accountLifetime={accountLifetime} serverId={accountLifetime.scope.serverId}
      machineId="run-host" pluginUiMachineId="catalog-relay" pluginUiProjection={null}
      pickAgentParticipant={pickAgentParticipant}>
      <ParticipantPortProbe />
    </InputTypePickerHostProvider>);
    expect(picker.current).not.toBeNull();
    await act(async () => { await picker.current!.pick({
      field: { path: 'participants', title: 'Participants', widget: 'multiselect', inputType: { hostType: 'agentParticipant' } },
      value: undefined, signal: new AbortController().signal,
    }); });
    expect(pickAgentParticipant).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'run-host', serverId: accountLifetime.scope.serverId, accountLifetime,
    }));
    await screen.unmount();
  });

  it('opens a new agent on the Agent the reviewed Session runs, while it starts on that Session\'s Machine', async () => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    storage.setState({ machineListByServerId: { [serverId]: ['session-host', 'other-host'].map(id => createMachineFixture({ id })) } });
    await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'reviewed', serverId, encryptionMode: 'plain',
      metadata: { machineId: 'session-host', path: '/work', host: 'session-host', flavor: 'opencode' }, access: createSessionAccessFixture('owner') })]));
    let source!: ReturnType<typeof useExecutableParticipantSections>;
    function Host(props: { machineId: string }) {
      source = useExecutableParticipantSections({ accountLifetime, enabled: true, sessionsContext: 'Reviewer', onChoose: vi.fn(),
        consumerSessionId: 'reviewed', place: { machineId: props.machineId } });
      return source.recipeEditor;
    }
    const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
    const { backendTargetKeysMatch } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const screen = await renderScreen(<Host machineId="session-host" />);
    await vi.waitFor(() => expect(source.addAgent).not.toBeNull());
    await act(async () => source.addAgent?.());
    const seed = () => screen.findByType(SessionServerStartDraftRecipeEditor).props.seed;
    expect(backendTargetKeysMatch(seed().agentTarget, { kind: 'backend', backendId: 'opencode' })).toBe(true);
    await screen.update(<Host machineId="other-host" />);
    await act(async () => source.addAgent?.());
    expect(seed().agentTarget).toBeUndefined();
    await screen.unmount();
  });

  it('withdraws a model setup result when its actual captured Account retires before selection', async () => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'late-model', active: false, activeAt: 0 })] } });
    const choose = vi.fn();
    let source!: ReturnType<typeof useExecutableParticipantSections>;
    function Host() {
      source = useExecutableParticipantSections({ accountLifetime, enabled: true, sessionsContext: 'Reviewer', onChoose: choose });
      return source.recipeEditor;
    }
    const screen = await renderScreen(<Host />);
    await vi.waitFor(() => expect(source.addAgent).not.toBeNull());
    await act(async () => source.addAgent?.());
    const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
    await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
    const complete = screen.findByType(SessionServerStartDraftRecipeEditor).props.onResolve;
    await act(async () => { await boundary.http.switchAccount(serverId, 'replacement-account'); });
    await vi.waitFor(() => expect(accountLifetime.isCurrent()).toBe(false));
    const draft = SessionServerStartSpawnDraftV1Schema.parse({ executionTarget: { serverId, machineId: 'late-model' },
      directory: { kind: 'path', path: '/work' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    await act(async () => complete(draft));
    expect(choose).not.toHaveBeenCalled();
    await screen.unmount();
  });
  it('shows when a Discussion reader needs to finish encryption setup', async () => {
    const accountLifetime = await captureHome();
    const roster = {
      discussionId: 'mixed-discussion',
      ownerAccountId: accountLifetime.scope.accountId,
      access: 'owner' as const,
      grants: [{
        principal: { kind: 'team' as const, teamId: 'mixed-team' },
        accessLevel: 'view' as const,
        createdByAccountId: accountLifetime.scope.accountId,
        createdAt: 1,
        display: { name: 'Mixed Team' },
        readiness: {
          readyCount: 1,
          pendingCount: 0,
          unavailableCounts: { plain_account: 0, encryption_setup_required: 1, encryption_inconsistent: 0 },
        },
      }],
      participants: [],
    };
    const screen = await renderScreen(<DiscussionInviteButton scope={accountLifetime.scope} accountLifetime={accountLifetime}
      discussionId={roster.discussionId} discussionTitle="Release review" roster={roster} />);
    try {
      await screen.pressByTestIdAsync('session-discussion-invite');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Mixed Team'));
      const { t } = await import('@/text');
      expect(screen.getTextContent()).toContain(t('shareSheet.tasks.readiness.setupRequired'));
    } finally {
      await screen.unmount();
    }
  });

  it('demands an existing Session from the real Discussion participant sheet', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['discussion-bot', 'unopened-bot']);
    const sessions = ['discussion-bot', 'unopened-bot'].map(id => {
      const session = createSessionFixture({ id, serverId: home, encryptionMode: 'plain',
        metadata: { machineId: 'sleeping', path: '/work', host: 'laptop', flavor: 'codex',
          summary: { text: `Display ${id}`, updatedAt: 1 } }, access: createSessionAccessFixture('owner') });
      const response = createPlainSessionByIdResponseFixture(session);
      const record = createPlainSessionWithDisplayRecordFixture({
        id, metadata: session.metadata, metadataVersion: session.metadataVersion,
      });
      boundary.http.answer(home, `/v2/sessions/${id}`, { body: {
        session: { ...response.session, displayProjectionV1: record.displayProjectionV1 },
      } });
      return { ...record, viewer: createSessionOwnerViewerFixture(session) };
    });
    // Names come from the list's admitted projection; readiness still reads only the highlighted Session.
    boundary.http.answer(home, '/v2/sessions/query', { body: {
      sessions, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    } });
    await publishMachineInventoryForTest(accountLifetime.scope, [createMachineFixture({ id: 'sleeping', active: false, activeAt: 0 })]);
    const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion',
      ownerAccountId: accountLifetime.scope.accountId, access: 'owner', grants: [], participants: [] });
    const noEffect = async () => undefined;
    // Controlled management inputs are inert here: this test exercises highlight reads, never invitation.
    const management: DiscussionParticipantManagement = { roster, status: 'ready', errorCode: null, operation: { kind: 'idle' },
      accountLifetime, ensureRoster: async () => roster, watchRoster: () => () => undefined,
      modelParticipants: [], ownerLeave: { kind: 'closed' }, canRetry: true, refresh: noEffect, inviteExecutable: noEffect,
      setPolicy: noEffect, remove: noEffect, sessionAddress: () => null, requestLeave: noEffect,
      transferAndLeave: noEffect, archiveInsteadOfLeave: noEffect, cancelLeave: () => true, retry: noEffect };
    const screen = await renderScreen(<DiscussionInviteButton scope={accountLifetime.scope} accountLifetime={accountLifetime}
      discussionId="discussion" discussionTitle="Release review" roster={roster} management={management}
       />);
    await screen.pressByTestIdAsync('session-discussion-invite');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:discussion-bot')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:unopened-bot')).not.toBeNull());
    // The window lists who can still join through the shared picker's tiles, under its one search.
    const { SelectionListTile } = await import('@/components/ui/selectionList/SelectionListTile');
    await vi.waitFor(() => expect(screen.findAllByType(SelectionListTile).length).toBeGreaterThan(0));
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain('Display discussion-bot');
      expect(screen.getTextContent()).toContain('Display unopened-bot');
    });
    // The same saved choices and Add an agent as every other start; Presets wait behind their chip.
    expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull();
    expect(screen.findByTestId('start-as-row:preset:builtin:work')).toBeNull();
    await screen.pressByTestIdAsync('contextual-start-who-filter:preset');
    expect(screen.findByTestId('start-as-row:preset:builtin:work')).not.toBeNull();
    await screen.pressByTestIdAsync('contextual-start-who-filter:all');
    // Measure the additional authoritative read caused by highlighting one row.
    const reads = () => boundary.http.requests.filter(request => /^\/v2\/sessions\/(discussion-bot|unopened-bot)$/.test(request.path.split('?')[0]!));
    const displayReads = reads().length;
    const row = screen.findAllByTestId('second-opinion.reviewer:discussion-bot').find(node => typeof node.props.onHoverIn === 'function');
    if (!row) throw new Error('Expected the Discussion option hover boundary');
    await act(async () => row.props.onHoverIn());
    await vi.waitFor(() => expect(reads().slice(displayReads).map(request => request.path.split('?')[0]))
      .toEqual(['/v2/sessions/discussion-bot']));
    await vi.waitFor(async () => expect(screen.getTextContent()).toContain(
      (await import('@/text')).t('session.collaboration.readiness.cause.machineOffline')));
    await screen.unmount();
  });
  it('offers Sessions on a Machine that is online first and keeps the offline ones under Show all', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    const offline = ['away-1', 'away-2', 'away-3', 'away-4', 'away-5'];
    const ids = [...offline, 'here-1', 'here-2'];
    boundary.setRows(home, ids);
    await publishMachineInventoryForTest(accountLifetime.scope, [
      createMachineFixture({ id: 'sleeping', active: false, activeAt: 0 }),
      createMachineFixture({ id: 'awake', active: true, activeAt: Date.now() }),
    ]);
    boundary.http.answer(home, '/v2/sessions/query', { body: { sessions: ids.map(id => {
      const session = createSessionFixture({ id, serverId: home, encryptionMode: 'plain',
        metadata: { machineId: offline.includes(id) ? 'sleeping' : 'awake', path: '/work', host: 'laptop', flavor: 'codex',
          summary: { text: `Display ${id}`, updatedAt: 1 } }, access: createSessionAccessFixture('owner') });
      return { ...createPlainSessionWithDisplayRecordFixture({ id, metadata: session.metadata, metadataVersion: session.metadataVersion }),
        viewer: createSessionOwnerViewerFixture(session) };
    }), nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } });
    const screen = await renderScreen(<InlinePickerHost />);
    const signal = new AbortController();
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: true, signal: signal.signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:here-1')).not.toBeNull());
    expect(screen.findByTestId('second-opinion.reviewer:here-2')).not.toBeNull();
    for (const id of offline) expect(screen.findByTestId(`second-opinion.reviewer:${id}`)).toBeNull();
    await screen.pressByTestIdAsync('second-opinion.reviewers-more');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:away-1')).not.toBeNull());
    await act(async () => signal.abort());
    await expect(result).resolves.toBeNull();
    await screen.unmount();
  });
  it('demands only the highlighted existing Session through the real picker host', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['first-bot', 'second-bot']);
    await publishMachineInventoryForTest(accountLifetime.scope, [createMachineFixture({ id: 'sleeping', active: false, activeAt: 0 })]);
    const sessions = ['first-bot', 'second-bot'].map(id => {
      const session = createSessionFixture({ id, serverId: home, encryptionMode: 'plain',
        metadata: { machineId: 'sleeping', path: '/work', host: 'laptop', flavor: 'codex',
          summary: { text: `Display ${id}`, updatedAt: 1 } }, access: createSessionAccessFixture('owner') });
      const response = createPlainSessionByIdResponseFixture(session);
      const record = createPlainSessionWithDisplayRecordFixture({
        id, metadata: session.metadata, metadataVersion: session.metadataVersion,
      });
      boundary.http.answer(home, `/v2/sessions/${id}`, { body: {
        session: { ...response.session, displayProjectionV1: record.displayProjectionV1 },
      } });
      return { ...record, viewer: createSessionOwnerViewerFixture(session) };
    });
    boundary.http.answer(home, '/v2/sessions/query', { body: {
      sessions, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    } });
    const reads = () => boundary.http.requests.filter(request => /^\/v2\/sessions\/(first-bot|second-bot)$/.test(request.path.split('?')[0]!));
    const screen = await renderScreen(<InlinePickerHost />);
    const signal = new AbortController();
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: true, signal: signal.signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:first-bot')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:second-bot')).not.toBeNull());
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain('Display first-bot');
      expect(screen.getTextContent()).toContain('Display second-bot');
    });
    // The list carries its display projection; readiness is a fresh read.
    const displayReads = reads().length;
    const row = screen.findAllByTestId('second-opinion.reviewer:first-bot').find(node => typeof node.props.onHoverIn === 'function');
    if (!row) throw new Error('Expected the real participant option hover boundary');
    await act(async () => row.props.onHoverIn());
    await vi.waitFor(() => expect(reads().slice(displayReads).map(request => request.path.split('?')[0])).toEqual(['/v2/sessions/first-bot']));
    expect(screen.getTextContent()).toContain((await import('@/text')).t('session.collaboration.readiness.cause.machineOffline'));
    await act(async () => signal.abort());
    await expect(result).resolves.toBeNull();
    expect(reads().slice(displayReads).some(request => request.path.split('?')[0]?.endsWith('/second-bot'))).toBe(false);
    await screen.unmount();
  });
  it('says a Session read failed in the real picker and recovers the choices from its Retry', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['recovered-bot']);
    boundary.failQueries(home, 'all');
    const screen = await renderScreen(<InlinePickerHost />);
    const signal = new AbortController();
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: true, signal: signal.signal }); });
    const { t } = await import('@/text');
    await vi.waitFor(() => expect(screen.findByTestId('discussion-invite-sessions-retry')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('workflows.conversation.sessionsFailed'));
    expect(screen.findByTestId('discussion-invite-sessions-more')).toBeNull();
    boundary.failQueries(home, null);
    await screen.pressByTestIdAsync('discussion-invite-sessions-retry');
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:recovered-bot')).not.toBeNull());
    expect(screen.findByTestId('discussion-invite-sessions-retry')).toBeNull();
    await act(async () => signal.abort());
    await expect(result).resolves.toBeNull();
    await screen.unmount();
  });
  it('confirms an already configured model without a selected Session option id', async () => {
    const accountLifetime = await captureHome();
    const selected = ExecutableParticipantSelectionV1Schema.parse({ kind: 'model', launch: {
      executionTarget: { serverId: accountLifetime.scope.serverId, machineId: 'model-machine' },
      directory: { kind: 'path', path: '/work' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    } });
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, selected, multiple: true, signal: new AbortController().signal }); });
    expect(screen.findByTestId('executable-participant-picker-done')?.props.disabled).toBe(false);
    await act(async () => screen.pressByTestId('executable-participant-picker-done'));
    await expect(result).resolves.toEqual([selected]);
    await screen.unmount();
  });

  it('returns the selected captured-Home Session immediately without a separate confirmation', async () => {
    const accountLifetime = await captureHome();
    boundary.setRows(accountLifetime.scope.serverId, ['review-session']);
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    const presentations = vi.mocked(Modal.show).mock.calls.length;
    await act(async () => { result = openParticipantPicker({ accountLifetime, multiple: false, signal: new AbortController().signal }); });
    // F U3: the host's Browse mounts the same participant body in its current surface.
    expect(vi.mocked(Modal.show).mock.calls).toHaveLength(presentations);
    await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:review-session')).not.toBeNull());
    expect(screen.findByTestId('executable-participant-picker-done')).toBeNull();
    await act(async () => screen.pressByTestId('second-opinion.reviewer:review-session'));
    await expect(result).resolves.toEqual({ kind: 'session', session: { serverId: accountLifetime.scope.serverId, sessionId: 'review-session' } });
    await screen.unmount();
  });

  it('returns a saved Preset with the invoking run\'s Machine and reopens with it chosen', async () => {
    const accountLifetime = await captureHome();
    const serverId = accountLifetime.scope.serverId;
    boundary.setRows(serverId, []);
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'other-host', active: true, activeAt: Date.now() }),
      createMachineFixture({ id: 'run-host', active: true, activeAt: Date.now() })] } });
    const screen = await renderScreen(<InlinePickerHost />);
    let result!: ReturnType<typeof openParticipantPicker>;
    await act(async () => { result = openParticipantPicker({ accountLifetime, machineId: 'run-host', multiple: false, signal: new AbortController().signal }); });
    await vi.waitFor(() => expect(screen.findByTestId('start-as-row:preset:builtin:work')).not.toBeNull());
    await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
    const chosen = await result;
    expect(AuthoredExecutableParticipantSelectionV1Schema.parse(chosen)).toEqual({ kind: 'agent',
      choice: { kind: 'preset', presetId: 'builtin:work', presetName: expect.any(String) },
      placement: { executionTarget: { serverId, machineId: 'run-host' }, directory: { kind: 'managed' } } });
    await act(async () => { result = openParticipantPicker({ accountLifetime, machineId: 'run-host', multiple: true, selected: [chosen as never], signal: new AbortController().signal }); });
    const saved = () => screen.findAllByType(ListOptionPressable).find(node => node.props.testID === 'start-as-row:preset:builtin:work');
    await vi.waitFor(() => expect(saved()?.props.accessibilityState?.checked).toBe(true));
    await screen.pressByTestIdAsync('executable-participant-picker-back');
    await expect(result).resolves.toBeNull();
    await screen.unmount();
  });

  it('invites a person from the window\'s list, says when that failed, and keeps who has access one step away', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    const viewer = accountLifetime.scope.accountId;
    boundary.setRows(home, []);
    const person = (id: string, firstName: string) => ({ id, firstName, lastName: null, avatar: null, username: id, bio: null, status: 'none', publicKey: null });
    boundary.http.answer(home, '/v1/user/search', { body: { users: [person('jonas', 'Jonas'), person('sam', 'Sam')], nextCursor: null } });
    const grant = (accountId: string, name: string) => ({ principal: { kind: 'account' as const, accountId }, accessLevel: 'edit' as const,
      createdByAccountId: viewer, createdAt: 1, display: { name }, readiness: { readyCount: 1, pendingCount: 0,
        unavailableCounts: { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 } } });
    const base = { discussionId: 'discussion', ownerAccountId: viewer, access: 'owner' as const };
    const roster = DiscussionParticipantsListResponseV1Schema.parse({ ...base, grants: [grant('sam', 'Sam')], participants: [] });
    const noEffect = async () => undefined;
    // Only the access request is observed; the roster's other management inputs are inert here.
    const management: DiscussionParticipantManagement = { roster, status: 'ready', errorCode: null, operation: { kind: 'idle' },
      accountLifetime, ensureRoster: async () => roster, watchRoster: () => () => undefined,
      modelParticipants: [], ownerLeave: { kind: 'closed' }, canRetry: true, refresh: noEffect, inviteExecutable: noEffect,
      setPolicy: noEffect, remove: noEffect, sessionAddress: () => null, requestLeave: noEffect,
      transferAndLeave: noEffect, archiveInsteadOfLeave: noEffect, cancelLeave: () => true, retry: noEffect };
    const grantsPath = '/v1/discussions/discussion/access/grants';
    boundary.http.answer(home, grantsPath, { status: 503, body: {} });
    const screen = await renderScreen(<DiscussionInviteButton scope={accountLifetime.scope} accountLifetime={accountLifetime}
      discussionId="discussion" discussionTitle="Release review" roster={roster} management={management} />);
    await screen.pressByTestIdAsync('session-discussion-invite');
    const option = (id: string) => screen.findAllByType(ListOptionPressable).find(node => node.props.testID === `discussion-invite-person-${id}`);
    await vi.waitFor(() => expect(option('jonas')).toBeDefined());
    // Who can read it already isn't offered again.
    expect(option('sam')).toBeUndefined();
    await act(async () => option('jonas')!.props.onPress());
    await vi.waitFor(() => expect(screen.findByTestId('discussion-invite-failed:account:jonas')).not.toBeNull());
    await vi.waitFor(() => expect(option('jonas')!.props.accessibilityState?.checked).toBe(false));
    boundary.http.answer(home, grantsPath, { body: { ...base, grants: [grant('sam', 'Sam'), grant('jonas', 'Jonas')], changed: true } });
    await act(async () => option('jonas')!.props.onPress());
    await vi.waitFor(() => expect(option('jonas')!.props.accessibilityState?.checked).toBe(true));
    expect(screen.findByTestId('discussion-invite-failed:account:jonas')).toBeNull();
    // A second press takes the invitation back.
    boundary.http.answer(home, `DELETE ${grantsPath}`, { body: { ...base, grants: [grant('sam', 'Sam')], changed: true } });
    // It counts once the invitation itself has gone through.
    await vi.waitFor(async () => {
      if (option('jonas')!.props.accessibilityState?.checked) await act(async () => option('jonas')!.props.onPress());
      expect(option('jonas')!.props.accessibilityState?.checked).toBe(false);
    });
    // One step further stands who has access, with what the share sheet can do; Back returns to the list.
    await screen.pressByTestIdAsync('discussion-invite-access');
    await vi.waitFor(() => expect(screen.findByTestId('discussion-invite-list')).toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam'));
    await screen.pressByTestIdAsync('discussion-sheet-back');
    await vi.waitFor(() => expect(screen.findByTestId('discussion-invite-list')).not.toBeNull());
    await screen.unmount();
  });

  it('reads the people of an invitation again from the Retry under their heading', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, []);
    boundary.http.answer(home, '/v1/user/search', { status: 503, body: {} });
    function Host() {
      return <DiscussionInviteButton scope={accountLifetime.scope} accountLifetime={accountLifetime}
        draft={{ participants: [], onChange: () => undefined, accounts: new Map(), agents: useDraftDiscussionAgents(accountLifetime.scope, 'people') }} />;
    }
    const screen = await renderScreen(<Host />);
    await screen.pressByTestIdAsync('session-discussion-invite');
    const error = 'contextual-start-who:section:people:error';
    await vi.waitFor(() => expect(screen.findByTestId(error)).not.toBeNull());
    boundary.http.answer(home, '/v1/user/search', { body: { users: [{ id: 'jonas', firstName: 'Jonas', lastName: null, avatar: null,
      username: 'jonas', bio: null, status: 'none', publicKey: null }], nextCursor: null } });
    await screen.pressByTestIdAsync(`${error}:retry`);
    await vi.waitFor(() => expect(screen.findAllByType(ListOptionPressable)
      .some(node => node.props.testID === 'discussion-invite-person-jonas')).toBe(true));
    expect(screen.findByTestId(error)).toBeNull();
    await screen.unmount();
  });

  it('chooses who a new Discussion starts with from the shared agent tiles', async () => {
    const accountLifetime = await captureHome();
    boundary.setRows(accountLifetime.scope.serverId, ['draft-peer']);
    storage.setState({ machineListByServerId: { [accountLifetime.scope.serverId]: [createMachineFixture({ id: 'draft-host', active: true, activeAt: Date.now() })] } });
    let invited: readonly DiscussionInitialParticipantV1[] = [];
    let newAgents: readonly unknown[] = [];
    function Host() {
      const [participants, setParticipants] = React.useState(invited);
      invited = participants;
      const agents = useDraftDiscussionAgents(accountLifetime.scope, 'tiles');
      newAgents = agents.agents.map(agent => agent.selection);
      return <DiscussionInviteButton scope={accountLifetime.scope} accountLifetime={accountLifetime}
        draft={{ participants, onChange: setParticipants, accounts: new Map(), agents }} />;
    }
    const screen = await renderScreen(<Host />);
    await screen.pressByTestIdAsync('session-discussion-invite');
    // The new Discussion's Invite chooses through the one shared Who picker, not a list of its own.
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-who')).not.toBeNull());
    const peer = () => screen.findAllByType(ListOptionPressable).find(node => node.props.testID === 'second-opinion.reviewer:draft-peer');
    await vi.waitFor(() => expect(peer()).toBeDefined());
    await act(async () => peer()!.props.onPress());
    expect(invited).toEqual([{ kind: 'session', sessionId: 'draft-peer' }]);
    await vi.waitFor(() => expect(peer()!.props.accessibilityState?.checked).toBe(true));
    // A saved Preset is chosen here too: remembered for after the create, and taken back by choosing it again.
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    // Adding an agent stands apart from the people and agents there are.
    expect(screen.findByTestId('contextual-start-who:section:who:commands:header:group-separator')).not.toBeNull();
    await screen.pressByTestIdAsync('contextual-start-who-filter:preset');
    await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
    // Chosen, it stands in the whole list too.
    await screen.pressByTestIdAsync('contextual-start-who-filter:all');
    expect(newAgents).toEqual([expect.objectContaining({ kind: 'agent', choice: expect.objectContaining({ kind: 'preset', presetId: 'builtin:work' }) })]);
    expect(invited).toEqual([{ kind: 'session', sessionId: 'draft-peer' }]);
    await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
    expect(newAgents).toEqual([]);
    await screen.unmount();
  });

  it('adds an agent from the shared agent tiles in a Discussion\'s Agents tab', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, ['tab-peer']);
    const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion',
      ownerAccountId: accountLifetime.scope.accountId, access: 'owner', grants: [], participants: [] });
    const noEffect = async () => undefined;
    const inviteExecutable = vi.fn<DiscussionParticipantManagement['inviteExecutable']>(noEffect);
    // Only the invitation boundary is observed; the roster's other management inputs are inert here.
    const management: DiscussionParticipantManagement = { roster, status: 'ready', errorCode: null, operation: { kind: 'idle' },
      accountLifetime, ensureRoster: async () => roster, watchRoster: () => () => undefined,
      modelParticipants: [], ownerLeave: { kind: 'closed' }, canRetry: true, refresh: noEffect, inviteExecutable,
      setPolicy: noEffect, remove: noEffect, sessionAddress: () => null, requestLeave: noEffect,
      transferAndLeave: noEffect, archiveInsteadOfLeave: noEffect, cancelLeave: () => true, retry: noEffect };
    storage.setState({ machineListByServerId: { [home]: [createMachineFixture({ id: 'tab-host', active: true, activeAt: Date.now() })] } });
    const screen = await renderScreen(<DiscussionAgentsPanel accountLifetime={accountLifetime} serverId={home}
      roster={roster} management={management} canManage />);
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-who')).not.toBeNull());
    // The tab's own title already says Agents, and Add an agent is offered once, as the list's last row.
    const { t } = await import('@/text');
    const agentsHeading = t('session.collaboration.discussion.participants.agentsGroup');
    expect(screen.findAll(node => typeof node.type === 'string' && node.props.children === agentsHeading)).toHaveLength(0);
    // The note the group's heading carried still says how each agent works.
    const agentsNote = t('session.collaboration.discussion.participants.agentsNote');
    expect(screen.findAll(node => typeof node.type === 'string' && node.props.children === agentsNote)).toHaveLength(1);
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
    expect(screen.findByTestId('contextual-start-add-agent-button')).toBeNull();
    const peer = () => screen.findAllByType(ListOptionPressable).find(node => node.props.testID === 'second-opinion.reviewer:tab-peer');
    await vi.waitFor(() => expect(peer()).toBeDefined());
    await act(async () => peer()!.props.onPress());
    expect(inviteExecutable.mock.calls[0]?.[0]).toEqual({ kind: 'session', session: { serverId: home, sessionId: 'tab-peer' } });
    // A saved Preset joins as a new agent on the Machine an added agent would use.
    await screen.pressByTestIdAsync('start-as-row:preset:builtin:work');
    expect(inviteExecutable.mock.calls[1]?.[0]).toMatchObject({ kind: 'agent', choice: { kind: 'preset', presetId: 'builtin:work' },
      placement: { executionTarget: { serverId: home, machineId: 'tab-host' } } });
    await screen.unmount();
  });

  it('leads the Agents tab with the roster note only when the roster has an Agents group', async () => {
    const accountLifetime = await captureHome();
    const home = accountLifetime.scope.serverId;
    boundary.setRows(home, []);
    // Only a model started here: the roster projects a Started here group and no Agents group to carry the note.
    const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion',
      ownerAccountId: accountLifetime.scope.accountId, access: 'owner', grants: [], participants: [{
        participant: { kind: 'model', participantSlotId: 'slot-started' },
        launch: { executionTarget: { serverId: home, machineId: 'tab-host' }, directory: { kind: 'path', path: '/work' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 }] });
    const noEffect = async () => undefined;
    const management: DiscussionParticipantManagement = { roster, status: 'ready', errorCode: null, operation: { kind: 'idle' },
      accountLifetime, ensureRoster: async () => roster, watchRoster: () => () => undefined,
      modelParticipants: [], ownerLeave: { kind: 'closed' }, canRetry: true, refresh: noEffect, inviteExecutable: vi.fn(noEffect),
      setPolicy: noEffect, remove: noEffect, sessionAddress: () => null, requestLeave: noEffect,
      transferAndLeave: noEffect, archiveInsteadOfLeave: noEffect, cancelLeave: () => true, retry: noEffect };
    storage.setState({ machineListByServerId: { [home]: [createMachineFixture({ id: 'tab-host', active: true, activeAt: Date.now() })] } });
    // A reader's view: the roster alone decides which groups (and so which note) the tab draws.
    const screen = await renderScreen(<DiscussionAgentsPanel accountLifetime={accountLifetime} serverId={home}
      roster={roster} management={management} canManage={false} />);
    await vi.waitFor(() => expect(screen.findByTestId('discussion-agents-list')).not.toBeNull());
    const { t } = await import('@/text');
    const agentsNote = t('session.collaboration.discussion.participants.agentsNote');
    expect(screen.findAll(node => typeof node.type === 'string' && node.props.children === agentsNote)).toHaveLength(0);
    await screen.unmount();
  });
});
