import * as React from 'react';

import { act } from 'react-test-renderer';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen as renderRealScreen, standardCleanup } from '@/dev/testkit';
import type { SelectionListStep } from '@/components/ui/selectionList/_types';
import {
  installSettingsViewCommonModuleMocks,
  resetSettingsViewCommonModuleMockState,
} from '../settingsViewTestHelpers';
import {
  createUseSettingMock,
} from '@/dev/testkit/mocks/storage';
import {
  createMachineAdministrationTargetSelectionMock,
  installMachineAdministrationTargetSelectionBoundary,
} from '@/dev/testkit/mocks/machineAdministrationTargetSelection';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const capture = vi.hoisted(() => ({
  virtualizedListProps: null as Record<string, unknown> | null,
  windowWidth: 800,
  windowDimensionReads: 0,
  routerPush: vi.fn(),
  reset() {
    this.virtualizedListProps = null;
    this.windowWidth = 800;
    this.windowDimensionReads = 0;
    this.routerPush.mockReset();
  },
}));

const administrationTargetSelection =
  createMachineAdministrationTargetSelectionMock({
    selectedMachineId: null,
    machines: [
      { machineId: 'machine-a', displayName: 'Machine A' },
      { machineId: 'machine-b', displayName: 'Machine B' },
    ],
  });
installMachineAdministrationTargetSelectionBoundary(
  administrationTargetSelection,
);
const administrationSelectionCalls: Array<
  Readonly<{
    selectionKey: string;
    options: unknown;
  }>
> = [];
vi.doMock('@/sync/domains/machines/administration/useTargetSelection', () => ({
  ...administrationTargetSelection.module,
  useMachineAdministrationTargetSelection: (
    selectionKey: string,
    options: unknown,
  ) => {
    administrationSelectionCalls.push({ selectionKey, options });
    return administrationTargetSelection.module.useMachineAdministrationTargetSelection(
      selectionKey,
    );
  },
}));

const daemonProjection = vi.hoisted(() => ({
  calls: [] as Array<
    Readonly<{ machineId?: unknown; serverId?: unknown; enabled?: unknown }>
  >,
  byMachineId: {} as Record<string, unknown>,
  reset() {
    this.calls = [];
    this.byMachineId = {};
  },
}));

// Draws of each row's switch and status line, counted where they are drawn.
const drawn = vi.hoisted(() => ({ switches: [] as string[], statuses: [] as string[] }));
vi.mock('@/components/ui/forms/Switch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/forms/Switch')>();
  return { ...actual, Switch: (props: React.ComponentProps<typeof actual.Switch>) => {
    drawn.switches.push(String(props.testID));
    return React.createElement(actual.Switch, props);
  } };
});
vi.mock('@/components/ui/text/Text', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/text/Text')>();
  return { ...actual, Text: (props: React.ComponentProps<typeof actual.Text>) => {
    if (typeof props.testID === 'string' && props.testID.endsWith(':status')) drawn.statuses.push(props.testID);
    return React.createElement(actual.Text, props);
  } };
});

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } =
    await import('@/dev/testkit/mocks/legendList');
  const legendList = createCapturingLegendListMock({
    original: await importOriginal<Record<string, unknown>>(),
    renderItems: true,
  });
  return {
    ...legendList.module,
    LegendList: (props: Record<string, unknown>) => {
      capture.virtualizedListProps = props;
      return React.createElement(legendList.module.LegendList, props);
    },
  };
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: () => true,
}));

vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
  useDaemonMergedProjectionInputs: (
    params: Readonly<{
      machineId?: unknown;
      serverId?: unknown;
      enabled?: unknown;
    }>,
  ) => {
    daemonProjection.calls.push(params);
    const machineId =
      typeof params.machineId === 'string' ? params.machineId : '';
    return (
      daemonProjection.byMachineId[machineId] ?? { phase: 'idle', inputs: null }
    );
  },
}));

installSettingsViewCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock } =
      await import('@/dev/testkit/mocks/virtualizedList');
    const flatList = createCapturingFlatListMock({ renderItems: true });
    return createReactNativeWebMock({
      FlatList: (props: Record<string, unknown>) => {
        capture.virtualizedListProps = props;
        return flatList.module.FlatList(props);
      },
      useWindowDimensions: () => {
        capture.windowDimensionReads += 1;
        return {
          width: capture.windowWidth,
          height: 844,
          scale: 2,
          fontScale: 1,
        };
      },
    });
  },
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      router: {
        push: capture.routerPush,
      },
    }).module;
  },
  storage: async (importOriginal) => {
    const { createStorageModuleMock } =
      await import('@/dev/testkit/mocks/storage');
    const { settingsDefaults } =
      await import('@/sync/domains/settings/settings');
    return createStorageModuleMock({
      importOriginal,
      overrides: {
        useSetting: createUseSettingMock({
          values: {
            voice: {
              ...settingsDefaults.voice,
              privacy: { ...settingsDefaults.voice.privacy, shareDeviceInventory: true },
            },
          },
          fallback: key => settingsDefaults[key],
        }),
      },
    });
  },
});







afterEach(() => {
  standardCleanup();
  capture.reset();
  administrationTargetSelection.controller.reset();
  administrationSelectionCalls.length = 0;
  daemonProjection.reset();
  resetSettingsViewCommonModuleMockState();
});

// Resolve the catalog graph during collection, outside individual render-test deadlines.
const { ActionsSettingsView } = await import('./ActionsSettingsView');
const { Item } = await import("@/components/ui/lists/Item");
const { ItemGroup } = await import("@/components/ui/lists/ItemGroup");
const { SelectionList } = await import("@/components/ui/selectionList/SelectionList");
let renderedScreen: Awaited<ReturnType<typeof renderRealScreen>> | null = null;
async function renderScreen(...args: Parameters<typeof renderRealScreen>) {
    renderedScreen = await renderRealScreen(...args);
    return renderedScreen;
}
function renderedProps(component: React.ElementType): Array<Record<string, unknown>> {
    return renderedScreen?.findAllByType(component).map(node => node.props) ?? [];
}


const row = (id: string) => `action-picker.action:${id}`;
async function search(text: string) {
  const list = renderedScreen!.findAllByType(SelectionList)[0]!;
  await act(async () => { (list.props.onChangeInputValue as (value: string) => void)(text); });
}
function sectionTitles(): readonly (string | undefined)[] {
  const step = renderedScreen!.findAllByType(SelectionList)[0]!.props.rootStep as SelectionListStep;
  return step.sections.map((section) => section.title);
}
function listOptions() {
  const step = renderedScreen!.findAllByType(SelectionList)[0]!.props.rootStep as SelectionListStep;
  return step.sections.flatMap((section) => section.kind === 'static' ? section.options : []);
}
function hasRow(id: string): boolean {
  return renderedScreen!.findByTestId(row(id)) !== null;
}

describe('ActionsSettingsView on the Account: the shared Action list', () => {
  it('is the one shared list, with nothing to select, the page head and profiles above its search', async () => {
    const screen = await renderScreen(<ActionsSettingsView />);
    const list = screen.findAllByType(SelectionList)[0]!;
    expect(list).toBeTruthy();
    expect(list.props.selection).toBeUndefined();
    expect(list.props.inputPlacement).toBe('body');
    expect(screen.findByTestId('settings-actions:approval-profiles:empty') ?? screen.findAll((node) => String(node.props.testID ?? '').startsWith('settings-actions:approval-profile')).at(0)).toBeTruthy();
    expect((list.props.rootStep as { sections: readonly unknown[] }).sections.length).toBeGreaterThan(1);
    expect(hasRow('review.start')).toBe(true);
  });

  it('shows separate Resources reading and changing sections, the changing one ending with its related Actions', async () => {
    await renderScreen(<ActionsSettingsView />);
    const titles = sectionTitles();
    expect(titles).toContain('settingsActions.families.resources.reading.title');
    expect(titles).toContain('settingsActions.families.resources.changing.title');
    expect(hasRow('machines.vitals.get')).toBe(true);
    expect(hasRow('machines.storage.trash.move')).toBe(true);
    await renderedScreen!.pressByTestIdAsync('settings-actions:list.related:session.stop');
    expect(capture.routerPush).toHaveBeenCalledWith('/settings/actions/session.stop');
    // One membership per Action: its own row stays in its own category.
    expect(listOptions().filter(option => option.id === 'session.stop')).toHaveLength(1);
  });

  it('uses the same effective Account answers in the picker while keeping its saved choices', async () => {
    const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
    const { ApiTokenGrantEditor } = await import('../apiTokens/grant/ApiTokenGrantEditor');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const id = 'com.acme.a/actions/approve';
    daemonProjection.byMachineId = {
      'machine-a': { phase: 'ready', inputs: { pluginProjectionById: { 'com.acme.a': { pluginId: 'com.acme.a', resources: [],
        actions: [{ id: 'approve', title: 'Approve changes', description: null, icon: null, surfaces: ['api', 'mcp'], placementBindings: [],
          dangerLevel: 'writesLocal' }] } } } },
    };
    const screen = await renderScreen(<ApiTokenGrantEditor value={{ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [id] } }}
      picker="actionList" onPickerChange={() => {}} label="Zed" expiresAt={null} onChange={() => {}} />);
    await act(async () => { administrationTargetSelection.controller.select('machine-a'); });
    const result = () => screen.findByTestId(`api-token-grant-action-result:${id}`)?.props.children;
    const saved = () => screen.findByTestId(`action-picker.mode:${id}:allowed`)?.props.accessibilityState?.checked;
    const showOnly = async (choice: string) => {
      const filters = screen.findAllByType(SelectionList)[0]!.props.filters as readonly { id: string; onChange?: (id: string) => void }[];
      await act(async () => { filters.find(filter => filter.id === 'show-only')!.onChange!(choice); });
    };
    const details = `action-picker.details:${id}`;
    const { RecordFacts } = await import('@/components/ui/lists/RecordFacts');
    const expectDetail = async (value: string) => {
      await screen.pressByTestIdAsync(details);
      const accountAnswers = screen.findAllByType(RecordFacts).find(node => node.props.testID === 'action-picker.details.account');
      expect(accountAnswers?.props.facts).toContainEqual(expect.objectContaining({ key: 'api', value }));
      await screen.pressByTestIdAsync('api-token-grant-actions-picker.details.back');
    };

    expect(screen.findByTestId(details)).not.toBeNull();
    expect(result()).toBe('actionPicker.accountAsks');
    expect(saved()).toBe(true);
    await showOnly('ask');
    await expectDetail('settingsActions.modes.askFirst');

    const before = storage.getState().settings;
    try {
      await act(async () => storage.setState({ settings: {
        ...before, actionsSettingsV1: { ...before.actionsSettingsV1, profileActionDefaults: [{ unlistedDefault: 'off' }] },
      } }));
      await showOnly('off');
      expect(result()).toBe('actionPicker.accountOff');
      expect(saved()).toBe(true);
      await expectDetail('settingsActions.modes.off');
    } finally {
      await act(async () => storage.setState({ settings: before }));
    }
  });

  it('uses the canonical machine selection for contributed-action scoping and never mixes daemon projections', async () => {
    daemonProjection.byMachineId = {
      'machine-a': { phase: 'ready', inputs: { pluginProjectionById: { 'com.acme.a': { pluginId: 'com.acme.a', resources: [],
        actions: [{ id: 'review/a', title: 'Action from machine A', description: null, icon: null, surfaces: ['ui', 'plugin'], placementBindings: [] }] } } } },
      'machine-b': { phase: 'ready', inputs: { pluginProjectionById: { 'com.acme.b': { pluginId: 'com.acme.b', resources: [],
        actions: [{ id: 'review/b', title: 'Action from machine B', description: null, icon: null, surfaces: [], placementBindings: [] }] } } } },
    };
    await renderScreen(<ActionsSettingsView />);
    expect(administrationSelectionCalls).toContainEqual({ selectionKey: 'actions.settings', options: undefined });
    expect(hasRow('com.acme.a/actions/review/a')).toBe(false);
    await act(async () => { administrationTargetSelection.controller.select('machine-a'); });
    expect(hasRow('com.acme.a/actions/review/a')).toBe(true);
    expect(hasRow('com.acme.b/actions/review/b')).toBe(false);
    // The plugin's category leads with its mark, as the page always did.
    expect(renderedScreen!.findByTestId('settings-actions:plugin:com.acme.a:mark')).not.toBeNull();
    await act(async () => { administrationTargetSelection.controller.select('machine-b'); });
    expect(hasRow('com.acme.a/actions/review/a')).toBe(false);
    expect(hasRow('com.acme.b/actions/review/b')).toBe(true);
  });

  it('exposes browser recording attach in action settings now its executor is wired (§3.2)', async () => {
    await renderScreen(<ActionsSettingsView />);
    await search('browser');
    expect(hasRow('browser.recording.attachToComposer')).toBe(true);
    expect(hasRow('browser.recording.start')).toBe(true);
    expect(hasRow('review.start')).toBe(false);
  });

  it('groups actions into runtime family sections with localized headers (§3.3)', async () => {
    await renderScreen(<ActionsSettingsView />);
    await search('browser');
    expect(sectionTitles()).toContain('settingsActions.families.browser.title');
    expect(hasRow('browser.navigate')).toBe(true);
  });

  it('finds an Action by each word of a search, as the page always did', async () => {
    await renderScreen(<ActionsSettingsView />);
    const { findActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
    const title = findActionSpec('review.start')!.title.toLowerCase().split(/\s+/);
    // Two of its words, the other way round: no part of its name holds that phrase.
    await search(`${title.at(-1)} ${title[0]}`);
    expect(hasRow('review.start')).toBe(true);
  });

  it('finds an Action by where it can be called, as the page always did', async () => {
    await renderScreen(<ActionsSettingsView />);
    await search('review.start');
    expect(hasRow('review.start')).toBe(true);
    await search('settingsActions.targets.mcp.title');
    expect(hasRow('review.start')).toBe(true);
  });

  it('opens an Action’s page from its row without touching its switch', async () => {
    await renderScreen(<ActionsSettingsView />);
    await renderedScreen!.pressByTestIdAsync(row('review.start'));
    expect(capture.routerPush).toHaveBeenCalledWith('/settings/actions/review.start');
  });

  it('percent-encodes a qualified contributed action id when opening its detail page', async () => {
    daemonProjection.byMachineId = {
      'machine-a': { phase: 'ready', inputs: { pluginProjectionById: { 'happier.inspector': { pluginId: 'happier.inspector', resources: [],
        actions: [{ id: 'self-check', title: 'Run Inspector self-check', description: 'Checks the Inspector plugin.', icon: null,
          surfaces: ['ui'], placementBindings: ['toolbar'] }] } } } },
    };
    await renderScreen(<ActionsSettingsView />);
    await act(async () => { administrationTargetSelection.controller.select('machine-a'); });
    await renderedScreen!.pressByTestIdAsync(row('happier.inspector/actions/self-check'));
    expect(capture.routerPush).toHaveBeenCalledWith('/settings/actions/happier.inspector%2Factions%2Fself-check');
  });

  it('keeps one control on a phone: the enable switch, while the row still opens the Action', async () => {
    const { Dimensions } = await import('react-native');
    const windowSize = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
    try {
      const screen = await renderScreen(<ActionsSettingsView />);
      expect(await screen.findByTestId('settings-actions:action:review.start:enabled')).toBeTruthy();
      expect(screen.findAllByTestId('settings-actions:action:review.start:configure')).toHaveLength(0);
      await screen.pressByTestIdAsync(row('review.start'));
      expect(capture.routerPush).toHaveBeenCalledWith('/settings/actions/review.start');
    } finally {
      windowSize.mockRestore();
    }
  });

  it('opens the Action from the arrow at the end of its row', async () => {
    const screen = await renderScreen(<ActionsSettingsView />);
    await screen.pressByTestIdAsync('settings-actions:action:review.start:configure');
    expect(capture.routerPush).toHaveBeenCalledWith('/settings/actions/review.start');
  });

  it('shows a row\'s keys only when the Action has some and offers no shortcut control on the row', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { getKeyboardCommand } = await import('@/keyboard/commands');
    expect(getKeyboardCommand('action:review.start')).toBeDefined();
    const before = storage.getState().settings;
    storage.setState({ settings: { ...before, keyboardShortcutOverridesV1: { 'action:review.start': [{ binding: 'mod+alt+r' }] } } });
    try {
      const screen = await renderScreen(<ActionsSettingsView />);
      await screen.findByTestId('settings-actions:action:review.start:enabled');
      expect(screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':shortcut'))).toHaveLength(0);
      const { KeyCombinationHint } = await import('@/components/ui/keyboard/KeyHint');
      const keyed = screen.findAllByType(KeyCombinationHint).map(node => node.props.testID);
      expect(keyed).toContain('settings-actions:action:review.start:keys');
      expect(keyed.length).toBeLessThan(screen.findAll(node => typeof node.props.testID === 'string'
        && /^settings-actions:action:[^:]+:enabled$/.test(node.props.testID)).length);
    } finally {
      storage.setState({ settings: before });
    }
  });

  it('keeps the switch and settings affordance beside each action and the status among its facts', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const before = storage.getState().settings;
    try {
      await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: normalizeActionsSettingsV1({
        v: 1, actions: { 'review.start': { enabled: false } },
      }) } }); });
      const screen = await renderScreen(<ActionsSettingsView />);
      expect(screen.findByTestId('settings-actions:action:review.start:status')).not.toBeNull();
      expect(await screen.findByTestId('settings-actions:action:review.start:configure')).toBeTruthy();
      expect((await screen.findByTestId('settings-actions:action:review.start:enabled'))?.props.accessibilityLabel)
        .toBe(listOptions().find(option => option.id === 'review.start')?.label);
      // Show only › Off in Account settings narrows the list to it.
      expect(screen.findByTestId('settings-actions:list.filter:show-only')).not.toBeNull();
    } finally {
      await act(async () => { storage.setState({ settings: before }); });
    }
  });

  it('filters Account answers without constructing entries for the catalog on a rules edit', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const before = storage.getState().settings;
    const entries = await import('./buildActionSettingsEntries');
    const builds = vi.spyOn(entries, 'buildActionSettingsEntry');
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
      'session.list': { enabled: false },
      'session.status.get': { approvalRequiredSurfaces: ['api'] },
    } });
    try {
      await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: settings } }); });
      const screen = await renderScreen(<ActionsSettingsView />);
      const showOnly = async (choice: string) => {
        const filters = screen.findAllByType(SelectionList)[0]!.props.filters as readonly {
          id: string; onChange: (value: string) => void;
        }[];
        await act(async () => { filters.find(filter => filter.id === 'show-only')!.onChange(choice); });
      };
      builds.mockClear();
      await showOnly('off');
      expect(screen.findByTestId(row('session.list'))).not.toBeNull();
      expect(screen.findByTestId(row('session.status.get'))).toBeNull();
      const offBuilds = builds.mock.calls.length;
      const allCallersOff = normalizeActionsSettingsV1({
        ...settings, actions: { ...settings.actions, 'session.list': {
          enabled: true, disabledSurfaces: Object.keys(getActionSpec('session.list').surfaces),
        } },
      });
      await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: allCallersOff } }); });
      expect(screen.findByTestId(row('session.list'))).not.toBeNull();
      builds.mockClear();
      await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: normalizeActionsSettingsV1({
        ...settings, actions: { ...settings.actions, 'session.list': { enabled: true } },
      }) } }); });
      expect(screen.findByTestId(row('session.list'))).toBeNull();
      const editBuilds = builds.mock.calls.length;
      builds.mockClear();
      await showOnly('ask');
      expect(screen.findByTestId(row('session.status.get'))).not.toBeNull();
      expect(screen.findByTestId(row('session.list'))).toBeNull();
      const askBuilds = builds.mock.calls.length;
      console.log('[account-action-picker] full entries built per Off, toggle under Off, Ask', [offBuilds, editBuilds, askBuilds]);
      expect([offBuilds, editBuilds, askBuilds]).toEqual([0, 0, 0]);
    } finally {
      builds.mockRestore();
      await act(async () => { storage.setState({ settings: before }); });
    }
  });

  it('turns an Action off from its switch; the change redraws that row’s switch and status line only, and keeps every row option', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const beforeSettings = storage.getState().settings;
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
    try {
      await act(async () => { storage.setState({ settings: { ...beforeSettings, actionsSettingsV1: settings } }); });
      const screen = await renderScreen(<ActionsSettingsView />);
      await screen.findByTestId('settings-actions:action:review.start:enabled');
      expect(capture.windowDimensionReads).toBeLessThanOrEqual(2);
      const optionsOf = () => (screen.findAllByType(SelectionList)[0]!.props.rootStep as { sections: readonly { options: readonly unknown[] }[] }).sections[0]!.options;
      const optionsBefore = optionsOf();
      drawn.switches.length = 0;
      drawn.statuses.length = 0;
      await act(async () => {
        storage.setState({ settings: { ...beforeSettings, actionsSettingsV1: normalizeActionsSettingsV1({ ...settings, actions: { ...settings.actions, 'review.start': { enabled: false } } }) } });
      });
      expect(drawn.switches).toEqual(['settings-actions:action:review.start:enabled']);
      expect(drawn.statuses).toEqual(['settings-actions:action:review.start:status']);
      expect(optionsOf()[0]).toBe(optionsBefore[0]);
    } finally {
      await act(async () => { storage.setState({ settings: beforeSettings }); });
    }
  });
});
