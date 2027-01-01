// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, PublicProfileSnapshotV1Schema } from '@happier-dev/protocol/account/publicProfile';
import { projectPublicProfilePreview } from '@happier-dev/protocol/account/projectPublicProfile';
import { compileWidgetAreaPublicProfileLayoutV1, WidgetAreaLayoutV1Schema } from '@happier-dev/protocol/widgets';
import { HappierPublicProfile } from '@happier-dev/plugin-ui/components';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const labels = { identityLine: '@ada', periodTitle: '', periodDetail: '', emptyLayout: '', footerNote: '', report: '', madeWith: '',
  inert: { success: '', warning: '', error: '', incomplete: '' } };
const usage = { paint: { accent: '#3366cc', paper: '#ffffff', dark: false }, agent: (id: string) => ({ id, name: id, color: '#3366cc' }),
  labels: { chartLabel: () => 'Usage', unavailable: 'Not recorded' } };

it.each([390, 1440])('stands a block added without a frame on the same edges as the page\'s own blocks at %i px', async width => {
  const block = (id: string, frameStyle?: 'plain' | 'card') => ({ kind: 'widget', size: 'wide', ...(frameStyle ? { frameStyle } : {}),
    instance: { v: 1, id, displayName: id, definition: { kind: 'builtin', id: 'usage_daily' }, bindings: {} } });
  const layout = await compileWidgetAreaPublicProfileLayoutV1(WidgetAreaLayoutV1Schema.parse({ v: 1,
    surface: { serverId: 'home', accountId: 'ada', owner: { kind: 'corePage', pageId: 'public-profile', area: 'main', layoutId: 'minimal' } },
    items: [block('preset', 'plain'), block('added'), block('framed', 'card')] }),
  { resolveDefinition: async () => null, resolveInstalledView: () => null });
  const view = projectPublicProfilePreview({ context: { handle: 'ada', identity: {}, service: null, urls: null }, metadata: {}, layout,
    snapshot: PublicProfileSnapshotV1Schema.parse({ v: 1, computedAtMs: 1, coverage: { status: 'partial', method: 'runtime' },
      period: { startMs: 1, endMs: 9, timeZoneOffsetMinutes: 0 }, fieldCoverage: {}, facts: {} }),
    policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, appearance: { theme: 'light', atmosphere: { source: 'none' } } })!;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{ width }}><CorePluginUiPresentationScope>
      <HappierPublicProfile view={view} labels={labels} usage={usage} />
    </CorePluginUiPresentationScope></View>));
    const measured = await measureWebLayout(host, { viewport: { width, height: 900 }, settle: replay => act(replay) });
    const edges = (id: string) => {
      const title = measured.rect(`public-profile-block-${id}.title`);
      const body = measured.rect(`public-profile-usage-${id}-unavailable`);
      return { title: title.left, left: body.left, right: body.right };
    };
    expect(edges('added')).toEqual(edges('preset'));
    // A card the owner chose is drawn: its inset stands inside a visible edge, not in an empty margin.
    const card = host.querySelector<HTMLElement>('[data-testid="public-profile-block-framed"]')!;
    expect(parseFloat(getComputedStyle(card).borderLeftWidth)).toBeGreaterThan(0);
    expect(edges('framed').left).toBeGreaterThan(edges('preset').left);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
