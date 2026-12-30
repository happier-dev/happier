// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { HappierPageSectionDefaultSurfaceContext } from '@happier-dev/plugin-ui/presentation';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { t } from '@/text';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Skia draws through a native module, absent from a DOM test.
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
// The app's update state is a native module boundary.
vi.mock('expo-updates', async () => (await import('@/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
// The Home's socket transport is a network boundary, owned by the connection harness.
vi.mock('socket.io-client', async original =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('react-native-reanimated', async () => {
  const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
  const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return { ...mock, default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});

installWebLayoutBridge();
// jsdom has no Web Locks; the Home's writes take one.
const locks = installWebLockManagerMock();
afterAll(() => locks.restore());
installDisconnectedServerSocketBoundary();
// Everything that reaches the Home's transport loads after its boundary.
const { createMachineFixture } = await import('@/dev/testkit');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { createSeededSkillsHome } = await import('@/dev/testkit/harness/skillsSurfaceHarness');
await import('@/sync/ops/actions/defaultActionExecutor');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { Item } = await import('@/components/ui/lists/Item');
const { ScopeSheet } = await import('./CapabilityScopeSection');
const { MachineCapabilitiesSection } = await import('@/components/machines/page/MachineCapabilitiesSection');
const { ProjectCapabilitiesSection } = await import('@/components/projects/context/ProjectCapabilitiesSection');
const { resetPromptLibraryCatalogEngineForTests } = await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const { resetPromptLibraryCatalogSnapshotsForTests } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');

let root: Root | null = null;
let host: HTMLElement | null = null;
let disposeHome: (() => Promise<void>) | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  await disposeHome?.();
  disposeHome = null;
  resetPromptLibraryCatalogEngineForTests();
  resetPromptLibraryCatalogSnapshotsForTests();
});

/** The two hosts of the section: the Machine's Agents & tools stacks its lists, Project → Context pairs them. */
const HOSTS = {
  machine: {
    prefix: 'machine-page-capabilities.skills',
    section: 'machine-page-capabilities.skills.section',
    title: () => t('capabilities.scopeSection.skills'),
    render: () => <>
      <ItemGroup title="Agents"><Item title="Claude" icon={<View style={{ width: 20, height: 20 }} />} /></ItemGroup>
      <MachineCapabilitiesSection machineId="studio" machineName="Studio" presentation="stacked" lists={['skill']} />
    </>,
  },
  project: {
    prefix: 'project-capabilities.skills',
    section: 'project-capabilities',
    title: () => t('capabilities.scopeSection.title'),
    render: (serverId: string) => <ProjectCapabilitiesSection serverId={serverId} projectKey="invoice-client" projectName="Invoice client" teamName={null} testID="project-capabilities" />,
  },
} as const;

async function openSection(kind: keyof typeof HOSTS, width: number) {
  const { prefix, section: sectionId, title: readTitle, render } = HOSTS[kind];
  const home = await createSeededSkillsHome(`https://scope-edges-${kind}-${width}.test`, { skills: [{ id: 'review' }] });
  disposeHome = home.dispose;
  await publishMachineInventoryForTest(home.storage.getState().settingsScope!, [createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() })]);
  const container = document.createElement('div');
  host = container;
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(
    // The App's default section style: rows lie flat on the page.
    <HappierPageSectionDefaultSurfaceContext.Provider value="flat">
      <View style={{ width, height: 900 }}><ItemList pageColumn="wide">{render(home.home.id)}</ItemList></View>
    </HappierPageSectionDefaultSurfaceContext.Provider>,
  ));
  const title = readTitle();
  /** The page as a browser lays it out, with the section title's text edge and the same gutter at the column's other end. */
  const measure = async (texts: readonly string[] = []) => {
    const layout = await measureWebLayout(container, { viewport: { width, height: 900 }, texts: [title, ...texts], settle: (replay) => act(replay),
      ...(process.env.HAPPIER_TEST_SCREENSHOT_DIR ? { screenshotPath: `${process.env.HAPPIER_TEST_SCREENSHOT_DIR}/${kind}-${width}.png` } : {}) });
    const textLeft = (text: string) => layout.textRects(text).find((rect) => rect.width > 1)!.left;
    const section = layout.rect(sectionId);
    const left = textLeft(title);
    expect(left).toBeGreaterThan(section.left);
    return { layout, textLeft, left, right: section.right - (left - section.left) };
  };
  return { prefix, container, measure };
}

// D6-11: on the Machine's Agents & tools page the Skills title stood at 424, "All 42 skills" at 420, and the switches
// ended past the column, while the sections around it keep one text edge on both sides.
it.each([['machine', 390], ['machine', 1112], ['project', 390]] as const)('stands every %s Skills row on the section title’s edge, both sides (%i px)', async (kind, width) => {
  const { prefix, container, measure } = await openSection(kind, width);
  const switches = () => Array.from(container.querySelectorAll(`[data-testid^="${prefix}.row."][data-testid$=".switch"]`));
  // The library holds Happier's own skills beside the seeded one: more than the four a list shows, so it ends in "All".
  await vi.waitFor(() => {
    expect(switches()).toHaveLength(4);
    expect(container.querySelector(`[data-testid="${prefix}.all"]`)).not.toBeNull();
  });
  const heading = t('capabilities.scopeSection.skills');
  const all = container.querySelector(`[data-testid="${prefix}.all"] [dir]`)!.textContent!;
  // The rows settle on their measured width before their boxes are named.
  await measure();
  const rows = switches().map((node) => node.getAttribute('data-testid')!.slice(0, -'.switch'.length));
  // The box that leads each row (its mark's) is the one before the box its name stands in.
  for (const row of rows) {
    let box: Element = container.querySelector(`[data-testid="${row}"] [dir]`)!;
    while (!box.previousElementSibling) box = box.parentElement!;
    box.previousElementSibling.setAttribute('data-testid', `${row}:mark`);
  }
  const { layout, textLeft, left, right } = await measure([heading, all]);
  expect.soft(textLeft(heading), 'list heading').toBeCloseTo(left, 0);
  expect.soft(textLeft(all), 'all').toBeCloseTo(left, 0);
  for (const row of rows) {
    expect.soft(Math.abs(layout.rect(`${row}:mark`).left - left), `${row} mark`).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(layout.rect(`${row}.switch`).right - right), `${row} switch end`).toBeLessThanOrEqual(1);
  }
});

// Lab machine-surfaces b4: Skills and MCP servers are sections like Agents above them, so their names share one column.
it.each([390, 1112])('stands a Machine’s Skills names in the column of the ordinary section beside them (%i px)', async (width) => {
  const { prefix, container, measure } = await openSection('machine', width);
  await vi.waitFor(() => expect(container.querySelector(`[data-testid^="${prefix}.row."][data-testid$=".switch"]`)).not.toBeNull());
  const row = container.querySelector(`[data-testid^="${prefix}.row."][data-testid$=".switch"]`)!.getAttribute('data-testid')!.slice(0, -'.switch'.length);
  const name = container.querySelector(`[data-testid="${row}"] [dir]`)!.textContent!;
  const { textLeft } = await measure([name, 'Claude']);
  expect(textLeft(name)).toBeCloseTo(textLeft('Claude'), 0);
});

it.each([
  ['loading', 'loading-skeleton:0', { state: 'loading' }, null],
  ['empty', 'empty', { state: 'ready' }, null],
  ['unavailable', 'unavailable', { state: 'unavailable' }, null],
  ['offline', 'offline', { state: 'loading' }, { name: 'studio', announced: false }],
  ['announced offline', 'offline', { state: 'loading' }, { name: 'studio', announced: true }],
] as const)('stands what holds a list’s place while it is %s on its rows’ edge', async (_, id, list, offlineMachine) => {
  const title = t('capabilities.scopeSection.title');
  const container = document.createElement('div');
  host = container;
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(
    <View style={{ width: 390, height: 900 }}>
      <ItemList pageColumn="wide">
        <ItemGroup title={title} surface="none">
          <ScopeSheet testID="scope.skills" kind="skill" title={t('capabilities.scopeSection.skills')}
            list={{ ...list, total: 0, matched: 0, rows: [], retry: () => {} }}
            place={{ place: { t: 'project', projectKey: 'invoice-client' }, label: 'Invoice client' }}
            data={{ machines: [], names: {} as never, open: () => {} }} offlineMachine={offlineMachine} />
        </ItemGroup>
      </ItemList>
    </View>,
  ));
  // What leads the line, as on a row: a glyph's box that ends before its words, else the words; a skeleton's first mark.
  const line = container.querySelector(`[data-testid="scope.skills.${id}"]`)!;
  const text = line.querySelector('[dir]');
  const candidates: string[] = [];
  if (text === null) {
    let first: Element = line;
    while (first.firstElementChild) first = first.firstElementChild;
    first.setAttribute('data-testid', 'lead-0');
    candidates.push('lead-0');
  } else {
    for (let box: Element = text; box !== line; box = box.parentElement!) {
      if (!box.previousElementSibling) continue;
      box.previousElementSibling.setAttribute('data-testid', `lead-${candidates.length}`);
      candidates.push(`lead-${candidates.length}`);
    }
  }
  const words = text?.textContent ?? '';
  const layout = await measureWebLayout(container, { viewport: { width: 390, height: 900 }, texts: [title, ...(words ? [words] : [])], settle: (replay) => act(replay) });
  const wordsLeft = words ? layout.textRects(words).find((rect) => rect.width > 1)!.left : Infinity;
  const glyph = candidates.map((candidate) => layout.rect(candidate)).find((rect) => rect.width > 0 && rect.right <= wordsLeft + 1);
  const lead = glyph?.left ?? wordsLeft;
  expect(lead).toBeCloseTo(layout.textRects(title).find((rect) => rect.width > 1)!.left, 0);
});
