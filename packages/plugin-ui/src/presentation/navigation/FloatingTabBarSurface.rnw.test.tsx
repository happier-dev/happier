import * as React from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';
import * as PublicUi from '@happier-dev/plugin-ui';
import type { FloatingTabBarSurfaceHost } from './FloatingTabBarSurface.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';

// Runtime leaves are the platform boundary, as in RemoteViewerControlBar.
// Real RNW renders the shared layout; each host retains its material and motion owners.
function hostFor(color: string): FloatingTabBarSurfaceHost {
  return {
    maxWidth: 800,
    Panel: props => <View testID={props.testID} style={[{ backgroundColor: color, borderRadius: props.radius }, props.frameStyle]}>
      <View style={props.style}>{props.children}</View>
    </View>,
    MorphBackdrop: props => <View>{props.backdrop}<View style={props.contentStyle}>{props.children}</View></View>,
    PictureBackdrop: props => <>{props.children}</>,
  };
}

describe('public FloatingTabBarSurface', () => {
  it('exports the canonical floating surface from the author entry', () => {
    expect(PublicUi).toHaveProperty('FloatingTabBarSurface');
  });

  it.each([['light', 'rgb(250, 248, 245)'], ['dark', 'rgb(30, 28, 26)']])(
    'renders the host material and bounded children in %s', (_mode, color) => {
      const mounted = mountThroughReactNativeWeb(<PublicUi.FloatingTabBarSurface
        host={hostFor(color)} bottomInset={20} stretch testID="bar">
        <View testID="controls" />
      </PublicUi.FloatingTabBarSurface>);
      try {
        const bar = mounted.container.querySelector<HTMLElement>('[data-testid="bar"]')!;
        expect(bar.style.backgroundColor).toBe(color);
        expect(getComputedStyle(bar).width).toBe('100%');
        expect(bar.querySelector('[data-testid="controls"]')).not.toBeNull();
        expect(getComputedStyle(bar.parentElement!).maxWidth).toBe('100%');
        expect(getComputedStyle(bar.parentElement!.parentElement!).paddingBottom).toBe('28px');
      } finally { mounted.unmount(); }
    },
  );
});
