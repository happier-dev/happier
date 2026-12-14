import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const { MachinePickerStatusLine } = await import('./MachineSelectionRowAccessory');
const { Text } = await import('@/components/ui/text/Text');

afterEach(() => standardCleanup());

/** What a browser draws of one line of text in its own block: collapsible white space at either end is dropped. */
const drawn = (text: string) => text.replace(/^[ \t\n]+|[ \t\n]+$/gu, '');

// D6-1: each fact is its own block (so a narrow row drops whole facts), and the picker read "Online· macOS".
it('keeps a space on both sides of the dot between the status facts', async () => {
  const screen = await renderScreen(<MachinePickerStatusLine serverId="srv" machineId="machine" parts={['Online', 'macOS', 'Last seen today']} />);
  const line = screen.findAllByType(Text as never).map((node) => drawn(String(node.props.children))).join('');
  expect(line.replaceAll(' ', ' ')).toBe('Online · macOS · Last seen today');
});
