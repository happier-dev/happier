import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { useUnistyles } from 'react-native-unistyles';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { SelectionListFilterChip } from './SelectionListFilterChips';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

it('draws an on chip exactly as wide as an off one: the fill says it is on, a glyph would push its neighbours', async () => {
  const chip = (selected: boolean) => ({ id: 'failed', testID: 'chip', label: 'Failed', valueLabel: 'Failed', selected, onToggle: () => {} });
  const on = await renderScreen(<SelectionListFilterChip filter={chip(true)} />);
  expect(on.findByTestId('chip')?.props['aria-checked']).toBe(true);
  expect(on.findAll((node) => node.props.name === 'check')).toHaveLength(0);
});

it('announces the chooser as a listbox', async () => {
  const screen = await renderScreen(<SelectionListFilterChip filter={{ id: 'scope', testID: 'scope', label: 'Scope', selectedId: 'a', options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Bravo' }], onChange: () => {} }} />);
  expect(screen.findByTestId('scope')?.props['aria-haspopup']).toBe('listbox');
});

it('draws every part of an on chip in the paper ink of its slab: icon, name, value, qualifier and note', async () => {
  // The pattern-capture participant chip with Ask each run on carries all of them. Its glyph is a caller's Icon in
  // the default secondary ink, which Icon resolves through the containing ink (as this probe does).
  const screen = await renderScreen(<SelectionListFilterChip filter={{
    id: 'ask', testID: 'chip', label: 'Ask each run', valueLabel: 'On', showLabel: true, valueQualifier: 'Reviewer',
    note: '2 agents', count: '3', icon: <GlyphInkProbe />, selected: true, onToggle: () => {},
  }} />);
  const inkOf = (text: string) => {
    const host = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.children === text);
    expect(host.length).toBeGreaterThan(0);
    return flattenTestStyle(host[0]!.props.style).color;
  };
  const paper = inkOf('On');
  expect(paper).toBeDefined();
  for (const text of ['Ask each run', '· Reviewer', '2 agents']) expect(inkOf(text)).toBe(paper);
  expect(probedGlyphInk).toBe(paper);
});

let probedGlyphInk: string | undefined;
function GlyphInkProbe() {
  const { theme } = useUnistyles();
  probedGlyphInk = useGlassBackedInk()(theme.colors.text.secondary);
  return null;
}
