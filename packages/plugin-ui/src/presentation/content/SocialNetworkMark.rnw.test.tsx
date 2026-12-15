import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_THEME_FIXTURE } from '../../surfaceFixture.testSupport.js';
import { HAPPIER_SOCIAL_NETWORK_NAMES, HappierSocialNetworkMark } from './SocialNetworkMark.js';
import type { HappierSocialNetwork } from './SocialPreview.js';

const theme = SURFACE_THEME_FIXTURE as never;

describe('HappierSocialNetworkMark', () => {
  it('draws every network as a same-size glyph named for assistive technology', () => {
    const networks = Object.keys(HAPPIER_SOCIAL_NETWORK_NAMES) as HappierSocialNetwork[];
    const mount = mountThroughReactNativeWeb(<>
      {networks.map(network => (
        <HappierSocialNetworkMark key={network} network={network} theme={theme} size={20} testID={`mark-${network}`} />
      ))}
    </>);
    try {
      for (const network of networks) {
        const mark = mount.container.querySelector<HTMLElement>(`[data-testid="mark-${network}"]`);
        expect(mark?.getAttribute('aria-label')).toBe(HAPPIER_SOCIAL_NETWORK_NAMES[network]);
        expect(mark?.style.width).toBe('20px');
        expect(mark?.querySelector('svg')).toBeTruthy();
        // A glyph, never the network's name written out as text.
        expect(mark?.textContent?.replace('DEV', '')).toBe('');
      }
    } finally { mount.unmount(); }
  });

  it('hides a decorative mark when the text beside it already names the network', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSocialNetworkMark network="linkedin" theme={theme} decorative testID="mark" />,
    );
    try {
      const mark = mount.container.querySelector<HTMLElement>('[data-testid="mark"]');
      expect(mark?.getAttribute('aria-hidden')).toBe('true');
      expect(mark?.getAttribute('aria-label')).toBeNull();
    } finally { mount.unmount(); }
  });
});
