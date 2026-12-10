// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

/**
 * The Automations section the host draws for a plugin page (Database Overview, 12-10 f13-c5) stands on the same
 * edges as the plugin's own sections: its title on the content inset and its sheet on the sheet inset, measured
 * from the pane edge, inside the plugin page's column (which pads its content by a gutter).
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

const SUBJECT = {
  kind: 'database',
  serverId: 'server',
  target: { kind: 'connection', ownerAccountId: 'alice', connectionId: 'selected' },
} satisfies AutomationSubjectV1;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mountInPluginColumn(width: number) {
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } =
    await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const { PluginUiPresentationHostProviderInternal } =
    await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
  const { Item, ItemGroup, AutomationsSection } =
    await import('@happier-dev/plugin-ui/components');
  const { PluginPageColumnEdges, pluginPageContentFrameStyle } =
    await import('@/components/plugins/shared/PluginPageIdentityHeader');
  const { createPluginUiPrivatePresentationHost } =
    await import('./pluginUiPrivatePresentationHost');
  const context = createSurfaceContext();
  const presentationHost = createPluginUiPrivatePresentationHost(undefined, {
    automations: {
      accountLifetime: null,
      target: { kind: 'app' },
      isCurrent: () => true,
    },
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
                <ItemGroup
                  testID="access"
                  title="Access"
                  description="Who can change data here."
                >
                  <Item title="Editing from Happier" detail="Off" />
                </ItemGroup>
                <AutomationsSection
                  testID="automations"
                  subject={SUBJECT}
                  subjectName="app"
                />
              </PluginPageColumnEdges>
            </View>
          </View>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
  });
  // The section is a lazy chunk: wait for it to land before measuring.
  for (let attempt = 0; attempt < 1500 && !host.textContent?.includes('Automations'); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
  }
  expect(host.textContent).toContain('Automations');
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 400), height: 900 },
    texts: ['Access', 'Automations', 'Who can change data here.', 'What starts from this database and its backups.'],
    settle: async (replay) => {
      await act(replay);
    },
  });
}

describe(
  "the host's Automations section in a plugin page column, as a browser lays it out",
  { timeout: 600_000 },
  () => {
    it.each([1024, 390])(
      'puts its title and description on the edges the plugin sections use (%i)',
      async (width) => {
        const layout = await mountInPluginColumn(width);
        const access = layout.textRects('Access')[0]!;
        const automations = layout.textRects('Automations')[0]!;
        expect(automations.left).toBe(access.left);
        const description = layout.textRects('What starts from this database and its backups.')[0]!;
    expect(description.left).toBe(layout.textRects('Who can change data here.')[0]!.left);
      },
    );
  },
);
