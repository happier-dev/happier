import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveKeyboardCommands } from '../../../apps/ui/sources/keyboard/commands.ts';
import { collectUiKeyboardReachability, collectKeyboardPaletteParity, readMainDestinationFiles, readUiActionParitySources } from './uiActionParity.ts';

test('keyboard parity reports absent catalog Actions and default commands, including untitled commands', () => {
  assert.deepEqual(collectKeyboardPaletteParity([
    { id: 'demo.edit', surfaces: { ui: true } },
    { id: 'demo.private', surfaces: { ui: false } },
  ], [{ id: 'open', defaultBinding: { binding: 'F2' } }, { id: 'optional' }], []), [
    { code: 'action_palette_missing', operation: 'demo.edit' },
    { code: 'command_title_missing', operation: 'open' },
    { code: 'command_palette_missing', operation: 'open' },
  ]);
  assert.deepEqual(collectKeyboardPaletteParity([{ id: 'demo.edit', surfaces: { ui: true } }],
    [{ id: 'open', settingsTitleKey: 'common.open', defaultBindings: [{ binding: 'F2' }] }],
    [{ id: 'open' }, { id: 'action:demo.edit', actionSpecId: 'demo.edit' }]), []);
});

test('current shared controls and main destinations introduce no new keyboard reachability violations', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const files = readUiActionParitySources(root);
  const destinations = readMainDestinationFiles(files);
  assert.ok(destinations.length > 0);
  const violations = collectUiKeyboardReachability(files, {
    boundCommandIds: resolveKeyboardCommands().filter(command => command.defaultBinding || command.defaultBindings?.length).map(command => command.id),
    destinationFiles: destinations,
  });
  if (process.env.KBD_REACH_RECORD) console.log('KBD_SOURCE_VIOLATIONS ' + JSON.stringify(violations));
  const baseline: { source: typeof violations } = JSON.parse(readFileSync(new URL('./uiKeyboardReachabilityBaseline.json', import.meta.url), 'utf8'));
  const key = ({ filePath, code, operation }: typeof violations[number]) => `${filePath}:${code}:${operation}`;
  const allowed = baseline.source.map(key);
  const added = violations.filter(violation => {
    const position = allowed.indexOf(key(violation));
    if (position < 0) return true;
    allowed.splice(position, 1);
    return false;
  });
  assert.deepEqual(added, []);
});

test('source walker follows aliased controls, handler wiring and destination components', () => {
  const files = [
    { filePath: 'apps/ui/sources/components/Screen.tsx', content: `
      import { IconButton as Tool } from '@/components/ui/buttons/IconButton';
      import { Pressable } from 'react-native';
      import { Body } from './Body';
      const open = () => keyboard.execute('open');
      const create = () => navigate('/new');
      useKeyboardShortcutHandlers({ 'open': create });
      export default function Screen() { return <><Tool onPress={open} />
        <Tool accessibilityLabel="Open" shortcutCommandId="open" onPress={open} />
        <Pressable onPress={() => keyboard.execute('open')}><Icon /></Pressable>
        <Pressable onPress={open}><Text>Open</Text></Pressable>
        <Tool accessibilityLabel="Create" onPress={create} /><Body /></>; }
    ` },
    { filePath: 'apps/ui/sources/components/Body.tsx', content: `
      export function Body() { const region = usePaneRegionFocusBoundary('main'); return <View {...region} />; }
    ` },
    { filePath: 'apps/ui/sources/components/Empty.tsx', content: 'export default function Empty() { return <View />; } function Unused() { return <DestinationContentRegion />; }' },
    { filePath: 'apps/ui/sources/components/ui/buttons/IconButton.tsx', content: 'export function IconButton() {}' },
  ];
  const findings = collectUiKeyboardReachability(files, {
    boundCommandIds: ['open'], destinationFiles: [files[0].filePath, files[2].filePath],
  });
  assert.deepEqual(findings.map(({ code }) => code), [
    'control_label_missing', 'control_shortcut_missing', 'control_label_missing',
    'control_shortcut_missing', 'control_shortcut_missing', 'control_shortcut_missing', 'destination_region_missing',
  ]);
});
