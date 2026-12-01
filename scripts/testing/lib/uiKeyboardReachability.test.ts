import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveKeyboardCommands } from '../../../apps/ui/sources/keyboard/commands.ts';
import { collectUiKeyboardReachability, collectKeyboardPaletteParity, readMainDestinationFiles, readUiActionParitySources } from './uiActionParity.ts';

test('keyboard parity reports absent catalog Actions and default commands, including untitled commands', () => {
  assert.deepEqual(collectKeyboardPaletteParity([
    { id: 'demo.edit', surfaces: { ui: true }, placements: ['command_palette'] },
    { id: 'demo.private', surfaces: { ui: false } },
  ], [{ id: 'open', defaultBinding: { binding: 'F2' } }, { id: 'optional', settingsTitleKey: 'common.open' }], []), [
    { code: 'action_palette_missing', operation: 'demo.edit' },
    { code: 'command_title_missing', operation: 'open' },
    { code: 'command_palette_missing', operation: 'open' },
    { code: 'command_palette_missing', operation: 'optional' },
  ]);
  assert.deepEqual(collectKeyboardPaletteParity([{ id: 'demo.edit', surfaces: { ui: true }, placements: ['command_palette'] }],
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


test('palette eligibility follows catalog placement, retaining parameterized palette Actions', () => {
  assert.deepEqual(collectKeyboardPaletteParity([
    { id: 'targeted', surfaces: { ui: true }, placements: [] },
    { id: 'agent', surfaces: { ui: false }, placements: ['command_palette'] },
    { id: 'picker', surfaces: { ui: true }, placements: ['command_palette'] },
  ], [], []), [{ code: 'action_palette_missing', operation: 'picker' }]);
});

test('decorative controls and empty callback aliases do not require labels or shortcut hints', () => {
  const findings = collectUiKeyboardReachability([{ filePath: 'apps/ui/sources/Fixture.tsx', content: `
    const inert = () => {}; const alias = inert;
    useKeyboardShortcutHandlers({ open: alias });
    const real = () => openDialog();
    useKeyboardShortcutHandlers({ open: real });
    export default function Fixture() { return <>
      <IconButton onPress={alias} />
      <Pressable aria-hidden onPress={real}><Icon /></Pressable>
      <Pressable accessibilityElementsHidden onPress={real}><Icon /></Pressable>
      <Pressable importantForAccessibility="no-hide-descendants" onPress={real}><Icon /></Pressable>
      <Pressable accessible={false} focusable={false} onPress={real}><Icon /></Pressable>
      <IconButton onPress={real} />
    </>; }
  ` }], { boundCommandIds: ['open'], destinationFiles: [] });
  assert.deepEqual(findings.map(({ code }) => code), ['control_label_missing', 'control_shortcut_missing']);
});

test('destination regions include the shared host registration, but not an unused sibling', () => {
  const path = 'apps/ui/sources/Empty.tsx';
  const host = 'apps/ui/sources/components/appShell/workspace/DestinationInstanceHost.tsx';
  const region = 'apps/ui/sources/components/appShell/panes/DestinationContentRegion.tsx';
  const files = [
    { filePath: path, content: 'export default function Empty() { return <View />; }' },
    { filePath: host, content: `import { DestinationContentRegion } from '../panes/DestinationContentRegion';
      export function DestinationInstanceHost(props) { return <DestinationContentRegion>{props.children}</DestinationContentRegion>; }` },
    { filePath: region, content: `export function DestinationContentRegion(props) { usePaneRegionFocusBoundary('main'); return <View>{props.children}</View>; }` },
  ];
  assert.deepEqual(collectUiKeyboardReachability(files, { boundCommandIds: [], destinationFiles: [path] }), []);
  files[1].content = `export function DestinationInstanceHost(props) { return <View>{props.children}</View>; }
    function Unused() { return <DestinationContentRegion />; }`;
  assert.equal(collectUiKeyboardReachability(files, { boundCommandIds: [], destinationFiles: [path] })[0]?.code, 'destination_region_missing');
});


test('icon controls expose a name at their owning component', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const paths = [
    'apps/ui/sources/components/dev/MotionPreviewDevSection.tsx',
    'apps/ui/sources/components/onboarding/steps/AgentsLogoMultiSelect.tsx',
    'apps/ui/sources/components/sessions/agentInput/definitions/ReviewCommentsDraftsModal.tsx',
  ];
  const files = paths.map(filePath => ({ filePath, content: readFileSync(new URL(filePath, `file://${root}/`), 'utf8') }));
  assert.deepEqual(collectUiKeyboardReachability(files, { boundCommandIds: [], destinationFiles: [] }), []);
});
