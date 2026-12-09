import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { SelectionListFilterChip } from './SelectionListFilterChips';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

it('names itself when it has no value yet, never an icon and a chevron alone', async () => {
  const screen = await renderScreen(<SelectionListFilterChip filter={{
    id: 'run-on', testID: 'run-on', label: 'Run on', muted: true, open: false, onOpenChange: () => {},
    renderPopoverContent: () => null,
  }} />);
  expect(screen.findAll((node) => node.props.children === 'Run on').length).toBeGreaterThan(0);
});

it('shows the value, not its own name, once it has one', async () => {
  const screen = await renderScreen(<SelectionListFilterChip filter={{
    id: 'run-on', testID: 'run-on', label: 'Run on', valueLabel: 'nl2', open: false, onOpenChange: () => {},
    renderPopoverContent: () => null,
  }} />);
  expect(screen.findAll((node) => node.props.children === 'nl2').length).toBeGreaterThan(0);
  expect(screen.findAll((node) => node.props.children === 'Run on')).toHaveLength(0);
});

it('projects chooser content on first open only, keeping the closed selected label', async () => {
  let chooserReads = 0;
  const options = Array.from({ length: 400 }, (_, index) => ({
    id: `choice-${index}`, label: `Choice ${index}`,
    get subtitle() { chooserReads++; return 'Chooser description'; },
  }));
  const onChange = vi.fn();
  const compose = (open: boolean) => <SelectionListFilterChip filter={{
    id: 'choices', testID: 'choices', label: 'Machine', open, onChange, selectedId: 'choice-0', options,
  }} />;
  const screen = await renderScreen(compose(false));
  expect(screen.getTextContent()).toContain('Choice 0');
  expect.soft(chooserReads, 'closed chooser projections').toBe(0);
  await screen.update(compose(true));
  expect(chooserReads).toBeGreaterThan(0);
});
