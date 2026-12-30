import { it, expect, vi } from 'vitest';
import { getPreferredLanguage, getTranslationValue, preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { buildCommandPaletteCommands } from './buildCommandPaletteCommands';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { registerFocusedSessionActionTargets } from '@/components/sessions/actions/focusedSessionActionTargets';
import { executeSessionTriage } from '@/components/sessions/actions/sessionTriage';
let mockedState: unknown = { settings: {} };
vi.mock('@/sync/domains/state/storage', async () => {
  const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
  return createStorageModuleStub({ storage: { getState: () => mockedState } });
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ spies: { show: vi.fn(() => 'action-input') } }).module;
});

it('labels the contextual Session and opens its editable target form without running it', async () => {
  const { Modal } = await import('@/modal');
  vi.mocked(Modal.show).mockClear();
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: { s1: createSessionFixture({ id: 's1', metadata: { path: '/repo', host: 'test.local', name: 'Session A' } }) },
    isDev: false, activeSessionId: 's1', features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {} });
  const command = commands.find(command => command.id === 'action:session.open')!;
  expect(command.subtitle).toContain('Session A');
  expect(command.shortcutCommandId).toBe('action:session.open');
  expect(command.chooseTarget).toBeTypeOf('function');
  await command.chooseTarget!();
  expect(execute).not.toHaveBeenCalled();
  const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
  const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
  form.replaceInput({ ...form.getInput(), sessionId: 's2' });
  await form.submit();
  expect(execute).toHaveBeenCalledWith('session.open', expect.objectContaining({ sessionId: 's2' }), expect.anything());
});
// Owner decision 1127: catalog placements, rather than a hand-picked switch, own palette discovery.
it('runs a configured UI Action outside palette placements through the same catalog owner', async () => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const params = { sessionsById: { s1: createSessionFixture({ id: 's1' }) }, isDev: false,
    activeSessionId: 's1', features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {} };
  expect(buildCommandPaletteCommands(params).some(command => command.id === 'action:session.stop')).toBe(false);
  const command = buildCommandPaletteCommands({ ...params, keyboardCommandId: 'action:session.stop' })
    .find(command => command.id === 'action:session.stop');
  expect(command).toBeDefined();
  await command!.action();
  expect(execute).toHaveBeenCalledWith('session.stop', expect.objectContaining({ sessionId: 's1' }), expect.anything());
});

it('lists generic catalog Actions once and executes complete input through the UI executor', async () => {
  mockedState = { settings: { experiments: true, featureToggles: { 'execution.runs': true } } };
  const execute = vi.fn(async () => ({ ok: true, result: {} }));
  const commands = buildCommandPaletteCommands({
    sessionsById: {}, isDev: false, activeSessionId: null,
    features: { executionRunsEnabled: true, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute }, alert: () => {},
  });
  const next = commands.find(command => command.id === 'action:session.pending.next');
  expect(next).toBeDefined();
  expect(next!.shortcutCommandId).toBe('session.pending.next');
  await next!.action();
  expect(execute).toHaveBeenCalledWith('session.pending.next', {}, { defaultSessionId: null, surface: 'ui' });
  expect(commands.filter(command => command.actionSpecId === 'review.start')).toHaveLength(1);
  expect(commands.some(command => command.actionSpecId === 'ui.voice_global.reset')).toBe(false);
});

it('opens incomplete generic Actions in the existing form and dispatches its submitted input', async () => {
  const { Modal } = await import('@/modal');
  mockedState = { settings: { experiments: true, featureToggles: { 'execution.runs': true } } };
  const execute = vi.fn(async () => ({ ok: true, result: {} }));
  const commands = buildCommandPaletteCommands({
    sessionsById: { s1: { id: 's1', serverId: 'server-a', metadata: { machineId: 'm1', path: '/repo' } } },
    isDev: false, activeSessionId: null,
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute }, alert: () => {},
  });
  const fork = commands.find(command => command.id === 'action:session.open');
  expect(fork).toBeDefined();
  await fork!.action();
  expect(execute).not.toHaveBeenCalled();
  const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
  expect(shown).toBeDefined();
  const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
  expect(form.getInput()).not.toHaveProperty('sessionId');
  form.replaceInput({ ...form.getInput(), sessionId: 's1' });
  await form.submit();
  expect(execute).toHaveBeenCalledWith('session.open', expect.objectContaining({ sessionId: 's1' }), { defaultSessionId: null, surface: 'ui' });
});

it('uses one catalog form for selected Sessions and binds the submitted choice per target Home', async () => {
  const { Modal } = await import('@/modal');
  vi.mocked(Modal.show).mockClear();
  const targets = ['one', 'two'].map((id, index) => createSessionActionTarget({
    session: createSessionFixture({ id, serverId: `home-${index}` }), serverId: `home-${index}`,
  }));
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: 'ambient',
    sessionActionTargets: targets, features: { executionRunsEnabled: true, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === 'action:review.walkthrough')!.action();
  expect(Modal.show).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
  const shown = vi.mocked(Modal.show).mock.calls[0]![0] as unknown as {
    props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm }; onRequestClose(): void;
  };
  shown.props.form.replaceInput({ ...shown.props.form.getInput(), runId: 'review-run', comparisonId: 'comparison' });
  await shown.props.form.submit();
  expect(execute.mock.calls).toEqual([
    ['review.walkthrough', { sessionId: 'one', runId: 'review-run', comparisonId: 'comparison' }, { defaultSessionId: 'one', serverId: 'home-0', surface: 'ui' }],
    ['review.walkthrough', { sessionId: 'two', runId: 'review-run', comparisonId: 'comparison' }, { defaultSessionId: 'two', serverId: 'home-1', surface: 'ui' }],
  ]);
  execute.mockClear();
  vi.mocked(Modal.show).mockClear();
  await commands.find(command => command.id === 'action:review.walkthrough')!.action();
  const canceled = vi.mocked(Modal.show).mock.calls[0]![0] as unknown as { onRequestClose(): void };
  canceled.onRequestClose();
  expect(execute).not.toHaveBeenCalled();
});

it('offers Review narration for the owner Home when selected Sessions have the same id', async () => {
  const { Modal } = await import('@/modal');
  vi.mocked(Modal.show).mockClear();
  const targets = ['shared-home', 'owner-home'].map(serverId => createSessionActionTarget({
    session: createSessionFixture({ id: 'same-id', serverId }),
    serverId,
  }));
  const editor = { ...targets[0]!, isOwnedByCurrentUser: false };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const params = { sessionsById: {}, isDev: false, activeSessionId: 'same-id', activeSessionServerId: 'shared-home',
    features: { executionRunsEnabled: true, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  };
  const findWalkthrough = (sessionActionTargets: typeof targets) => buildCommandPaletteCommands({ ...params, sessionActionTargets })
    .find(command => command.id === 'action:review.walkthrough');
  expect(findWalkthrough([editor])).toBeUndefined();
  await findWalkthrough([editor, targets[1]!])!.action();
  const shown = vi.mocked(Modal.show).mock.calls[0]![0] as unknown as {
    props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm };
  };
  shown.props.form.replaceInput({ ...shown.props.form.getInput(), runId: 'review-run', comparisonId: 'comparison' });
  await shown.props.form.submit();
  expect(execute.mock.calls).toEqual([
    ['review.walkthrough', { sessionId: 'same-id', runId: 'review-run', comparisonId: 'comparison' },
      { defaultSessionId: 'same-id', serverId: 'owner-home', surface: 'ui' }],
  ]);
});

it('waits for the selected Session menu owner before offering its run launcher', () => {
  mockedState = { settings: {} };
  const target = createSessionActionTarget({ session: createSessionFixture({ id: 'selected', serverId: 'home' }), serverId: 'home' });
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: 'ambient',
    sessionActionTargets: [target], sessionCommands: [],
    features: { executionRunsEnabled: true, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
  });
  expect(commands.some(command => command.id === 'action:review.start')).toBe(false);
});

it('labels only the Voice preset that the derived shortcut actually invokes', () => {
  mockedState = { settings: {} };
  const commands = buildCommandPaletteCommands({
    sessionsById: {}, isDev: false, activeSessionId: null,
    features: { executionRunsEnabled: false, voiceEnabled: true },
    shortcutLabels: { 'action:ui.voice_global.set_muted': 'Ctrl+Shift+M' },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
  });
  const presets = commands.filter(command => command.actionSpecId === 'ui.voice_global.set_muted');
  expect(presets).toHaveLength(2);
  expect(presets.map(command => command.shortcut)).toEqual(['Ctrl+Shift+M', undefined]);
});

it('lists End without Start when only an admitted Voice attempt can be controlled', () => {
  mockedState = { settings: {} };
  const features = { executionRunsEnabled: false, voiceEnabled: false, voiceEndOnly: true };
  const commands = buildCommandPaletteCommands({
    sessionsById: {}, isDev: false, activeSessionId: null, features,
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
  });
  expect(commands.filter(command => command.actionSpecId?.startsWith('ui.voice_global.'))
    .map(command => command.actionSpecId)).toEqual(['ui.voice_global.end']);
});

it('lists available list and Inbox triage commands through their existing keyboard owners', async () => {
  mockedState = { settings: {} };
  const invoked: string[] = [];
  const available = new Set(['sessions.triage.settle', 'inbox.item.snooze']);
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    features: { executionRunsEnabled: false, voiceEnabled: false },
    keyboardCommands: { isAvailable: id => available.has(id), execute: id => { invoked.push(id); return true; } },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
  });
  expect(commands.some(command => command.id === 'sessions.triage.settle')).toBe(true);
  expect(commands.some(command => command.id === 'sessions.triage.archive')).toBe(false);
  await commands.find(command => command.id === 'inbox.item.snooze')!.action();
  expect(invoked).toEqual(['inbox.item.snooze']);
});

it('retains the admitted highlighted Session triage after palette focus and close change keyboard handlers', async () => {
  mockedState = { settings: {} };
  const target = createSessionActionTarget({ session: createSessionFixture({ id: 'highlighted', serverId: 'highlighted-home' }), serverId: 'highlighted-home' });
  const applied: string[] = [];
  const source = {
    read: () => [target], setCommandPalettePresented: () => {},
    keyboardCommands: { 'sessions.triage.settle': async () => {
      await executeSessionTriage({ verb: 'settle', targets: [{ sessionId: target.sessionId, serverId: target.serverId, actionTarget: target }],
        execute: async (_action, _input, row) => { applied.push(`${row.serverId}:${row.sessionId}`); return { ok: true, result: {} }; } });
    } },
  };
  const withdraw = registerFocusedSessionActionTargets(source);
  try {
    const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: 'open-session',
      features: { executionRunsEnabled: false, voiceEnabled: false },
      keyboardCommands: { isAvailable: () => false, execute: () => { applied.push('ambient:open-session'); return true; } },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
    });
    const command = commands.find(candidate => candidate.id === 'sessions.triage.settle');
    expect(command).toBeDefined();
    withdraw();
    await command!.action();
    expect(applied).toEqual(['highlighted-home:highlighted', 'highlighted-home:highlighted']);
  } finally { withdraw(); }
});

it('uses the list owner targets for catalog Actions on each selected Session and Home', async () => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true, result: {} }));
  const chosen: string[] = [];
  const chooseTarget = async () => { chosen.push('session-picker'); };
  const targets = ['home-a', 'home-b'].map((serverId, index) => createSessionActionTarget({
    session: createSessionFixture({ id: `selected-${index}`, serverId, metadata: { path: '/repo', host: 'test.local', name: `Selected Session ${index}` } }), serverId,
  }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: 'open-session',
    sessionActionTargets: targets,
    sessionCommands: [{ id: 'session.action:ui.session.rename', title: 'Rename',
      actionSpecId: 'ui.current_context.command.invoke', shortcutCommandId: 'session.action:ui.session.rename', chooseTarget,
      action: async invocation => { if (invocation?.targetMode === 'ask') await chooseTarget(); } }],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute }, alert: () => {},
  });
  expect(commands.some(command => command.id === 'session.action:ui.session.rename')).toBe(true);
  expect(commands.find(command => command.id === 'session.action:ui.session.rename')?.subtitle)
    .toContain('Selected Session 0, Selected Session 1');
  expect(commands.find(command => command.id === 'session.action:ui.session.rename')?.chooseTarget).toBe(chooseTarget);
  expect(commands.find(command => command.id === 'session.action:ui.session.rename')?.shortcutCommandId).toBe('session.action:ui.session.rename');
  await commands.find(command => command.id === 'session.action:ui.session.rename')!.action({ targetMode: 'ask' });
  expect(chosen).toEqual(['session-picker']);
  expect(execute).not.toHaveBeenCalled();
  await commands.find(command => command.id === 'action:session.open')!.action();
  expect(execute.mock.calls).toEqual([
    ['session.open', expect.objectContaining({ sessionId: 'selected-0' }), { defaultSessionId: 'selected-0', surface: 'ui', serverId: 'home-a' }],
    ['session.open', expect.objectContaining({ sessionId: 'selected-1' }), { defaultSessionId: 'selected-1', surface: 'ui', serverId: 'home-b' }],
  ]);
});

it('keeps Run QA beside Start a review and uses the selected Session launcher for each', async () => {
  mockedState = { settings: { experiments: true, featureToggles: { 'execution.runs': true } } };
  const launched: string[] = [];
  const targets = ['one', 'two'].map(id => createSessionActionTarget({ session: createSessionFixture({ id, serverId: 'target-home' }), serverId: 'target-home' }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: 'one', sessionActionTargets: targets,
    sessionCommands: [
      { id: 'session.action:review.start', title: 'Review', action: () => { launched.push(...targets.map(target => target.sessionId)); } },
      { id: 'session.action:review.start:qa', title: 'Run QA', action: () => { launched.push(...targets.map(target => `qa:${target.sessionId}`)); } },
    ],
    features: { executionRunsEnabled: true, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
  });
  const reviewIndex = commands.findIndex(command => command.id === 'action:review.start');
  expect(reviewIndex).toBeGreaterThanOrEqual(0);
  expect(commands[reviewIndex + 1]?.title).toBe('Run QA');
  expect(commands.filter(command => command.title === 'Run QA')).toHaveLength(1);
  await commands[reviewIndex]!.action();
  await commands[reviewIndex + 1]!.action();
  expect(launched).toEqual(['one', 'two', 'qa:one', 'qa:two']);
});


it('binds selected Machines only to Actions accepting Machine contextual defaults', async () => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    selectedActionTargets: [
      { kind: 'machine', id: 'm1', serverId: 'home-a', label: 'First' },
      { kind: 'machine', id: 'm1', serverId: 'home-a', label: 'Mirror' },
      { kind: 'machine', id: 'm2', serverId: 'home-b', label: 'Second' },
    ],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === 'action:memory.search')!.action();
  const { Modal } = await import('@/modal');
  const shown = vi.mocked(Modal.show).mock.calls.at(-1)![0] as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } };
  shown.props.form.replaceInput({ ...shown.props.form.getInput(), query: { v: 1, query: 'selection', scope: { type: 'global' }, mode: 'auto' } });
  await shown.props.form.submit();
  expect(execute.mock.calls).toEqual([
    ['memory.search', expect.objectContaining({ machineId: 'm1' }), { defaultSessionId: null, surface: 'ui', serverId: 'home-a' }],
    ['memory.search', expect.objectContaining({ machineId: 'm2' }), { defaultSessionId: null, surface: 'ui', serverId: 'home-b' }],
  ]);
});

it.each(['discussion.archive', 'discussion.restore'] as const)('runs %s for the selected Discussions in their own Homes', async actionId => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    keyboardCommandId: `action:${actionId}`,
    selectedActionTargets: [
      { kind: 'discussion', id: 'discussion-a', serverId: 'home-a', label: 'First' },
      { kind: 'discussion', id: 'discussion-a', serverId: 'home-a', label: 'Mirror' },
      { kind: 'discussion', id: 'discussion-b', serverId: 'home-b', label: 'Second' },
    ],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === `action:${actionId}`)!.action();
  expect(execute.mock.calls).toEqual([
    [actionId, { discussionId: 'discussion-a' }, { defaultSessionId: null, surface: 'ui', serverId: 'home-a' }],
    [actionId, { discussionId: 'discussion-b' }, { defaultSessionId: null, surface: 'ui', serverId: 'home-b' }],
  ]);
});

it('runs selected document deletion with each document revision instead of a shared draft revision', async () => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    keyboardCommandId: 'action:artifact.delete',
    selectedActionTargets: [
      { kind: 'artifact', id: 'document-a', serverId: 'home-a', label: 'First', artifactRevision: { headerVersion: 1, bodyVersion: 2 } },
      { kind: 'artifact', id: 'document-b', serverId: 'home-b', label: 'Second', artifactRevision: { headerVersion: 3, bodyVersion: 4 } },
    ],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === 'action:artifact.delete')!.action();
  expect(execute.mock.calls).toEqual([
    ['artifact.delete', { artifactId: 'document-a', expectedRevision: { headerVersion: 1, bodyVersion: 2 } },
      { defaultSessionId: null, surface: 'ui', serverId: 'home-a' }],
    ['artifact.delete', { artifactId: 'document-b', expectedRevision: { headerVersion: 3, bodyVersion: 4 } },
      { defaultSessionId: null, surface: 'ui', serverId: 'home-b' }],
  ]);
});


it('lists each saved Workflow command once and omits it when Workflows are disabled', () => {
  mockedState = { settings: {} };
  const saved = { id: 'workflow:saved-review', title: 'Saved review', action: vi.fn() } satisfies import('./types').Command;
  const params = { sessionsById: {}, isDev: false, activeSessionId: null,
    savedWorkflowCommands: [saved],
    features: { executionRunsEnabled: false, voiceEnabled: false, workflowsEnabled: true },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {} };
  expect(buildCommandPaletteCommands(params).filter(command => command.id === saved.id)).toEqual([saved]);
  expect(buildCommandPaletteCommands({ ...params, features: { ...params.features, workflowsEnabled: false } })
    .some(command => command.id === saved.id)).toBe(false);
});

it.each(['discussion.archive', 'discussion.restore'] as const)('runs %s for the selected Discussions in their own Homes', async actionId => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    keyboardCommandId: `action:${actionId}`,
    selectedActionTargets: [
      { kind: 'discussion', id: 'discussion-a', serverId: 'home-a', label: 'First' },
      { kind: 'discussion', id: 'discussion-a', serverId: 'home-a', label: 'Mirror' },
      { kind: 'discussion', id: 'discussion-b', serverId: 'home-b', label: 'Second' },
    ],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === `action:${actionId}`)!.action();
  expect(execute.mock.calls).toEqual([
    [actionId, { discussionId: 'discussion-a' }, { defaultSessionId: null, surface: 'ui', serverId: 'home-a' }],
    [actionId, { discussionId: 'discussion-b' }, { defaultSessionId: null, surface: 'ui', serverId: 'home-b' }],
  ]);
});

it('runs selected document deletion with each document revision instead of a shared draft revision', async () => {
  mockedState = { settings: {} };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
    keyboardCommandId: 'action:artifact.delete',
    selectedActionTargets: [
      { kind: 'artifact', id: 'document-a', serverId: 'home-a', label: 'First', artifactRevision: { headerVersion: 1, bodyVersion: 2 } },
      { kind: 'artifact', id: 'document-b', serverId: 'home-b', label: 'Second', artifactRevision: { headerVersion: 3, bodyVersion: 4 } },
    ],
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} }, actions: { execute }, alert: () => {},
  });
  await commands.find(command => command.id === 'action:artifact.delete')!.action();
  expect(execute.mock.calls).toEqual([
    ['artifact.delete', { artifactId: 'document-a', expectedRevision: { headerVersion: 1, bodyVersion: 2 } },
      { defaultSessionId: null, surface: 'ui', serverId: 'home-a' }],
    ['artifact.delete', { artifactId: 'document-b', expectedRevision: { headerVersion: 3, bodyVersion: 4 } },
      { defaultSessionId: null, surface: 'ui', serverId: 'home-b' }],
  ]);
});

it('lists catalog Actions in the language the person chose', async () => {
  mockedState = { settings: {} };
  const before = getPreferredLanguage();
  await preloadTranslations('de');
  setPreferredLanguageFromSettings('de');
  try {
    const commands = buildCommandPaletteCommands({ sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: vi.fn(async () => ({ ok: true as const, result: {} })) }, alert: () => {} });
    expect(commands.find(command => command.id === 'action:session.pending.next')?.title)
      .toBe(getTranslationValue('actionPresentation.titles.session_pending_next', 'de'));
  } finally { setPreferredLanguageFromSettings(before); }
});
