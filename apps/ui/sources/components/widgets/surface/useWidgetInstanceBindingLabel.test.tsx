import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { InputHints } from '@happier-dev/protocol/inputs';
import { createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { storage } from '@/sync/domains/state/storage';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { isWidgetFollowingSurfaceSlot, useWidgetInstanceBindingLabel } from './useWidgetInstanceBindingLabel';
import { useWidgetBindingValueLabels } from './useWidgetBindingValueLabels';
import { readWidgetGroupHeaderBinding } from '../group/widgetGroupInputs';
import { widgetGroupSurfaceContext } from './widgetSurfaceSetup';
import { useWidgetGroupCardSource } from '../group/widgetGroupFollowedInputs';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';

vi.mock('@/sync/sync', async () => ({ sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary() }));

afterEach(() => standardCleanup());

it('omits an unnamed UUID pin from the card header and keeps a labeled pin readable', async () => {
  const value = 'fa23cbbb-40a9-4c55-8189-3acdb9a03f4e';
  const instance = { bindings: { artifactId: { kind: 'value' as const, value } } };
  const field = { path: 'artifactId', title: 'Saved view', widget: 'text' as const };
  const hook = await renderHook(() => ({
    unnamed: useWidgetInstanceBindingLabel(instance, { inputs: { fields: [field] } }),
    named: useWidgetInstanceBindingLabel(instance, { inputs: { fields: [{ ...field, options: [{ value, label: 'Recent orders' }] }] } }),
  }));
  expect(hook.getCurrent()).toEqual({ unnamed: null, named: 'Recent orders' });
});

it('redacts private Session pin labels on sharing push without changing the binding and restores them', async () => {
  const previous = storage.getState();
  const session = createSessionFixture({ id: 'private-pin', serverId: 'home', metadata: { name: 'Secret invoices', path: '/private', host: 'host' } });
  const bindings = { selected: { kind: 'value' as const, value: { serverId: 'home', sessionId: session.id } } };
  storage.setState({ sessions: { [session.id]: session }, settings: { ...previous.settings,
    sessionListHiddenTagIdsWhileRecording: { home: ['secret'] } }, sessionOrganizationTagAssignmentsBySessionKey: {
      [buildSessionOrganizationSessionKey('home', session.id)]: { sessionId: session.id, tagIds: ['secret'] },
    } });
  const hook = await renderHook(() => useWidgetBindingValueLabels(bindings, { sessionInputPath: 'selected' }));
  try {
    expect(hook.getCurrent().selected).toBe('Secret invoices');
    await act(async () => setScreenSharingPrivacyActive(true));
    expect(hook.getCurrent().selected).toBeNull();
    expect(bindings.selected.value.sessionId).toBe(session.id);
    await act(async () => setScreenSharingPrivacyActive(false));
    expect(hook.getCurrent().selected).toBe('Secret invoices');
  } finally { await hook.unmount(); setScreenSharingPrivacyActive(false); storage.setState(previous, true); }
});

it('names machine pins from the exact Home inventory and updates their live display name', async () => {
  const previous = storage.getState();
  const machine = createMachineFixture({ id: 'shared-id', metadata: { ...createMachineFixture().metadata!, displayName: 'My workstation' } });
  let unrelatedActiveRowsRead = 0;
  const activeMachines = {
    get unrelated() {
      unrelatedActiveRowsRead += 1;
      return { ...machine, id: 'unrelated' };
    },
  };
  try {
    storage.setState({ machines: activeMachines, machineListByServerId: { home: [machine], other: [{ ...machine,
      metadata: { ...machine.metadata!, displayName: 'Another Home workstation' } }] }, machineListStatusByServerId: { home: 'idle', other: 'idle' } });
    unrelatedActiveRowsRead = 0;
    const candidate = { inputs: { fields: [{ path: 'machine', title: 'Machine', widget: 'select' as const,
      inputType: { hostType: 'machine' as const } }] } };
    const hook = await renderHook(() => useWidgetInstanceBindingLabel({ bindings: {
      machine: { kind: 'value', value: { serverId: 'home', machineId: machine.id } },
    } }, candidate));
    expect(hook.getCurrent()).toBe('My workstation');
    await act(async () => storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId,
      home: [{ ...machine, metadata: { ...machine.metadata!, displayName: 'Renamed workstation' } }] } }));
    expect(hook.getCurrent()).toBe('Renamed workstation');
    await hook.unmount();
    expect(unrelatedActiveRowsRead).toBe(0);
  } finally { storage.setState(previous, true); }
});

it('names declared Session pins and group followers by their exact Home-qualified Session, and checkout pins by the workspace owner', async () => {
  const fields: InputHints['fields'] = [{ path: 'session', title: 'Session', widget: 'json', inputType: { hostType: 'session' } },
    { path: 'checkout', title: 'Checkout', widget: 'json', inputType: { hostType: 'workspace' } }];
  const session = createSessionFixture({ id: 'B', serverId: 'home', metadata: { path: '/repo', host: 'host', name: 'Review invoices' } });
  storage.setState({ sessions: { ...storage.getState().sessions, B: session } });
  const context = { session: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'B' } },
    checkout: { kind: 'value' as const, value: { serverId: 'home', id: 'checkout', machineId: 'machine', rootPath: 'C:\\work\\happier', createdAtMs: 0 } } };
  const native = { inputs: { fields: [fields[0]!] } };
  const hook = await renderHook(() => useWidgetInstanceBindingLabel({ bindings: { session: context.session } }, native));
  expect(hook.getCurrent()).toBe('Review invoices');
  const checkout = await renderHook(() => useWidgetInstanceBindingLabel({ bindings: { checkout: context.checkout } }, { inputs: { fields: [fields[1]!] } }));
  expect(checkout.getCurrent()).toBe('happier');
  const groupLabels = await renderHook(() => useWidgetBindingValueLabels(context, { inputs: { fields } }));
  const labels = groupLabels.getCurrent();
  expect(labels).toEqual({ session: 'Review invoices', checkout: 'happier' });
  const declarations = fields.map(field => ({ field, slot: field.path, sessionTarget: field.path === 'session' }));
  const readings = { fields: declarations, labels, byChild: new Map([['child', [declarations[0]!]]]) };
  expect(readWidgetGroupHeaderBinding(context, readings)?.value).toBe('Review invoices');
  const follower = await renderHook(() => useWidgetGroupCardSource({
    v: 1, id: 'child', definition: { kind: 'builtin', id: 'fixture' }, bindings: { session: { kind: 'context', slot: 'session' } },
  }, native, {}, { kind: 'home' }, context, readings));
  expect(follower.getCurrent()?.value).toBe('Review invoices');
  expect(widgetGroupSurfaceContext({}, context, readings).slots?.checkout?.value?.label).toBe('happier');
  await act(async () => storage.setState({ sessions: { ...storage.getState().sessions, B: { ...session, serverId: 'other', metadata: { ...session.metadata!, name: 'Other Home' } } } }));
  await hook.rerender();
  expect(hook.getCurrent()).toBeNull();
  await groupLabels.rerender();
  expect(readWidgetGroupHeaderBinding(context, { ...readings, labels: groupLabels.getCurrent() })?.value).toBe('happier');
});

it('opens the current checkout label after reveal without projecting workspace rows while covered', async () => {
  const previous = storage.getState();
  const scope = { serverId: 'home', accountId: 'widget-account' };
  const ref = { id: 'checkout', serverId: 'home', machineId: 'machine', rootPath: '/release', createdAtMs: 1 };
  const fields: InputHints['fields'] = [{ path: 'checkout', title: 'Checkout', widget: 'json', inputType: { hostType: 'workspace' } }];
  const bindings = { checkout: { kind: 'value' as const, value: ref } };
  let observed: string | null | undefined;
  let rowsRead = 0;
  function Widget() {
    observed = useWidgetInstanceBindingLabel({ bindings }, { inputs: { fields } });
    return null;
  }
  const scene = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
    <Widget />
  </PluginSurfaceFocusEligibilityProvider>;
  const publish = (label: string) => {
    const snapshot = createProjectAccountRowsFixture(scope, { workspaceRefs: [{ ...ref, label }] });
    storage.setState({ profileScope: scope, projectAccountRows: { ...snapshot, get workspaceRefs() {
      rowsRead += 1;
      return snapshot.workspaceRefs;
    } } });
  };
  publish('Original checkout');
  const screen = await renderScreen(scene(true));
  try {
    expect(observed).toBe('Original checkout');
    await screen.update(scene(false));
    const before = rowsRead;
    await act(async () => publish('Renamed checkout'));
    expect(rowsRead - before).toBe(0);
    await screen.update(scene(true));
    expect(observed).toBe('Renamed checkout');
  } finally { await screen.unmount(); storage.setState(previous, true); }
});

it('retains an installed descriptor explicit Session target even without field hints', async () => {
  const session = createSessionFixture({ id: 'installed', serverId: 'home', metadata: { path: '/repo', host: 'host', name: 'Installed Session' } });
  storage.setState({ sessions: { ...storage.getState().sessions, installed: session } });
  const hook = await renderHook(() => useWidgetInstanceBindingLabel({ bindings: {
    selected: { kind: 'value', value: { serverId: 'home', sessionId: 'installed' } },
  } }, { sessionInputPath: 'selected' }));
  expect(hook.getCurrent()).toBe('Installed Session');
});

const label = async (
  inputs: InputHints,
  bindings: Record<string, { kind: 'value'; value: string }>,
) =>
  (
    await renderHook(() =>
      useWidgetInstanceBindingLabel({ bindings }, { inputs }),
    )
  ).getCurrent();

it('names a copy by its chosen option words or its typed text, never by a stored machine value', async () => {
  const choice: InputHints = {
    fields: [
      {
        path: 'costBasis',
        widget: 'select',
        title: 'Cost',
        options: [
          { value: 'auto', label: 'Automatic' },
          { value: 'reported', label: 'Reported' },
        ],
      },
    ],
  };
  expect(
    await label(choice, { costBasis: { kind: 'value', value: 'auto' } }),
  ).toBe('Automatic');
  // A stored choice whose words are not known here leaves the slot to the widget's own source.
  expect(
    await label(choice, { costBasis: { kind: 'value', value: 'estimated' } }),
  ).toBeNull();
  const sourced: InputHints = {
    fields: [
      {
        path: 'repository',
        widget: 'select',
        title: 'Repository',
        optionsSourceId: 'acme.repositories',
      },
    ],
  };
  expect(
    await label(sourced, {
      repository: { kind: 'value', value: 'repo_01HZX' },
    }),
  ).toBeNull();
  const typed: InputHints = {
    fields: [{ path: 'branch', widget: 'text', title: 'Branch' }],
  };
  expect(await label(typed, { branch: { kind: 'value', value: 'main' } })).toBe(
    'main',
  );
});

it('does not name a copy by a typed filesystem path, which is a location and not a name', async () => {
  const typed: InputHints = { fields: [{ path: 'directory', widget: 'text', title: 'Directory' }] };
  for (const path of ['/home/happier/happier-dev/packages', '~/work/happier', 'C:\\Users\\alice\\work', '\\\\server\\share'])
    expect(await label(typed, { directory: { kind: 'value', value: path } })).toBeNull();
  expect(await label(typed, { directory: { kind: 'value', value: 'happier-dev' } })).toBe('happier-dev');
});

it('resolves a JSON choice by the canonical option identity rather than raw object names', async () => {
  const inputs: InputHints = { fields: [{ path: 'filter', title: 'Filter', widget: 'json', options: [
    { value: { name: 'stored-id', period: 'month' }, label: 'Monthly costs' },
  ] }] };
  const hook = await renderHook(() => useWidgetInstanceBindingLabel({ bindings: {
    filter: { kind: 'value', value: { period: 'month', name: 'stored-id' } },
  } }, { inputs }));
  expect(hook.getCurrent()).toBe('Monthly costs');
});

it('tells a copy that follows its surface slot from one pinned to a value, so a page that names its slot can leave it out', () => {
  const context = { slots: { checkout: { label: 'This checkout', value: { value: 'wr_1', label: 'main' } } } };
  expect(isWidgetFollowingSurfaceSlot({ bindings: { target: { kind: 'context', slot: 'checkout' } } }, context)).toBe(true);
  expect(isWidgetFollowingSurfaceSlot({ bindings: { target: { kind: 'value', value: 'wr_2' } } }, context)).toBe(false);
  // A slot the surface does not offer is not "its own".
  expect(isWidgetFollowingSurfaceSlot({ bindings: { target: { kind: 'context', slot: 'filter' } } }, context)).toBe(false);
  expect(isWidgetFollowingSurfaceSlot({ bindings: { target: { kind: 'context', slot: 'checkout' } } }, {})).toBe(false);
});
