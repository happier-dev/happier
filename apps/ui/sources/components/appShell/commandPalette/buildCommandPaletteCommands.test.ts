import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import * as React from 'react';
import { t } from '@/text';
import { readFileSync } from 'node:fs';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveKeyboardCommands } from '@/keyboard/commands';
import { isAppDestinationRootPath, resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { buildAppRailEntries, buildAppRailPlacementItems } from '@/components/navigation/shell/appRail/appRailModel';
import * as desktopHost from '@/utils/platform/desktopHost';
import { TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS } from '@/components/sessions/transcript/messageCursor/transcriptMessageCursorStore';
import { collectKeyboardPaletteParity } from '../../../../../../scripts/testing/lib/uiActionParity';
import { renderHook, renderScreen } from '@/dev/testkit';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { storage as machineStorage } from '@/sync/domains/state/storageStore';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { ExecutionRunLauncherDraftSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  PluginProjectedActionV2Schema,
  type PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { VoiceConversationActionResultSchema } from '@happier-dev/protocol/actions/voiceConversationActionFamily';

import type { Command } from './types';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type {
  PluginProjectionAction,
  PluginProjectionEntry,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
  createPluginContributedActionController,
  type PluginContributedActionCurrentSnapshot,
} from '@/components/plugins/actions/pluginContributedActionController';
import { buildCommandPaletteCommands } from './buildCommandPaletteCommands';
import { buildSessionCommands } from './sessionCommands';
import { executeCommandPaletteAction, registerCommandPaletteActionCatalog } from './commandPaletteActionRuntime';
import { buildCommandPaletteSelectionListSections } from './buildCommandPaletteSelectionListSections';
import { filterSelectionListSections } from '@/components/ui/selectionList/filterSelectionListSections';
import { readSessionComposerModelFavorites, registerSessionComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { readActiveFileViewActionOwner, registerFileViewActionOwner, type FileViewActionOwner } from '@/sync/ops/actions/scopeActionFamily';

const createSessionActionDraftSpy = vi.fn();

it('keeps catalog Actions and default keyboard commands discoverable in the real palette', async () => {
    const keyboardCommands = resolveKeyboardCommands();
    const context = await renderHook(useOptionalCurrentUiContextReader, {
        wrapper: ({ children }) => React.createElement(MainAppTabStateProvider, { children:
            React.createElement(AppPaneProvider, { children:
                React.createElement(CurrentUiContextProvider, { children }),
            }),
        }),
    });
    // With no open Session, the real Session command owner contributes target choosers.
    const sessionCommands = buildSessionCommands({
        reader: context.getCurrent(),
        targetCommandIds: keyboardCommands.filter(command => command.id.startsWith('session.action:')).map(command => command.id),
        execute: async () => ({ ok: true, result: {} }),
    });
    await context.unmount();
    const host = vi.spyOn(desktopHost, 'desktopHostKind').mockReturnValue('tauri');
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: true, activeSessionId: 'session-a', activeSessionServerId: 'server-a',
        projectScripts: { open: () => {}, runLast: () => {} },
        sessionModelPicker: { open: () => {} },
        themeCommands: async () => [],
        paneControls: { readColumn: () => ({ present: true, available: true, visible: true }),
            toggleArrangement: () => {}, focusRegion: () => {} },
        fileViewControls: { readActive: () => ({ blame: false, blameAvailable: true }), toggleBlame: () => {} },
        petControls: { surface: 'appShell', wake: () => {}, tuck: () => {}, resetPosition: () => {}, refreshCodexPets: () => {} },
        focusedMessageActions: Object.values(TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS).map(commandId => ({ commandId, run: () => {} })),
        features: { executionRunsEnabled: true, voiceEnabled: true, workflowsEnabled: true, petsCompanionEnabled: true },
        keyboardCommands: { isAvailable: () => true, execute: () => true },
        compactAppDestinations: resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: true, inbox: true, discussions: true, search: true, workflows: true, friends: true, bots: true, botsRoster: true,
        } }),
        onActivateCompactAppDestination: () => {},
        // Distinct labels let the check observe aliases (e.g. new-session -> session.new)
        // through the builder's actual shortcut association, rather than a copied alias map.
        shortcutLabels: Object.fromEntries(keyboardCommands.map(command => [command.id, command.id])),
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {}, openNewWindow: () => {},
            openNewWorkflow: () => {}, openTextInFiles: () => {},
            openReplaceInFiles: () => {}, openFiles: () => {}, openSymbols: () => {}, openHomePairingModal: () => {}, openAskHappier: () => {} },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    host.mockRestore();
    const violations = collectKeyboardPaletteParity(listActionSpecs(), keyboardCommands, [
        ...commands, ...sessionCommands, ...commands.flatMap(command => command.shortcut ? [{ id: command.shortcut }] : []),
    ]);
    if (process.env.KBD_REACH_RECORD) console.log('KBD_PALETTE_VIOLATIONS ' + JSON.stringify(violations));
    const baseline: { palette: typeof violations } = JSON.parse(readFileSync(new URL('../../../../../../scripts/testing/lib/uiKeyboardReachabilityBaseline.json', import.meta.url), 'utf8'));
    expect(violations.filter(finding => !baseline.palette.some(known => known.code === finding.code && known.operation === finding.operation))).toEqual([]);
});
const pluginActionModalAlert = vi.hoisted(() => vi.fn());
let mockedState: any = null;
vi.mock('@/modal', () => ({
  Modal: {
    alert: pluginActionModalAlert,
  },
  useVisibleModalKind: () => null,
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    storage: {
    getState: () => ({ profileScope: { serverId: 'server-a', accountId: 'account-a' }, ...mockedState }),
  },
});
});

/** The two built-in destinations the catalog marks for empty Search, as it projects them. */
const SUGGESTED_BUILTIN_DESTINATIONS = [
  {
    kind: 'builtin', id: 'sessions', title: 'Sessions', icon: 'chats-circle', order: 0,
    placement: { kind: 'rail', region: 'app' }, column: 'sessions', activation: 'navigate',
    routePath: '/', suggested: true, availability: 'available',
  },
  {
    kind: 'builtin', id: 'settings', title: 'Settings', icon: 'gear', order: 1,
    placement: { kind: 'rail', region: 'account' }, column: 'settings', activation: 'navigate',
    routePath: '/settings', shortcut: 'settings.open', suggested: true, availability: 'available',
  },
] as const satisfies readonly CompactAppDestination[];

function commandTitles(cmds: readonly Command[]): string[] {
  return cmds.map((c) => c.title);
}

it('lists mounted keyboard commands with their personal binding and invokes their live owner', async () => {
    const selected: string[] = [];
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: 'session-a',
        features: { executionRunsEnabled: false, voiceEnabled: false },
        shortcutLabels: { 'session.panel.files.open': 'Ctrl+Shift+F', 'shortcutsHelp.open': '?', 'sideChat.switcher.open': 'Ctrl+Shift+Y' },
        keyboardCommands: { isAvailable: id => id === 'session.panel.files.open' || id === 'sessionList.source.toggle'
            || id === 'shortcutsHelp.open' || id === 'sideChat.switcher.open',
            execute: id => { selected.push(id); return true; } },
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    const files = commands.find(command => command.id === 'session.panel.files.open');
    expect(files?.shortcut).toBe('Ctrl+Shift+F');
    await files!.action();
    await commands.find(command => command.id === 'sessionList.source.toggle')!.action();
    const help = commands.find(command => command.id === 'shortcutsHelp.open');
    expect(help?.shortcut).toBe('?');
    await help!.action();
    const sideChat = commands.find(command => command.id === 'sideChat.switcher.open');
    expect(sideChat).toMatchObject({ title: t('sideChat.openSwitcher'), shortcut: 'Ctrl+Shift+Y' });
    await sideChat!.action();
    expect(selected).toEqual(['session.panel.files.open', 'sessionList.source.toggle', 'shortcutsHelp.open', 'sideChat.switcher.open']);
    expect(commands.some(command => command.id === 'session.panel.git.open')).toBe(false);
});

it('discovers contextual registry commands on open and removes them after their owner unmounts', async () => {
    const selected: string[] = [];
    let mounted = true;
    const build = () => buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        shortcutLabels: { 'code.rename': 'F2' },
        keyboardCommands: { isAvailable: id => mounted && (id === 'code.rename' || id === 'code.checkProjectProblems'),
            execute: id => { selected.push(id); return true; } },
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    const commands = build();
    const rename = commands.find(command => command.id === 'code.rename');
    expect(rename).toMatchObject({ title: t('files.pane.menu.renameSymbol'), shortcut: 'F2' });
    expect(rename?.category).toBeTruthy();
    await rename!.action();
    await commands.find(command => command.id === 'code.checkProjectProblems')!.action();
    expect(selected).toEqual(['code.rename', 'code.checkProjectProblems']);
    mounted = false;
    expect(build().some(command => command.id === 'code.rename' || command.id === 'code.checkProjectProblems')).toBe(false);
});

it('offers New Window only when the mounted desktop window owner supplies it', async () => {
    const openNewWindow = vi.fn();
    const build = (available: boolean) => buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {},
            ...(available ? { openNewWindow } : {}) },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    expect(build(false).find(command => command.id === 'desktop.new-window')).toBeUndefined();
    const command = build(true).find(command => command.id === 'desktop.new-window');
    expect(command).toBeDefined();
    await command!.action();
    expect(openNewWindow).toHaveBeenCalledOnce();
});

it('exposes mounted column controls with the host label and routes them through the existing column Action', async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const toggleArrangement = vi.fn();
    let mainVisible = true;
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute }, alert: () => {},
        paneControls: { readColumn: column => column === 'main' ? { present: true, available: true, visible: mainVisible, label: 'Hide project' }
            : { present: true, available: column === 'navigation', visible: column === 'navigation' }, toggleArrangement },
    });
    const main = commands.find(command => command.id === 'panes.main.toggle');
    expect(main?.title).toBe('Hide project');
    await main!.action();
    expect(execute).toHaveBeenLastCalledWith('shell.column.set', { column: 'main', visible: false }, { surface: 'ui' });
    mainVisible = false;
    await main!.action();
    expect(execute).toHaveBeenLastCalledWith('shell.column.set', { column: 'main', visible: true }, { surface: 'ui' });
    expect(commands.find(command => command.id === 'panes.side.toggle')).toBeUndefined();
    await commands.find(command => command.id === 'panes.arrangement.toggle')!.action();
    expect(toggleArrangement).toHaveBeenCalledOnce();
});

it('offers Show/Hide blame only for the one active File page that supports it', () => {
    const toggleBlame = vi.fn();
    const page = (key: string, over: Partial<FileViewActionOwner>) => registerFileViewActionOwner(key, () => ({
        tabId: key, active: true, serverId: 'server-a', accountId: 'account-a', mode: 'view', blame: false,
        availableModes: ['view'], blameAvailable: true, changesScopeAvailable: false, set: () => true, ...over }));
    const build = () => buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
        fileViewControls: { readActive: readActiveFileViewActionOwner, toggleBlame },
    }).find(command => command.id === 'file.blame.toggle');
    const noBlame = page('a', { blameAvailable: false });
    expect(build()).toBeUndefined();
    noBlame();
    const off = page('a', {});
    expect(build()?.title).toBe('Show blame');
    void build()!.action();
    expect(toggleBlame).toHaveBeenCalledOnce();
    off();
    const on = page('a', { blame: true });
    expect(build()?.title).toBe('Hide blame');
    // Two active pages are ambiguous for `file.view.set` without a tab id, so the palette offers nothing.
    const other = page('b', {});
    expect(build()).toBeUndefined();
    on(); other();
});

it('does not advertise unavailable host destinations as invokable UI commands while retaining plugin tombstones', () => {
    const destinations = [
        ...SUGGESTED_BUILTIN_DESTINATIONS,
        { ...SUGGESTED_BUILTIN_DESTINATIONS[0], id: 'unavailableHostDestination', availability: 'unavailable' as const },
        {
            kind: 'plugin' as const, container: 'appPage' as const, id: 'plugin:unavailable',
            destination: { pluginId: 'acme.example', localId: 'unavailable' },
            title: 'Unavailable destination', icon: 'chats-circle' as const, order: 2,
            placement: { kind: 'rail' as const, region: 'plugins' as const }, activation: 'navigate' as const,
            routePath: '/plugins/acme.example/unavailable', availability: 'unavailable' as const,
            unavailableReason: 'notInstalled',
        },
        {
            kind: 'plugin' as const, container: 'rightSidebarTab' as const, id: 'rightSidebarTab:unavailable',
            destination: { pluginId: 'acme.example', localId: 'unavailablePanel' },
            title: 'Unavailable panel', icon: 'chats-circle' as const, order: 3,
            placement: { kind: 'rail' as const, region: 'plugins' as const }, activation: 'rightSidebarTab' as const,
            routePath: '/settings/plugins/panels', availability: 'unavailable' as const,
            unavailableReason: 'notInstalled',
        },
    ];
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        compactAppDestinations: destinations, onActivateCompactAppDestination: () => {},
        actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
    });
    expect(commands.map((command) => command.id)).toContain('app-destination:sessions');
    expect(commands.map((command) => command.id)).not.toContain('app-destination:unavailableHostDestination');
    expect(commands.map((command) => command.id)).not.toContain('app-destination:rightSidebarTab:unavailable');
    expect(commands.map((command) => command.id)).toContain('app-destination:plugin:unavailable');
});

it('keeps Ask Happier manual commands and captures the selected release without starting a session', async () => {
    const openAskHappier = vi.fn();
    const openNewSession = vi.fn();
    const release = { id: 'release-a', versionLabel: '0.3.2', date: '2026-10-06', markdown: 'Selected release notes' };
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession, navigateToSession: () => {}, openAskHappier },
        askHappierRelease: release,
        actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
    });
    expect(openAskHappier).not.toHaveBeenCalled();
    expect(openNewSession).not.toHaveBeenCalled();
    const manual = commands.find((command) => command.id === 'askHappier');
    const aboutUpdate = commands.find((command) => command.id === 'askHappier.aboutUpdate');
    expect(manual).toBeDefined();
    expect(aboutUpdate).toBeDefined();
    // A refreshed changelog must not silently replace the release selected by this command.
    release.markdown = 'Later refresh';
    await aboutUpdate!.action();
    expect(openAskHappier).toHaveBeenLastCalledWith({
        kind: 'release', release: { id: 'release-a', versionLabel: '0.3.2', date: '2026-10-06', markdown: 'Selected release notes' },
    });
    await manual!.action();
    expect(openAskHappier).toHaveBeenLastCalledWith();
    expect(openNewSession).not.toHaveBeenCalled();
});

it('exposes focused file sources through the command catalog used by UI Actions', async () => {
    const openTextInFiles = vi.fn();
    const openFiles = vi.fn();
    const openSymbols = vi.fn();
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {}, openTextInFiles, openFiles, openSymbols },
        actions: { execute: async () => ({ ok: true, result: {} }) }, alert: () => {},
    });
    const command = commands.find((entry) => entry.id === 'search.textInFiles');
    expect(command).toBeDefined();
    await command!.action();
    expect(openTextInFiles).toHaveBeenCalled();
    await commands.find(entry => entry.id === 'search.files')!.action();
    await commands.find(entry => entry.id === 'search.symbols')!.action();
    expect(openFiles).toHaveBeenCalledOnce();
    expect(openSymbols).toHaveBeenCalledOnce();
});

function buildSettingsWithExecutionRunsEnabled() {
  return {
    experiments: true,
    featureToggles: {
      'execution.runs': true,
    },
  };
}

const PLUGIN_ID = 'acme.commands';
const MACHINE_ID = 'machine-command-palette';
const SERVER_ID = 'server-command-palette';

/** Keep the presentation fixture paired with the authoritative raw Action descriptor. */
function projectedDaemonAction(
  pluginId: string,
  action: PluginProjectionAction,
): PluginProjectedActionV2 | null {
  const projected = PluginProjectedActionV2Schema.safeParse({
    id: action.id,
    pluginId,
    occurrenceId: action.occurrenceId,
    title: action.title,
    ...(action.description ? { description: action.description } : {}),
    ...(action.icon ? { icon: action.icon } : {}),
    scopes: action.scopes,
    surfaces: action.surfaces,
    execution: { target: 'daemon' },
    ...(action.placementBindings.length > 0 ? { placementBindings: action.placementBindings } : {}),
    ...(action.inputHints ? { inputHints: action.inputHints } : {}),
    ...(action.slash ? { slash: action.slash } : {}),
    priority: action.priority ?? 0,
    dangerLevel: action.dangerLevel,
    ...(action.confirmation ? { confirmation: action.confirmation } : {}),
    ...(action.available === null ? {} : { available: action.available }),
  });
  return projected.success ? projected.data : null;
}

function pluginAction(input: Partial<PluginProjectionAction> & Readonly<{
  id: string;
}>): PluginProjectionAction {
  return {
    id: input.id,
    occurrenceId: input.occurrenceId ?? 'commands-occurrence-a',
    title: input.title ?? input.id,
    description: input.description ?? null,
    icon: input.icon ?? null,
    scopes: input.scopes ?? ['session'],
    surfaces: input.surfaces ?? ['ui'],
    placementBindings: input.placementBindings ?? ['commandPalette'],
    inputHints: input.inputHints ?? null,
    slash: input.slash ?? null,
    priority: input.priority ?? null,
    dangerLevel: input.dangerLevel ?? 'safe',
    confirmation: input.confirmation ?? null,
    available: input.available ?? true,
  };
}

function pluginEntry(
  actions: readonly PluginProjectionAction[],
  generation: number,
): PluginProjectionEntry {
  return {
    pluginId: PLUGIN_ID,
    immutableGenerationId: `generation-${generation}`,
    title: 'Acme commands',
    description: null,
    version: '1.0.0',
    enabled: true,
    generation,
    generationLabel: String(generation),
    status: null,
    provenance: null,
    diagnostics: [],
    actions,
    resources: [],
    editableSettingsGroups: [],
  };
}

function pluginActionSnapshot(input: Readonly<{
  actions: readonly PluginProjectionAction[];
  generation?: number;
  sessionId?: string;
}>): PluginContributedActionCurrentSnapshot {
  // The palette host represents a Machine this Account can manage; admission reads that published role.
  machineStorage.getState().applyMachines([createHydratedPlainMachineFixture({ id: MACHINE_ID, accountId: 'account-command-palette' })],
    false, { sourceServerId: SERVER_ID });
  const generation = input.generation ?? 7;
  const actionsById = new Map(input.actions.map((action) => [action.id, action] as const));
  return {
    pluginProjectionById: {
      [PLUGIN_ID]: pluginEntry(input.actions, generation),
    },
    resolveContributedAction: (identity) => {
      if (identity.pluginId !== PLUGIN_ID) return null;
      const action = actionsById.get(identity.localId);
      return action ? projectedDaemonAction(PLUGIN_ID, action) : null;
    },
    host: {
      machineId: MACHINE_ID,
      serverId: SERVER_ID,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      isCurrent: () => true,
    },
  };
}

function buildCommandsWithPluginActions(input: Readonly<{
  controller: ReturnType<typeof createPluginContributedActionController>;
  scope: 'global' | 'session';
}>): Command[] {
  mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
  return buildCommandPaletteCommands({
    sessionsById: {},
    isDev: false,
    activeSessionId: input.scope === 'session' ? 'session-command-palette' : null,
    features: { executionRunsEnabled: false, voiceEnabled: false },
    nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
    actions: { execute: async () => ({ ok: true, result: {} }) },
    alert: async () => {},
    pluginActionPresentation: {
      controller: input.controller,
      scope: input.scope,
    },
  });
}

describe('buildCommandPaletteCommands', () => {
  it('places External sessions in More and keeps Browse a pushed page', () => {
    const catalog = resolveCompactAppDestinations({
      pages: [], builtins: { externalSessions: true, inbox: false, workflows: false, friends: false },
    });
    const more = buildAppRailPlacementItems(buildAppRailEntries(catalog), false)
      .filter(item => item.defaultPlacement === 'overflow');
    expect(more.find(item => item.id === 'browseExistingSessions')).toMatchObject({ id: 'browseExistingSessions', entry: { routePath: '/external/browse' } });
    expect(isAppDestinationRootPath(catalog, '/external/browse')).toBe(false);
  });

  it('finds the admitted External sessions destination by its current aliases', async () => {
    const catalog = resolveCompactAppDestinations({
      pages: [], builtins: { externalSessions: true, inbox: false, workflows: false, friends: false },
    });
    const activated: string[] = [];
    const params = {
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true as const, result: {} }) },
      alert: () => {},
      onActivateCompactAppDestination: (destination: CompactAppDestination) => { activated.push(destination.routePath); },
    };
    const destination = catalog.find(entry => entry.routePath === '/external/browse')!;
    const commandId = `app-destination:${destination.id}`;
    const commands = buildCommandPaletteCommands({ ...params, compactAppDestinations: catalog });
    const sections = buildCommandPaletteSelectionListSections(commands);
    const matchingIds = (source: typeof sections, query: string) => filterSelectionListSections(source, query)
      .flatMap(section => section.kind === 'static' ? section.options.map(option => option.id) : []);
    expect(matchingIds(sections, 'import')).toContain(`command:${commandId}`);
    await commands.find(command => command.id === commandId)?.action();
    expect(activated).toEqual(['/external/browse']);

    const relocalized = buildCommandPaletteCommands({
      ...params, compactAppDestinations: [{ ...destination, searchText: 'historique' }],
    });
    const updatedSections = buildCommandPaletteSelectionListSections(relocalized, sections);
    const aliasMatch = filterSelectionListSections(updatedSections, 'historique').flatMap(section =>
      section.kind === 'static' ? section.options : []).find(option => option.id === `command:${commandId}`);
    expect(aliasMatch?.label).toBe(destination.title);
    expect(aliasMatch?.subtitle).toBeUndefined();
    expect(matchingIds(updatedSections, 'import')).not.toContain(`command:${commandId}`);
    const unavailable = resolveCompactAppDestinations({
      pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
    });
    expect(buildCommandPaletteCommands({ ...params, compactAppDestinations: unavailable })
      .some(command => command.id === commandId)).toBe(false);
  });

  it('offers the gated Workflow editor entry without duplicating the library’s Create with an agent entry', async () => {
    const openNewWorkflow = vi.fn();
    const input: Parameters<typeof buildCommandPaletteCommands>[0] = {
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false, workflowsEnabled: true },
      nav: {
        openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: vi.fn(), openNewSession: vi.fn(), navigateToSession: vi.fn(), openNewWorkflow,
      },
      actions: { execute: vi.fn() }, alert: vi.fn(),
    };
    const commands = buildCommandPaletteCommands(input);
    const create = commands.find((command) => command.id === 'workflow.new');
    const agent = commands.find((command) => command.id === 'workflow.createWithAgent');
    expect(create).toBeDefined();
    expect(agent).toBeUndefined();
    expect(resolveKeyboardCommands({ 'workflow.createWithAgent': [{ binding: 'Mod+Shift+9' }] })
      .map(command => command.id)).not.toContain('workflow.createWithAgent');
    await create?.action();
    expect(openNewWorkflow).toHaveBeenCalledOnce();
    expect(buildCommandPaletteCommands({ ...input, features: { ...input.features, workflowsEnabled: false } })
      .some((command) => command.id.startsWith('workflow.'))).toBe(false);
  });
  it('opens session and pending walkthroughs in the active Session Home without starting analysis', async () => {
    const push = vi.fn();
    const execute = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: 'session-walk', activeSessionServerId: 'server-walk',
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute }, alert: async () => {},
    });
    const session = commands.find((command) => command.id === 'walkthrough:session');
    const pending = commands.find((command) => command.id === 'walkthrough:workingTree');
    expect(session).toBeDefined();
    expect(pending).toBeDefined();
    await session?.action();
    await pending?.action();
    expect(push.mock.calls.map(([href]) => new URL(href, 'https://happier.test').searchParams.get('comparison'))).toEqual(['session', 'workingTree']);
    for (const [href] of push.mock.calls) {
      const url = new URL(href, 'https://happier.test');
      expect(url.pathname).toContain('session-walk');
      expect(url.searchParams.get('serverId')).toBe('server-walk');
      expect(url.searchParams.get('details')).toBe('scmReview');
      expect(url.searchParams.get('view')).toBe('walkthrough');
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('offers phone pairing without navigating away from the current page', async () => {
    const openHomePairingModal = vi.fn();
    const push = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push, openNewSession: () => {}, navigateToSession: () => {}, openHomePairingModal },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });
    const pairing = commands.find((command) => command.id === 'add-phone');
    expect(pairing).toBeDefined();
    await pairing?.action();
    expect(openHomePairingModal).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('offers the checkout Script picker and rerun through their shared entry', async () => {
    mockedState = { settings: {} };
    const invoked: string[] = [];
    const commands = buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      projectScripts: { open: () => { invoked.push('project.script.pick'); },
        runLast: () => { invoked.push('project.script.runLast'); } },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) }, alert: async () => {},
    });
    expect(commands.find(command => command.id === 'project.script.pick')).toBeDefined();
    await commands.find(command => command.id === 'project.script.pick')?.action();
    await commands.find(command => command.id === 'project.script.runLast')?.action();
    expect(invoked).toEqual(['project.script.pick', 'project.script.runLast']);
  });

  it('marks a small intentional launch set for empty Search', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: { 'session-1': { id: 'session-1', serverId: 'server-a', metadata: {} } },
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
      compactAppDestinations: SUGGESTED_BUILTIN_DESTINATIONS,
      onActivateCompactAppDestination: () => {},
    });

    expect(commands.filter((command) => command.emptyQuerySuggested).map((command) => command.id))
      .toEqual(['new-session', 'app-destination:sessions', 'app-destination:settings']);
  });

  it('offers Choose a model only while the Session composer offers its picker, and opens that picker', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const open = vi.fn();
    const commands = buildCommandPaletteCommands({
      sessionsById: { 'session-1': { id: 'session-1', serverId: 'server-a', metadata: {} } },
      isDev: false,
      activeSessionId: 'session-1',
      activeSessionServerId: 'server-a',
      features: { executionRunsEnabled: false, voiceEnabled: false },
      sessionModelPicker: { open },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });
    const choose = commands.find((command) => command.id === 'session.model.choose');
    expect(choose?.emptyQuerySuggested).toBe(true);
    expect(choose?.shortcut).toBeUndefined();
    await choose?.action();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('names each favourite model the Session composer offers as a command and switches through that composer', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const address = { serverId: 'server-a', sessionId: 'session-1' } as const;
    const applyOpus = vi.fn(async () => true);
    const applySonnet = vi.fn(async () => true);
    const refusal = { ok: false, errorCode: 'policy_disabled', error: 'policy_disabled:session.model.set' } as const;
    const invokeSonnet = vi.fn(async () => refusal);
    const unregister = registerSessionComposerPresentationTarget(address, {
      readRevision: () => 0,
      replace: () => 0,
      readModelFavorites: () => [
        { key: 'opus', label: 'Opus 5.5', reasoningEffort: 'high', sourceLabel: null, current: true, apply: applyOpus },
        { key: 'sonnet', label: 'Sonnet 5.5', reasoningEffort: 'medium', sourceLabel: 'OpenRouter — Work', current: false, requiresRestart: true, consequence: 'Makes the session visible to the Team.', apply: applySonnet, invokeAction: invokeSonnet },
      ],
    });
    try {
      const commands = buildCommandPaletteCommands({
        sessionsById: { 'session-1': { id: 'session-1', serverId: 'server-a', metadata: {} } },
        isDev: false,
        activeSessionId: 'session-1',
        activeSessionServerId: 'server-a',
        features: { executionRunsEnabled: false, voiceEnabled: false },
        sessionModelFavorites: readSessionComposerModelFavorites(address),
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute: async () => ({ ok: true, result: {} }) },
        alert: async () => {},
      });
      const favorites = commands.filter((command) => command.id.startsWith('session.model.favorite:'));
      // Typed-search results only (lab: favourites by name), each governed by the model Action agents use.
      expect(favorites.map(({ title, subtitle, subtitleLines, actionSpecId, emptyQuerySuggested }) => ({ title, subtitle, subtitleLines, actionSpecId, emptyQuerySuggested })))
        .toEqual([
          { title: 'Use favorite model Opus 5.5', subtitle: 'High · current', subtitleLines: undefined, actionSpecId: 'session.model.set', emptyQuerySuggested: undefined },
          { title: 'Use favorite model Sonnet 5.5', subtitle: 'Medium · via OpenRouter — Work · Restart required · Makes the session visible to the Team.', subtitleLines: 0, actionSpecId: 'session.model.set', emptyQuerySuggested: undefined },
        ]);
      // What the choice means is shown whole: choosing here asks nothing.
      expect(buildCommandPaletteSelectionListSections(favorites)[0]).toMatchObject({ options: [{}, { subtitleLines: 0 }] });
      await favorites[1]?.action();
      expect(applySonnet).toHaveBeenCalledTimes(1);
      expect(applyOpus).not.toHaveBeenCalled();
      const releaseCatalog = registerCommandPaletteActionCatalog(() => commands);
      try {
        const context = { surface: 'agent' as const, executeOrdinaryChildAction: vi.fn() };
        await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.list', input: {}, context }))
          .resolves.toMatchObject({ ok: true, result: { commands: expect.arrayContaining([
            expect.objectContaining({ id: 'session.model.favorite:sonnet', title: 'Use favorite model Sonnet 5.5',
              subtitle: 'Medium · via OpenRouter — Work · Restart required · Makes the session visible to the Team.' }),
          ]) } });
        await expect(executeCommandPaletteAction({
          actionId: 'ui.command_palette.invoke', input: { commandId: 'session.model.favorite:sonnet' }, context,
        })).resolves.toEqual(refusal);
        expect(invokeSonnet).toHaveBeenCalledExactlyOnceWith(context);
        expect(applySonnet).toHaveBeenCalledTimes(1);
      } finally {
        releaseCatalog();
      }
    } finally {
      unregister();
    }
    // Without a mounted composer for that Session there is nothing to offer.
    expect(readSessionComposerModelFavorites(address)).toEqual([]);
  });

  it('names a recent Session the way the list does: its folder when nothing else names it', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: { 'session-1': { id: 'session-1', serverId: 'server-a', metadata: { path: '/work/mqa2-c14-clone', host: 'box' } } },
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(commands.find((command) => command.id === 'session-session-1')?.title).toBe('mqa2-c14-clone');
  });

  it('routes sign-out through the confirmed account-settings flow', async () => {
    const push = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const commands = buildCommandPaletteCommands({
      sessionsById: { 'session-1': { id: 'session-1', serverId: 'server-a', metadata: {} } },
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    await commands.find((command) => command.id === 'sign-out')?.action();

    expect(push).toHaveBeenCalledWith('/settings/account');
  });

  it('delegates the new-session command to the caller-owned ordinary-entry callback', async () => {
    const openNewSession = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const commands = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: vi.fn(),
        openNewSession,
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    await commands.find((command) => command.id === 'new-session')?.action();

    expect(openNewSession).toHaveBeenCalledTimes(1);
  });

  it('names and executes the focused page create action, then returns to the session fallback', async () => {
    const create = vi.fn();
    const fallback = vi.fn();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    function Page() {
      usePublishPageCreateAction({ label: 'New workflow', testID: 'workflow', onPress: create });
      return null;
    }
    const build = () => buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: { push: vi.fn(), openNewSession: fallback, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) }, alert: async () => {},
    }).find(command => command.id === 'new-session')!;
    const screen = await renderScreen(React.createElement(Page));
    try {
      expect(build().title).toBe('New workflow');
      await build().action();
      expect(create).toHaveBeenCalledOnce();
      expect(fallback).not.toHaveBeenCalled();
      await screen.update(React.createElement(React.Fragment));
      expect(build().title).not.toBe('New workflow');
      await build().action();
      expect(fallback).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('omits hidden system sessions before selecting recent session commands', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const commands = buildCommandPaletteCommands({
      sessionsById: {
        'voice-history-hidden': {
          id: 'voice-history-hidden',
          updatedAt: 200,
          metadataLayoutVersion: 1,
          metadataUnavailable: false,
          metadata: {
            name: 'Voice History carrier',
            systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
          },
        },
        'ordinary-recent': {
          id: 'ordinary-recent',
          updatedAt: 100,
          metadata: { name: 'Ordinary recent session' },
        },
      },
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(commands).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'session-voice-history-hidden' }),
    ]));
    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'session-ordinary-recent', kind: 'recentSession' }),
    ]));
  });

  it('opens a recent session on the Home its row already names', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const navigateToSession = vi.fn();

    const commands = buildCommandPaletteCommands({
      sessionsById: {
        'cross-home-recent': {
          id: 'cross-home-recent',
          serverId: 'home-b',
          updatedAt: 100,
          metadata: { name: 'Recent on another Home' },
        },
      },
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    } as never);

    commands.find((command) => command.id === 'session-cross-home-recent')?.action();

    expect(navigateToSession).toHaveBeenCalledWith('cross-home-recent', { serverId: 'home-b' });
  });

  it('keeps unavailable Actions absent and projects them once the canonical catalog remediates availability', () => {
    let current = pluginActionSnapshot({
      sessionId: 'session-command-palette',
      actions: [pluginAction({ id: 'repair-notes', title: 'Repair notes', available: false })],
    });
    const controller = createPluginContributedActionController({
      resolveCurrent: () => current,
    });

    expect(buildCommandsWithPluginActions({ controller, scope: 'session' }))
      .not.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'plugin-action:acme.commands/repair-notes' }),
      ]));

    current = pluginActionSnapshot({
      sessionId: 'session-command-palette',
      actions: [pluginAction({ id: 'repair-notes', title: 'Repair notes' })],
    });

    expect(buildCommandsWithPluginActions({ controller, scope: 'session' }))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'plugin-action:acme.commands/repair-notes' }),
      ]));
  });

  it('refreshes command-palette presentation and removes an uninstalled Action from the current catalog', () => {
    let current = pluginActionSnapshot({
      sessionId: 'session-command-palette',
      actions: [pluginAction({ id: 'sync-notes', title: 'Sync notes' })],
    });
    const controller = createPluginContributedActionController({
      resolveCurrent: () => current,
    });

    expect(buildCommandsWithPluginActions({ controller, scope: 'session' }))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'plugin-action:acme.commands/sync-notes',
          title: 'Sync notes',
        }),
      ]));

    current = pluginActionSnapshot({
      sessionId: 'session-command-palette',
      actions: [pluginAction({ id: 'sync-notes', title: 'Synchronize notes' })],
    });

    expect(buildCommandsWithPluginActions({ controller, scope: 'session' }))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'plugin-action:acme.commands/sync-notes',
          title: 'Synchronize notes',
        }),
      ]));

    current = pluginActionSnapshot({
      generation: 8,
      sessionId: 'session-command-palette',
      actions: [],
    });

    expect(buildCommandsWithPluginActions({ controller, scope: 'session' }))
      .not.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'plugin-action:acme.commands/sync-notes' }),
      ]));
  });

  it('uses the host-selected session or global Action scope without choosing a first scope', () => {
    const controller = createPluginContributedActionController({
      resolveCurrent: () => pluginActionSnapshot({
        sessionId: 'session-command-palette',
        actions: [
          pluginAction({ id: 'session-action', title: 'Session action', scopes: ['session'] }),
          pluginAction({ id: 'global-action', title: 'Global action', scopes: ['global'] }),
        ],
      }),
    });

    const sessionCommands = buildCommandsWithPluginActions({ controller, scope: 'session' });
    const globalCommands = buildCommandsWithPluginActions({ controller, scope: 'global' });

    expect(sessionCommands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plugin-action:acme.commands/session-action' }),
    ]));
    expect(sessionCommands).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plugin-action:acme.commands/global-action' }),
    ]));
    expect(globalCommands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plugin-action:acme.commands/global-action' }),
    ]));
    expect(globalCommands).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plugin-action:acme.commands/session-action' }),
    ]));
  });

  it('refuses a palette command after its Action retires with the generation', async () => {
    pluginActionModalAlert.mockClear();
    const dispatch = vi.fn(async () => ({ ok: true as const, result: { applied: true } }));
    let current = pluginActionSnapshot({
      sessionId: 'session-command-palette',
      actions: [pluginAction({ id: 'retiring-action', title: 'Retiring action' })],
    });
    const controller = createPluginContributedActionController({
      resolveCurrent: () => current,
      dispatch,
    });
    const command = buildCommandsWithPluginActions({ controller, scope: 'session' })
      .find((candidate) => candidate.id === 'plugin-action:acme.commands/retiring-action');

    current = pluginActionSnapshot({
      generation: 8,
      sessionId: 'session-command-palette',
      actions: [],
    });
    await command?.action();

    expect(dispatch).not.toHaveBeenCalled();
    expect(pluginActionModalAlert).toHaveBeenCalledOnce();
  });

  it('delegates every compact catalog destination to its host activation owner without collapsing qualified plugin pages', async () => {
    const pushes: string[] = [];
    const compactActivations: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const compactDestinations = [
      {
        kind: 'builtin',
        id: 'browseExistingSessions',
        title: 'Browse existing sessions',
        icon: 'folder-open',
        placement: { kind: 'column', column: 'sessions' },
        activation: 'navigate',
        order: 0,
        routePath: '/external/browse',
        availability: 'available',
      },
      {
        kind: 'plugin',
        container: 'appPage',
        id: 'plugin:acme.notes:notes',
        destination: { pluginId: 'acme.notes', localId: 'notes' },
        title: 'Acme notes',
        icon: 'note',
        placement: { kind: 'rail', region: 'plugins' },
        activation: 'navigate',
        order: 10,
        routePath: '/plugins/acme.notes/notes',
        availability: 'available',
      },
      {
        kind: 'plugin',
        container: 'appPage',
        id: 'plugin:beta.notes:notes',
        destination: { pluginId: 'beta.notes', localId: 'notes' },
        title: 'Beta notes',
        icon: 'note',
        placement: { kind: 'rail', region: 'plugins' },
        activation: 'navigate',
        order: 20,
        routePath: '/plugins/beta.notes/notes',
        availability: 'unavailable',
        unavailableReason: 'plugin_disabled',
      },
    ] as const;
    const input = {
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: (path: string) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
      compactAppDestinations: compactDestinations,
      onActivateCompactAppDestination: (destination: CompactAppDestination) => {
        compactActivations.push(destination.id);
      },
    };

    const commands = buildCommandPaletteCommands(input);
    const destinationCommands = commands.filter((command) => command.id.startsWith('app-destination:'));

    expect(destinationCommands.map((command) => command.id)).toEqual([
      'app-destination:browseExistingSessions',
      'app-destination:plugin:acme.notes:notes',
      'app-destination:plugin:beta.notes:notes',
    ]);
    const unavailableDestinationCommand = destinationCommands.find((command) => (
      command.id === 'app-destination:plugin:beta.notes:notes'
    ));
    expect(unavailableDestinationCommand?.subtitle).toEqual(expect.any(String));
    expect(unavailableDestinationCommand?.subtitle).not.toBe('plugin_disabled');

    for (const command of destinationCommands) {
      await command.action();
    }
    expect(compactActivations).toEqual([
      'browseExistingSessions',
      'plugin:acme.notes:notes',
      'plugin:beta.notes:notes',
    ]);
    expect(pushes).toEqual([]);
  });

  it('does not republish compact destinations the user hid in the canonical catalog', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
      compactAppDestinations: [{
        kind: 'plugin',
        container: 'appPage',
        id: 'plugin:acme.notes:hidden',
        destination: { pluginId: 'acme.notes', localId: 'hidden' },
        title: 'Hidden notes',
        icon: 'note',
        placement: { kind: 'rail', region: 'plugins' },
        activation: 'navigate',
        order: 10,
        routePath: '/plugins/acme.notes/hidden',
        availability: 'available',
        visibility: 'hidden',
      }],
      onActivateCompactAppDestination: () => {},
    });

    expect(commands.some((command) => command.id === 'app-destination:plugin:acme.notes:hidden')).toBe(false);
  });

  it('includes ActionSpec-derived commands when enabled (execution runs + voice)', async () => {
    const pushes: string[] = [];
    const executorCalls: Array<{ actionId: string }> = [];
    mockedState = {
      profileScope: { serverId: 'home-b', accountId: 'account-b' },
      createSessionActionDraft: createSessionActionDraftSpy,
      settings: buildSettingsWithExecutionRunsEnabled(),
    };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': { id: 'session-1', serverId: 'home-b', metadata: { flavor: 'claude' } },
      },
      isDev: false,
      activeSessionId: 'session-1',
      activeSessionServerId: 'home-b',
      features: { executionRunsEnabled: true, voiceEnabled: true },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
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
        'Start a review',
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

    const openRuns = cmds.find((c) => c.title === 'Open session runs');
    expect(openRuns).toBeTruthy();
    await openRuns!.action();
    expect(pushes).toContain('/session/session-1/runs?serverId=home-b');

    const startReview = cmds.find((c) => c.title === 'Start a review');
    expect(startReview).toBeTruthy();
    await startReview!.action();
    expect(createSessionActionDraftSpy).toHaveBeenCalled();
  });

  it('offers Voice controls through Actions and captures the current attempt when invoked', async () => {
    const calls: Array<{ actionId: string; input: unknown }> = [];
    mockedState = { settings: {} };
    let attemptId = 'old-attempt';
    const commands = buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: 'navigated-session', activeSessionServerId: 'home-b',
      features: { executionRunsEnabled: false, voiceEnabled: true },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async (actionId, input) => {
        calls.push({ actionId, input });
        return { ok: true, result: VoiceConversationActionResultSchema.parse({ status: 'completed', voice: {
          attemptId, adapterId: 'local_conversation', sessionId: 'voice-control', status: 'connected', mode: 'listening',
          target: { kind: 'session', sessionAddress: { serverId: 'home-a', sessionId: 'captured-session' } },
          conversationSessionAddress: { serverId: 'home-a', sessionId: 'voice-control' },
          targetSessionAddress: { serverId: 'home-a', sessionId: 'captured-session' },
          canStart: false, canStop: true, canMute: true, canCommitInput: true, canHoldToTalk: true,
          muted: true, canDismissFailedAttempt: false, canDismissEnded: false, recoveryAction: null, availability: 'ready',
          inUseVoice: null,
        } }) };
      } }, alert: () => {},
    });
    const end = commands.find((command) => command.actionSpecId === 'ui.voice_global.end');
    expect(end).toBeDefined();
    // The palette can stay open while navigation and the actual Voice attempt change.
    attemptId = 'replacement-attempt';
    await end?.action();
    expect(calls).toEqual([
      { actionId: 'ui.voice_global.get', input: {} },
      { actionId: 'ui.voice_global.end', input: { expectedAttempt: 'replacement-attempt' } },
    ]);
    expect(commands.some((command) => command.actionSpecId === 'ui.voice_global.start')).toBe(true);
    expect(commands.some((command) => command.actionSpecId === 'ui.voice_global.set_muted')).toBe(true);
    expect(commands.some((command) => command.actionSpecId === 'ui.voice_global.brief.request')).toBe(true);
  });

  it('discovers Voice executable settings at their declared anchored controls', async () => {
    const { loadSettingsPagePresentation } = await import('@/components/settings/catalog/loadSettingsPagePresentation');
    await loadSettingsPagePresentation();
    const pushes: string[] = [];
    mockedState = { settings: {} };
    const commands = buildCommandPaletteCommands({
      sessionsById: {}, isDev: false, activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: true },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }), push: path => pushes.push(path), openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    const install = commands.find(command => command.id === 'setting-operation:voiceAdvanced.installSpeechModel');
    expect(install).toBeDefined();
    await install?.action();
    expect(pushes[0]).toContain('voiceAdvanced.installSpeechModel');

    for (const anchors of [
      ['voiceDictation.sttPrepareModel', 'voiceConversations.sttPrepareModel'],
      ['voiceDictation.readiness', 'voiceConversations.readiness'],
      ['voiceDictation.sttRemoveModel', 'voiceConversations.sttRemoveModel'],
      ['voiceDictation.sttUpdateModel', 'voiceConversations.sttUpdateModel', 'voiceConversations.ttsUpdateModel'],
      ['voiceConversations.ttsPreview', 'voiceConversations.ttsCatalog'],
    ]) {
      const rows = commands.filter(command => anchors.some(anchor => command.id === `setting-operation:${anchor}`));
      expect(rows).toHaveLength(anchors.length);
      expect(new Set(rows.map(command => command.title)).size).toBe(anchors.length);
      for (const row of rows) {
        await row.action();
        expect(pushes.at(-1)).toContain(row.id.slice('setting-operation:'.length));
      }
    }

    // Each Voice provider has its own voice picker: a command names the one it opens.
    const previews = commands.filter(command => /^setting-operation:voiceConversations\.provider\..*\.preview$/.test(command.id));
    expect(previews.length).toBeGreaterThan(1);
    expect(new Set(previews.map(command => command.title)).size).toBe(previews.length);
  });

  it('opens Review globally and keeps a registered Delegate shortcut out of the palette without a Session', async () => {
    const alerts: Array<{ title: string; message: string }> = [];
    const pushes: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: true, voiceEnabled: false },
      keyboardCommands: {
        isAvailable: id => id === 'action:subagents.delegate.start',
        execute: () => false,
      },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async (title, message) => {
        alerts.push({ title, message });
      },
    });

    const startReview = cmds.find((c) => c.title === 'Start a review');
    expect(startReview).toBeTruthy();
    const matching = filterSelectionListSections(buildCommandPaletteSelectionListSections(cmds), 'Start a review');
    expect(matching.flatMap(section => section.kind === 'static' ? section.options.map(option => option.id) : []))
      .toContain('command:action:review.start');
    expect(cmds.some(command => command.id === 'action:subagents.delegate.start')).toBe(false);

    createSessionActionDraftSpy.mockClear();
    await startReview!.action();
    expect(alerts).toEqual([]);
    expect(createSessionActionDraftSpy).toHaveBeenCalledWith(
      { serverId: 'server-a', accountId: 'account-a' },
      { serverId: 'server-a', sessionId: null },
      expect.objectContaining({ actionId: 'review.start', input: expect.objectContaining({ target: { kind: 'detached' } }) }),
    );
    await cmds.find(command => command.id === 'action:subagents.plan.start')!.action();
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.title).toContain('Session required');
    expect(pushes).toEqual([]);
  });

  it('lists catalog Actions by title only, never by the description written for agents', () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };
    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const fork = cmds.find(command => command.id === 'action:session.fork');
    const forkTitle = getActionSpec('session.fork').title;
    expect(fork?.title).toBe(forkTitle);
    expect(fork?.subtitle).toBeUndefined();
    const optionIds = (query: string) => filterSelectionListSections(buildCommandPaletteSelectionListSections(cmds), query)
      .flatMap(section => section.kind === 'static' ? section.options.map(option => option.id) : []);
    expect(optionIds(forkTitle)).toContain('command:action:session.fork');
    expect(optionIds('Native or Replay')).not.toContain('command:action:session.fork');
  });

  it('keeps review engine selection explicit and does not inject coderabbit-specific config into review.start drafts', async () => {
    createSessionActionDraftSpy.mockClear();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': { id: 'session-1', serverId: 'server-a', metadata: { agent: 'coderabbit', name: 'x' } },
      },
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const startReview = cmds.find((c) => c.title === 'Start a review');
    expect(startReview).toBeTruthy();

    await startReview!.action();
    expect(createSessionActionDraftSpy).toHaveBeenCalledTimes(1);

    const call = createSessionActionDraftSpy.mock.calls[0] ?? [];
    expect(call.slice(0, 2)).toEqual([
      { serverId: 'server-a', accountId: 'account-a' },
      { serverId: 'server-a', sessionId: 'session-1' },
    ]);
    const created = call[2] as any;
    expect(created?.actionId).toBe('review.start');
    expect(created?.input?.engineIds).toBeUndefined();
    expect(created?.input?.engines ?? {}).not.toHaveProperty('coderabbit');
  });

  it('uses execution-run permission defaults for execution-run drafts', async () => {
    createSessionActionDraftSpy.mockClear();
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: buildSettingsWithExecutionRunsEnabled() };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {
        'session-1': { id: 'session-1', serverId: 'server-a', metadata: { agent: 'codex', name: 'x' } },
      },
      isDev: false,
      activeSessionId: 'session-1',
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const expectations: Array<Readonly<{ title: string; actionId: string; permissionMode: string }>> = [
      { title: 'Start a review', actionId: 'review.start', permissionMode: 'read_only' },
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
      const created = call[2] as any;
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
          serverId: 'server-a',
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
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    const startPlan = cmds.find((c) => c.title === 'Start plan run');
    expect(startPlan).toBeTruthy();

    await startPlan!.action();
    const call = createSessionActionDraftSpy.mock.calls[0] ?? [];
    const created = call[2] as any;
    expect(created?.actionId).toBe('subagents.plan.start');
    expect(created?.input?.backendTargetKeys).toEqual(['agent:happier.agent.custom-acp/custom-acp:definition:review-bot']);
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
      features: { executionRunsEnabled: true, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(commandTitles(cmds)).not.toEqual(expect.arrayContaining(['Start a review']));
  });

  it('does not include the retired standalone memory-search command', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.some((command) => command.id === 'memory-search')).toBe(false);
  });

  it('uses effective registry shortcut labels and omits stale display-only labels', async () => {
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      shortcutLabels: {
        'session.new': 'Cmd+P',
      },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
      compactAppDestinations: SUGGESTED_BUILTIN_DESTINATIONS,
      onActivateCompactAppDestination: () => {},
    });

    expect(cmds.find((command) => command.id === 'new-session')?.shortcut).toBe('Cmd+P');
    // Settings' own shortcut is disabled in this registry, so its destination shows none.
    expect(cmds.find((command) => command.id === 'app-destination:settings')?.shortcut).toBeUndefined();
    expect(cmds.some((command) => command.shortcut === '⌘N' || command.shortcut === '⌘,')).toBe(false);
  });

  it('navigates to the terminal QR scanner from the connect terminal command', async () => {
    const pushes: string[] = [];
    mockedState = { createSessionActionDraft: createSessionActionDraftSpy, settings: {} };

    const cmds = buildCommandPaletteCommands({
      sessionsById: {},
      isDev: false,
      activeSessionId: null,
      features: { executionRunsEnabled: false, voiceEnabled: false },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: (path) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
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
    const execute = vi.fn(async () => ({ ok: true, result: {} }));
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
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: (path: string) => pushes.push(path),
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute },
      alert: async () => {},
    });

    expect(cmds.map((command) => command.id)).toEqual(expect.arrayContaining([
      'pet-wake',
      'pet-tuck',
      'pet-reset-position',
      'ui.pet.choose',
      'pet-refresh-codex',
    ]));

    await cmds.find((command) => command.id === 'pet-wake')!.action();
    await cmds.find((command) => command.id === 'pet-tuck')!.action();
    await cmds.find((command) => command.id === 'pet-reset-position')!.action();
    await cmds.find((command) => command.id === 'pet-refresh-codex')!.action();
    await cmds.find((command) => command.id === 'ui.pet.choose')!.action();

    expect(wake).toHaveBeenCalledTimes(1);
    expect(tuck).toHaveBeenCalledTimes(1);
    expect(resetPosition).toHaveBeenCalledTimes(1);
    expect(refreshCodexPets).toHaveBeenCalledTimes(1);
    expect(pushes).toEqual([]);
    expect(execute).toHaveBeenCalledWith('ui.pet.choose', {}, { surface: 'ui' });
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
        petsCompanionEnabled: true,
      },
      petControls: {
        surface: 'none',
        wake: vi.fn(),
        tuck: vi.fn(),
        refreshCodexPets: vi.fn(),
      },
      nav: {
      openExecutionRunDraft: (seed: ExecutionRunLauncherDraftSeed) => createSessionActionDraftSpy(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
        push: () => {},
        openNewSession: () => {},
        navigateToSession: () => {},
      },
      actions: { execute: async () => ({ ok: true, result: {} }) },
      alert: async () => {},
    });

    expect(cmds.some((command) => command.id === 'ui.pet.choose')).toBe(true);
    expect(cmds.some((command) => command.id === 'pet-wake')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-tuck')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-reset-position')).toBe(false);
    expect(cmds.some((command) => command.id === 'pet-refresh-codex')).toBe(false);
  });
});

it('drops the target line under the section that already names that target, and keeps it among other rows', async () => {
  const { t } = await import('@/text');
  const onTarget = t('commandPalette.onTarget', { target: 'Review notes' });
  const cmds: Command[] = [{ id: 'rename', title: 'Rename session', subtitle: onTarget, contextCategory: 'Review notes',
    category: 'Sessions', action: () => {} }];
  const subtitles = (sections: ReturnType<typeof buildCommandPaletteSelectionListSections>) =>
    sections.flatMap(section => section.kind === 'static' ? section.options.map(option => option.subtitle) : []);
  expect(subtitles(buildCommandPaletteSelectionListSections(cmds))).toEqual([undefined]);
  expect(subtitles(buildCommandPaletteSelectionListSections(cmds, undefined, 'rename'))).toEqual([onTarget]);
});
