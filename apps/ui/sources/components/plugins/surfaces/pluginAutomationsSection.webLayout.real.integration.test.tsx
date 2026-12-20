// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationSubjectV1 } from '@happier-dev/plugin-sdk/automations';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

/**
 * The sections the host draws for a plugin page stand on the same edges as the plugin's own sections (Database
 * Overview, 12-10 f13-c5): title and description on the content inset, measured from the pane edge, inside the
 * plugin page's column (which pads its content by a gutter). One case per distinct host-drawn section.
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const SUBJECT = {
  kind: 'database',
  serverId: 'server',
  target: { kind: 'connection', ownerAccountId: 'alice', connectionId: 'selected' },
} satisfies AutomationSubjectV1;

const ENTRY = {
  source: { pluginId: 'happier.triage', sourceId: 'github' },
  kindId: 'issue',
  localId: 'issue-1',
} as const;

// The Account lifetime is a genuine boundary: a current Account on the Home, retiring never.
const LIFETIME = {
  scope: { serverId: 'server', accountId: 'alice' },
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
};

const SECTIONS = {
  automations: {
    title: 'Automations',
    description: 'What starts from this database and its backups.',
  },
  runs: { title: 'Workflow runs', description: null },
} as const;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mountInPluginColumn(width: number, section: keyof typeof SECTIONS) {
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } =
    await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const { PluginUiPresentationHostProviderInternal } =
    await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
  const { Item, ItemGroup, AutomationsSection, WorkflowRunsForSubject } =
    await import('@happier-dev/plugin-ui/components');
  const { PluginPageColumnEdges, pluginPageContentFrameStyle } =
    await import('@/components/plugins/shared/PluginPageIdentityHeader');
  const { createPluginUiPrivatePresentationHost } = await import('./pluginUiPrivatePresentationHost');
  const context = createSurfaceContext();
  const presentationHost = createPluginUiPrivatePresentationHost(undefined, {
    automations: { accountLifetime: LIFETIME, target: { kind: 'app' }, isCurrent: () => true },
  } as Parameters<typeof createPluginUiPrivatePresentationHost>[1]);
  installWebLayoutBridge();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={presentationHost}>
          <View testID="pane" style={{ width }}>
            <View testID="column" style={pluginPageContentFrameStyle}>
              <PluginPageColumnEdges>
                <ItemGroup testID="access" title="Access" description="Who can change data here.">
                  <Item title="Editing from Happier" detail="Off" />
                </ItemGroup>
                {section === 'automations'
                  ? <AutomationsSection testID="automations" subject={SUBJECT} subjectName="app" />
                  : <WorkflowRunsForSubject subject={ENTRY as never} />}
              </PluginPageColumnEdges>
            </View>
          </View>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
  });
  // The sections are lazy chunks: wait for the title to land before measuring.
  for (let attempt = 0; attempt < 1500 && !host.textContent?.includes(SECTIONS[section].title); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
  }
  expect(host.textContent).toContain(SECTIONS[section].title);
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 400), height: 900 },
    texts: ['Access', 'Who can change data here.', SECTIONS[section].title,
      ...(SECTIONS[section].description ? [SECTIONS[section].description] : [])],
    settle: async replay => { await act(replay); },
  });
}

describe(
  "the host's sections in a plugin page column, as a browser lays them out",
  { timeout: 600_000 },
  () => {
    it.each(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])(
      'puts the %s section title and description on the edges the plugin sections use',
      async (section) => {
        for (const width of [1024, 390]) {
          const layout = await mountInPluginColumn(width, section);
          const access = layout.textRects('Access')[0]!;
          expect(layout.textRects(SECTIONS[section].title)[0]!.left).toBe(access.left);
          const { description } = SECTIONS[section];
          if (description) {
            expect(layout.textRects(description)[0]!.left)
              .toBe(layout.textRects('Who can change data here.')[0]!.left);
          }
          await act(async () => root?.unmount());
          root = null;
          host?.remove();
          host = null;
        }
      },
    );
  },
);
