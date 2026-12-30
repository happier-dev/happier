import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';

import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, options) => key === 'projectWorkers.defaultSummary' && options ? `${key} ${JSON.stringify(options)}` : key,
  }),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

type Row = Readonly<{
  revision: number;
  value: WorkspaceExecutionSettingsV1;
}> | null;

/**
 * The Home's real workspace execution-config HTTP routes (Plain Account): one in-memory row with the
 * route's own revision compare-and-set. Everything above it — Action policy, the semantic client,
 * compare/rebase and the settings surface — is the production path.
 */
function createExecutionConfigHome() {
  let row: Row = null;
  const writes: WorkspaceExecutionSettingsV1[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  return {
    read: () => row,
    writes,
    replace(next: Row) {
      row = next;
    },
    handle: async (
      path: string,
      init?: RequestInit,
    ): Promise<Response | null> => {
      if (path === '/v1/projects/execution/config/read') {
        return json(
          row
            ? {
                status: 'present',
                revision: row.revision,
                content: { t: 'plain', v: row.value },
              }
            : { status: 'absent' },
        );
      }
      if (path === '/v1/projects/execution/config/mutate') {
        const request = JSON.parse(String(init?.body)) as {
          expectedRevision: number | 'absent';
          content: { t: 'plain'; v: WorkspaceExecutionSettingsV1 } | null;
        };
        const current = row ? row.revision : 'absent';
        if (request.expectedRevision !== current)
          return json(
            { status: 'conflict', revision: row ? row.revision : -1 },
            409,
          );
        const revision = (row?.revision ?? 0) + 1;
        if (request.content) {
          writes.push(request.content.v);
          row = { revision, value: request.content.v };
        }
        return json({ status: 'updated', revision, cursor: revision });
      }
      return null;
    },
  };
}

let fixture:
  | Awaited<ReturnType<typeof createPlainArtifactHomeFixture>>
  | undefined;
afterEach(async () => {
  await fixture?.dispose();
  fixture = undefined;
  vi.restoreAllMocks();
});

const base: WorkspaceExecutionSettingsV1 = {
  enabled: false,
  unavailable: 'ask',
  allowAdHoc: false,
  scriptOverrides: {},
  services: {},
};

async function setup(
  options: Readonly<{ askFirst?: boolean; row?: Row; mounted?: boolean }> = {},
) {
  const home = createExecutionConfigHome();
  home.replace(options.row ?? null);
  fixture = await createPlainArtifactHomeFixture(
    'https://worker-settings.test',
    { handleRequest: home.handle, currentAccount: true },
  );
  if (options.askFirst === true) {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const settingsScope = storage.getState().settingsScope;
    if (!settingsScope) throw new Error('expected_settings_scope');
    storage.getState().applySettingsForScope(settingsScope, settingsParse({ ...storage.getState().settings,
      actionsSettingsV1: { v: 1, actions: { 'projects.worker.preferences.set': { approvalRequiredSurfaces: ['ui'] } } },
    }), (storage.getState().settingsVersion ?? 0) + 1);
  } else {
    // Ask first is the Action default; these cases waive it in the Account's canonical settings.
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const settingsScope = storage.getState().settingsScope;
    if (!settingsScope) throw new Error('expected_settings_scope');
    storage.getState().applySettingsForScope(settingsScope, settingsParse({ ...storage.getState().settings,
      actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.worker.preferences.set': ['ui'], 'projects.worker.preferences.reset': ['ui'] } },
    }), (storage.getState().settingsVersion ?? 0) + 1);
  }
  const workspace = {
    serverId: fixture.home.id,
    workspaceId: 'checkout',
    machineId: 'devbox',
    rootPath: '/src/happier',
  };
  const { WorkspaceWorkerSettings, useWorkspaceWorkerPreference } = await import('./WorkspaceWorkerSettings');
  const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
  let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
  let backCount = 0;
  function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
  function Body() {
    const preference = useWorkspaceWorkerPreference(workspace);
    return <WorkspaceWorkerSettings
      testID="workers"
      workspace={workspace}
      preference={preference}
      scripts={[
        { name: 'test', portable: true },
        { name: 'lint', portable: false },
      ]}
      onBack={() => { backCount++; }}
    />;
  }
  const screen = await renderScreen(
    options.mounted ? <><Observe /><Body /></> : <Body />,
    options.mounted ? { wrapper: await createMountedCurrentUiContextWrapper() } : undefined,
  );
  await vi.waitFor(() =>
    expect(screen.findByTestId('workers.adHoc.switch')).toBeTruthy(),
  );
  return { home, screen, getReader: () => reader!, backCount: () => backCount };
}

describe('Workspace worker settings through the preference Actions', () => {
  it('publishes only back and a visible discard draft, with no preference commands', async () => {
    const { home, screen, getReader, backCount } = await setup({ row: { revision: 3, value: base }, mounted: true });
    try {
    const reader = getReader();
    const titles = () => reader.readCurrentUiContext()!.commands.map(command => command.title);
    expect(titles()).toEqual(['projectWorkers.backToScripts']);
    const backAddress = reader.readCurrentUiContext()!.commands[0]!.id;
    const invoke = async (address: string) => {
      const resolved = reader.resolveCurrentUiCommand(address)!;
      const command = resolved.command;
      if (command.kind !== 'hostLocal') throw new Error('expected_local');
      await act(async () => { await command.invoke({ signal: resolved.retirementSignal, context: { surface: 'agent' } }); });
    };
    await invoke(backAddress);
    await screen.pressByTestIdAsync('workers.back');
    expect(backCount()).toBe(2);
    home.replace({ revision: 4, value: { ...base, unavailable: 'fail' } });
    await act(async () => { screen.findByTestId('workers.adHoc.switch')!.props.onValueChange(true); });
    await vi.waitFor(() => expect(titles()).toEqual(['projectWorkers.backToScripts', 'projectWorkers.draftDiscard']));
    const discard = reader.readCurrentUiContext()!.commands[1]!.id;
    await invoke(discard);
    expect(screen.findByTestId('workers.draft.discard')).toBeNull();
    expect(titles()).toEqual(['projectWorkers.backToScripts']);
    expect(reader.resolveCurrentUiCommand(discard)).toBeNull();
    expect(home.writes).toEqual([]);
    await screen.unmount();
    expect(reader.resolveCurrentUiCommand(backAddress)).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('saves the next preference against the observed absent row and shows it only once applied', async () => {
    const { home, screen } = await setup();
    expect(screen.findAllByTestId('workers.adHoc.switch')[0]?.props.value).toBe(
      false,
    );
    await act(async () => {
      screen.findAllByTestId('workers.adHoc.switch')[0]?.props.onValueChange(true);
    });
    await vi.waitFor(() =>
      expect(screen.findAllByTestId('workers.adHoc.switch')[0]?.props.value).toBe(
        true,
      ),
    );
    expect(home.writes, JSON.stringify(fixture?.requests)).toEqual([{ ...base, allowAdHoc: true }]);
  });

  it('keeps the current value and asks for review when the same setting changed elsewhere', async () => {
    const { home, screen } = await setup({ row: { revision: 3, value: base } });
    // Another device saves a different value for the same finite entry after this screen read revision 3.
    home.replace({
      revision: 4,
      value: { ...base, allowAdHoc: true, unavailable: 'fail' },
    });
    await act(async () => {
      screen.findAllByTestId('workers.adHoc.switch')[0]?.props.onValueChange(true);
    });
    await vi.waitFor(() =>
      expect(screen.findAllByTestId('workers.notice')[0]?.props.title).toBe(
        'projectWorkers.changed',
      ),
    );
    expect(home.read()).toEqual({
      revision: 4,
      value: { ...base, allowAdHoc: true, unavailable: 'fail' },
    });
    expect(home.writes).toEqual([]);
    // The intended edit is kept with a way to retry it against the current value, or to drop it.
    expect(screen.findByTestId('workers.draft.retry')).toBeTruthy();
    await screen.pressByTestIdAsync('workers.draft.discard');
    await vi.waitFor(() => expect(screen.findByTestId('workers.notice')).toBeNull());
    expect(home.writes).toEqual([]);
  });

  it('retries the ad hoc change while keeping the fallback saved elsewhere', async () => {
    const { home, screen } = await setup({ row: { revision: 3, value: base } });
    home.replace({ revision: 4, value: { ...base, unavailable: 'fail' } });
    await act(async () => { screen.findByTestId('workers.adHoc.switch')!.props.onValueChange(true); });
    await vi.waitFor(() => expect(screen.findByTestId('workers.draft.retry')).toBeTruthy());
    await screen.pressByTestIdAsync('workers.draft.retry');
    await vi.waitFor(() => expect(home.read()).toEqual({
      revision: 5, value: { ...base, allowAdHoc: true, unavailable: 'fail' },
    }));
    expect(home.writes).toHaveLength(1);
  });

  it('offers primary-only scripts no worker choice and resets a script to Default without touching others', async () => {
    const { home, screen } = await setup({
      row: {
        revision: 1,
        value: {
          ...base,
          scriptOverrides: { test: 'workers', release: 'primary' },
        },
      },
    });
    expect(screen.findAllByTestId('workers.script:lint:workers')).toHaveLength(
      0,
    );
    expect(screen.findByTestId('workers.script:lint')).toBeTruthy();
    await screen.pressByTestIdAsync('workers.script:test:default');
    await vi.waitFor(() => expect(home.writes, JSON.stringify(fixture?.requests)).toHaveLength(1));
    expect(home.writes[0]?.scriptOverrides).toEqual({ release: 'primary' });
  });

  it('asks before an Ask-first change, writes nothing until Yes, and treats No as no failure', async () => {
    const { home, screen } = await setup({ askFirst: true });
    const value = () => screen.findAllByTestId('workers.adHoc.switch')[0]?.props.value;
    const allowAdHoc = async () => act(async () => {
      screen.findAllByTestId('workers.adHoc.switch')[0]?.props.onValueChange(true);
    });
    const declined = holdNativeConfirmation();
    await allowAdHoc();
    await vi.waitFor(() => expect(declined.presented).toHaveLength(1));
    expect(home.writes).toEqual([]);
    await act(async () => { declined.settle(false); });
    await vi.waitFor(() => expect(value()).toBe(false));
    expect(screen.findAllByTestId('workers.notice')).toHaveLength(0);
    expect(home.writes).toEqual([]);

    const approved = holdNativeConfirmation();
    await allowAdHoc();
    await vi.waitFor(() => expect(approved.presented).toHaveLength(1));
    await act(async () => { approved.settle(true); });
    await vi.waitFor(() => expect(home.writes).toHaveLength(1));
    await vi.waitFor(() => expect(value()).toBe(true));
  });

  it('resets through the waived dangerous Action without an unconditional local confirmation', async () => {
    const { home, screen } = await setup({ row: { revision: 2, value: { ...base, allowAdHoc: true } } });
    await screen.pressByTestIdAsync('workers.reset');
    await vi.waitFor(() => expect(home.writes).toEqual([base]));
  });

  it('shows destinationMissing instead of empty interpolation when the saved destination is gone', async () => {
    const { screen } = await setup({
      row: {
        revision: 2,
        value: {
          ...base,
          enabled: true,
          destination: { kind: 'machine', machineId: 'deleted-worker' },
        },
      },
    });
    await act(async () => {
      storage.getState().applyMachines([], true, { sourceServerId: fixture!.home.id });
      storage.getState().markMachineListSettled(fixture!.home.id);
    });
    const scriptRow = screen.findByTestId('workers.script:test');
    expect(scriptRow?.props.subtitle).toBe('projectWorkers.defaultSummary {"destination":"projectWorkers.destinationMissing"}');
    await screen.unmount();
  });
});
