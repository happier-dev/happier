import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { buildAgentInputPlacementDescriptors } from '@/components/sessions/agentInput/controls/buildAgentInputPlacementDescriptors';
import { resolveAgentInputControlLines } from '@/components/sessions/agentInput/controls/resolveAgentInputControlLines';
import { buildCollapsedExtraControlActions } from '@/components/sessions/agentInput/controls/buildCollapsedExtraControlActions';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

const { createApprovalProfileComposerChip } = await import('./createApprovalProfileComposerChip');
const profiles = [{ id: 'custom:careful', name: 'Careful agent' }];
const ctx = { chipStyle: () => ({}), iconColor: '#000', showLabel: true, textStyle: {}, countTextStyle: {} } as never;

it('puts the default profile in the + menu and keeps its detail cold until opened', () => {
  const readProfile = vi.fn(() => 'Careful agent');
  const requestCatalog = vi.fn(async () => {});
  const chip = createApprovalProfileComposerChip({ value: undefined, explicitlySelected: false,
    profiles: [{ id: 'custom:careful', get name() { return readProfile(); } }],
    machineDefault: { profile: null }, ready: true, requestCatalog, onChange: () => {} });
  expect(readProfile).toHaveBeenCalledTimes(0);
  const controls = buildAgentInputPlacementDescriptors({ coreControls: [], chips: [chip] });
  expect(resolveAgentInputControlLines({ controls })).toMatchObject({ primary: [], collapsed: ['approvalProfile'] });
  const openCollapsedOptionsPopover = vi.fn();
  const actions = buildCollapsedExtraControlActions({
    chips: [chip], tint: '#fff', dismiss: () => {}, blurInput: () => {}, openCollapsedOptionsPopover,
  });
  expect(requestCatalog).toHaveBeenCalledTimes(0);
  expect(readProfile).toHaveBeenCalledTimes(0);
  actions.approvalProfile![0]!.onPress?.();
  expect(requestCatalog).toHaveBeenCalledOnce();
  expect(openCollapsedOptionsPopover).toHaveBeenCalledWith(chip.key);
  const popover = chip.collapsedOptionsPopover;
  const step = popover?.presentation === 'list' ? popover.buildRootStep?.() : undefined;
  expect(step?.sections[0]).toMatchObject({ options: expect.arrayContaining([{ id: 'custom:careful', label: 'Careful agent', onSelect: expect.any(Function) }]) });
  expect(readProfile).toHaveBeenCalledOnce();
});

it('applies Account settings and inheritance while the catalog is cold', () => {
  const onChange = vi.fn();
  const chip = createApprovalProfileComposerChip({ value: 'custom:careful', explicitlySelected: true, profiles,
    machineDefault: null, ready: false, onChange });
  const popover = chip.collapsedOptionsPopover;
  const section = popover?.presentation === 'list' ? popover.buildRootStep?.().sections[0] : undefined;
  if (section?.kind !== 'static') throw new Error('Expected the profile choices');
  for (const id of ['account_settings', 'inherit', 'custom:careful']) {
    const option = section.options.find(choice => choice.id === id);
    if (!option?.onSelect) throw new Error('Expected the profile option');
    option.onSelect();
  }
  expect(onChange.mock.calls).toEqual([[null], [undefined]]);
});

it('shows the chosen profile on the chip', async () => {
  const chip = createApprovalProfileComposerChip({ value: 'custom:careful', explicitlySelected: true, profiles, machineDefault: null, ready: true, onChange: () => {} });
  const controls = buildAgentInputPlacementDescriptors({ coreControls: [], chips: [chip] });
  expect(resolveAgentInputControlLines({ controls })).toMatchObject({ primary: ['approvalProfile'], collapsed: [] });
  const screen = await renderScreen(<>{chip.render(ctx)}</>);
  expect(screen.getTextContent()).toMatch(/Careful agent/);
});

it('shows a confirmed missing selection while the unopened catalog remains cold', async () => {
  const chip = createApprovalProfileComposerChip({ value: 'removed-profile', explicitlySelected: true, profiles: [], machineDefault: null,
    ready: false, displayReady: true, onChange: () => {} });
  const screen = await renderScreen(<>{chip.render(ctx)}</>);
  expect(screen.getTextContent()).toMatch(/deletedName|Deleted profile/);
});

it('keeps an inherited profile in overflow and pins a deliberate Account-settings override', () => {
  const placement = (value: string | null, explicitlySelected: boolean) => resolveAgentInputControlLines({
    controls: buildAgentInputPlacementDescriptors({ coreControls: [], chips: [createApprovalProfileComposerChip({
      value, explicitlySelected, profiles, machineDefault: { profile: profiles[0]! }, ready: true, onChange: () => {},
    })] }),
  });
  expect(placement('custom:careful', false).collapsed).toEqual(['approvalProfile']);
  expect(placement(null, true).primary).toEqual(['approvalProfile']);
});
