import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';

import type { Command } from './types';
import { buildCommandPaletteCommands } from './buildCommandPaletteCommands';

const createSessionActionDraftSpy = vi.fn();
let mockedState: any = null;
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    storage: {
    getState: () => mockedState,
  },
});
});

function commandTitles(cmds: readonly Command[]): string[] {
  return cmds.map((c) => c.title);
}

function buildSettingsWithExecutionRunsEnabled() {
  return {
    experiments: true,
    featureToggles: {
      'execution.runs': true,
    },
  };
}

describe('buildCommandPaletteCommands', () => {
  it('delegates the new-session command to the caller-owned ordinary-entry callback', async () => {
    const push = vi.fn();
    const openNewSession = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const commands = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push,
        openNewSession,
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    await commands.find((command) => command.id === 'new-session')?.action();

    expect(openNewSession).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalledWith('/new');
  });

  it('includes ActionSpec-derived commands when enabled (execution runs + voice)', async () => {
    const pushes: string[] = [];
    const executorCalls: Array<{ actionId: string }> = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: true, memorySearchEnabled: false },
      nav: {
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: {
        logout: async () => {},
      },
      actions: {
        execute: async (actionId) => {
          executorCalls.push({ actionId });
          return { ok: true, result: {} };
        },
      },
      alert: async () => {},
    });

    expect(commandTitles(cmds)).toEqual(
      expect.arrayContaining([
        'Start review run',
        'Start plan run',
        'Start delegation run',
        'Open session runs',
        'Reset voice agent',
      ]),
    );

    const reset = cmds.find((c) => c.title === 'Reset voice agent');
    expect(reset).toBeTruthy();
    await reset!.action();
    expect(executorCalls).toEqual([{ actionId: 'ui.voice_global.reset' }]);

    const startReview = cmds.find((c) => c.title === 'Start review run');
    expect(startReview).toBeTruthy();
    await startReview!.action();
    expect(createSessionActionDraftSpy).toHaveBeenCalled();
  });

  it('shows an alert when a session-scoped ActionSpec command is used without an active session', async () => {
    const alerts: Array<{ title: string; message: string }> = [];
    const pushes: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: true, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async (title, message) => {
        alerts.push({ title, message });
      },
    });

    const startReview = cmds.find((c) => c.title === 'Start review run');
    expect(startReview).toBeTruthy();

    await startReview!.action();
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.title).toContain('Session required');
    expect(pushes).toEqual([]);
  });

  it('keeps review engine selection explicit and does not inject coderabbit-specific config into review.start drafts', async () => {
    createSessionActionDraftSpy.mockClear();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': { id: 'session-1', metadata: { agent: 'coderabbit', name: 'x' } },
      },
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const startReview = cmds.find((c) => c.title === 'Start review run');
    expect(startReview).toBeTruthy();

    await startReview!.action();
    expect(createSessionActionDraftSpy).toHaveBeenCalledTimes(1);

    const call = createSessionActionDraftSpy.mock.calls[0] ?? [];
    const created = call[1] as any;
    expect(created?.actionId).toBe('review.start');
    expect(created?.input?.engineIds).toBeUndefined();
    expect(created?.input?.engines).toBeUndefined();
  });

  it('uses UI-normalized permission defaults for execution-run drafts', async () => {
    createSessionActionDraftSpy.mockClear();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': { id: 'session-1', metadata: { agent: 'codex', name: 'x' } },
      },
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const expectations: Array<Readonly<{ title: string; actionId: string; permissionMode: string }>> = [
      { title: 'Start review run', actionId: 'review.start', permissionMode: 'read_only' },
      { title: 'Start plan run', actionId: 'subagents.plan.start', permissionMode: 'read_only' },
      { title: 'Start delegation run', actionId: 'subagents.delegate.start', permissionMode: 'workspace_write' },
    ];

    for (const expected of expectations) {
      createSessionActionDraftSpy.mockClear();
      const command = cmds.find((entry) => entry.title === expected.title);
      expect(command).toBeTruthy();
      await command!.action();

      expect(createSessionActionDraftSpy).toHaveBeenCalledTimes(1);
      const call = createSessionActionDraftSpy.mock.calls[0] ?? [];
      const created = call[1] as any;
      expect(created?.actionId).toBe(expected.actionId);
      expect(created?.input?.permissionMode).toBe(expected.permissionMode);
    }
  });

  it('preserves configured ACP backend targets for plan run drafts', async () => {
    createSessionActionDraftSpy.mockClear();
    mockedState = {
      createSessionActionDraft: createSessionActionDraftSpy,
      settings: {
        ...buildSettingsWithExecutionRunsEnabled(),
        backendEnabledByTargetKey: {
          'agent:claude': true,
        },
      },
    };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': {
          id: 'session-1',
          metadata: {
            flavor: 'customAcp',
            acpConfiguredBackendV1: {
              v: 1,
              updatedAt: 1,
              backendId: 'review-bot',
              title: 'Review Bot',
            },
          },
        },
      },
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const startPlan = cmds.find((c) => c.title === 'Start plan run');
    expect(startPlan).toBeTruthy();

    await startPlan!.action();
    const call = createSessionActionDraftSpy.mock.calls[0] ?? [];
    const created = call[1] as any;
    expect(created?.actionId).toBe('subagents.plan.start');
    expect(created?.input?.backendTargetKeys).toEqual(['acpBackend:review-bot']);
  });

  it('omits command_palette actions when disabled for that placement', async () => {
    mockedState = {
      createSessionActionDraft: createSessionActionDraftSpy,
      settings: {
        actionsSettingsV1: {
          v: 1,
          actions: {
            'review.start': { disabledPlacements: ['command_palette'] },
          },
        },
      },
    };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(commandTitles(cmds)).not.toEqual(expect.arrayContaining(['Start review run']));
  });

  it('includes a memory search navigation command when enabled', async () => {
    const pushes: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, memorySearchEnabled: true },
      nav: {
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const cmd = cmds.find((c) => c.id === 'memory-search');
    expect(cmd).toBeTruthy();
    await cmd!.action();
    expect(pushes).toEqual(['/search']);
  });

  it('uses registry-derived shortcut labels and omits stale display-only labels', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, memorySearchEnabled: false },
      shortcutLabels: {
        'commandPalette.open': 'Cmd+K',
        'session.new': 'Cmd+Shift+N',
      },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.find((command) => command.id === 'new-session')?.shortcut).toBe('Cmd+Shift+N');
    expect(cmds.find((command) => command.id === 'settings')?.shortcut).toBeUndefined();
    expect(cmds.some((command) => command.shortcut === '⌘N' || command.shortcut === '⌘,')).toBe(false);
  });

  it('omits the memory search navigation command when disabled', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.some((c) => c.id === 'memory-search')).toBe(false);
  });

  it('navigates to the terminal QR scanner from the connect terminal command', async () => {
    const pushes: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, memorySearchEnabled: false },
      nav: {
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const cmd = cmds.find((c) => c.id === 'connect');
    expect(cmd).toBeTruthy();
    await cmd!.action();
    expect(pushes).toEqual(['/scan/terminal']);
  });

  it('registers pet commands when the companion feature is enabled', async () => {
    const pushes: string[] = [];
    const wake = vi.fn();
    const tuck = vi.fn();
    const resetPosition = vi.fn();
    const refreshCodexPets = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: {
        executionRunsEnabled: false,
        voiceEnabled: false,
        memorySearchEnabled: false,
        petsCompanionEnabled: true,
      },
      petControls: {
        surface: 'desktopOverlay',
        wake,
        tuck,
        resetPosition,
        refreshCodexPets,
      },
      nav: {
        push: (path: string) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.map((command) => command.id)).toEqual(expect.arrayContaining([
      'pet-wake',
      'pet-tuck',
      'pet-reset-position',
      'ui.pet.choose',
      'pet-refresh-codex',
    ]));
    expect(cmds.some((command) => command.id === 'pet-choose')).toBe(false);

    await cmds.find((command) => command.id === 'pet-wake')!.action();
    await cmds.find((command) => command.id === 'pet-tuck')!.action();
    await cmds.find((command) => command.id === 'pet-reset-position')!.action();
    await cmds.find((command) => command.id === 'pet-refresh-codex')!.action();
    await cmds.find((command) => command.id === 'ui.pet.choose')!.action();

    expect(wake).toHaveBeenCalledTimes(1);
    expect(tuck).toHaveBeenCalledTimes(1);
    expect(resetPosition).toHaveBeenCalledTimes(1);
    expect(refreshCodexPets).toHaveBeenCalledTimes(1);
    expect(pushes).toEqual(['/settings/pets']);
  });

  it('omits surface pet controls when only the settings chooser is available', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: {
        executionRunsEnabled: false,
        voiceEnabled: false,
        memorySearchEnabled: false,
        petsCompanionEnabled: true,
      },
      petControls: {
        surface: 'none',
        wake: vi.fn(),
        tuck: vi.fn(),
        refreshCodexPets: vi.fn(),
      },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.some((command) => command.id === 'ui.pet.choose')).toBe(true);
    expect(cmds.some((command) => command.id === 'pet-choose')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-wake')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-tuck')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-reset-position')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-refresh-codex')).toBe(false);
  });

  it('keeps pet commands available when the companion feature decision is unavailable', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: {
        executionRunsEnabled: false,
        voiceEnabled: false,
        memorySearchEnabled: false,
        petsCompanionEnabled: false,
      },
      petControls: {
        surface: 'desktopOverlay',
        wake: vi.fn(),
        tuck: vi.fn(),
        resetPosition: vi.fn(),
        refreshCodexPets: vi.fn(),
      },
      nav: {
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      auth: { logout: async () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.some((command) => command.id === 'pet-wake')).toBe(true);
    expect(cmds.some((command) => command.id === 'pet-tuck')).toBe(true);
    expect(cmds.some((command) => command.id === 'ui.pet.choose')).toBe(true);
  });
});
