// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

const { HappierSelectionActionBar } =
  await import('@happier-dev/plugin-ui/presentation');

// The owner's host contract, drawn with plain RNW text so Chromium measures real words.
const host = {
  Text: (props: {
    testID?: string;
    children?: React.ReactNode;
    style?: object;
    numberOfLines?: number;
  }) => (
    <Text
      testID={props.testID}
      numberOfLines={props.numberOfLines}
      style={props.style}
    >
      {props.children}
    </Text>
  ),
  renderGlyph: (glyph: string) => (
    <Text>{glyph === 'dismiss' ? 'x' : glyph === 'more' ? '...' : 'v'}</Text>
  ),
  OverflowMenu: (props: {
    renderTrigger: (open: () => void, isOpen: boolean) => React.ReactNode;
  }) => <>{props.renderTrigger(() => {}, false)}</>,
};

it('keeps ✕ inside the phone capsule when a long status stands beside the count (Inbox "No unread sessions selected.")', async () => {
  const hostNode = document.createElement('div');
  document.body.append(hostNode);
  const root = createRoot(hostNode);
  try {
    await act(async () =>
      root.render(
        <View style={{ width: 358 }}>
          <HappierSelectionActionBar
            visible
            shape="capsule"
            reducedMotion
            testID="bar"
            label="1 selected"
            count={1}
            status="No unread sessions selected."
            moreLabel="More actions"
            colors={{
              background: 'white',
              foreground: 'black',
              primary: { background: 'black', foreground: 'white' },
            }}
            host={host as never}
            actions={[
              {
                id: 'read',
                label: 'Mark read',
                disabled: true,
                renderIcon: () => <Text>o</Text>,
                onPress: () => {},
              },
              {
                id: 'customize',
                label: 'Customize bar…',
                placement: 'menu',
                renderIcon: () => <Text>=</Text>,
                onPress: () => {},
              },
            ]}
            dismiss={{ label: 'Cancel', testID: 'dismiss', onPress: () => {} }}
          />
        </View>,
      ),
    );
    const layout = await measureWebLayout(hostNode, {
      viewport: { width: 390, height: 300 },
    });
    const bar = layout.rect('bar');
    const dismiss = layout.rect('dismiss');
    expect(dismiss.right).toBeLessThanOrEqual(bar.right + 0.5);
  } finally {
    await act(async () => root.unmount());
    hostNode.remove();
  }
});
