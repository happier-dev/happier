import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { measureApprovalPostLength } from '@happier-dev/protocol/actions';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import {
  HappierSocialCardPreview,
  HappierSocialThreadPreview,
} from '@happier-dev/plugin-ui/presentation';

// The publisher's own X count (the protocol owner); the preview only draws it.
const weighted = (text: string) => measureApprovalPostLength(text, 'weighted');
const find = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const card = {
  domain: 'fathom.dev',
  title: 'Linear integration · Fathom',
  description: 'Jump from any issue to the code it touches',
};

describe('a shared link', () => {
  it('reads as a bare summary without a card and as the network card with one', () => {
    const bare = mountThroughReactNativeWeb(
      <HappierSocialCardPreview
        theme={theme}
        card={card}
        form="bare"
        testID="share"
      />,
    );
    const x = mountThroughReactNativeWeb(
      <HappierSocialCardPreview
        theme={theme}
        card={card}
        form="rich"
        network="x"
        testID="share"
      />,
    );
    const bluesky = mountThroughReactNativeWeb(
      <HappierSocialCardPreview
        theme={theme}
        card={card}
        form="rich"
        network="bluesky"
        testID="share"
      />,
    );
    try {
      expect(find(bare.container, 'share-bare')?.textContent).toBe(
        'fathom.devLinear integration · Fathom',
      );
      expect(find(bare.container, 'share-image')).toBeNull();
      expect(find(x.container, 'share-image')).not.toBeNull();
      expect(x.container.textContent).toContain('From fathom.dev');
      // X names only the domain under its card; Bluesky carries the page's description.
      expect(x.container.textContent).not.toContain(card.description);
      expect(bluesky.container.textContent).toContain(card.description);
    } finally {
      bare.unmount();
      x.unmount();
      bluesky.unmount();
    }
  });
});

describe('a shared link on the newer networks', () => {
  it('frames Mastodon, Facebook, Threads and DEV cards and says Instagram caption links cannot be tapped', () => {
    const rich = (network: 'mastodon' | 'facebook' | 'threads' | 'devto' | 'instagram') =>
      mountThroughReactNativeWeb(
        <HappierSocialCardPreview theme={theme} card={card} form="rich" network={network} testID="share" />,
      );
    const mounts = {
      mastodon: rich('mastodon'),
      facebook: rich('facebook'),
      threads: rich('threads'),
      devto: rich('devto'),
      instagram: rich('instagram'),
    };
    try {
      for (const network of ['mastodon', 'facebook', 'threads', 'devto'] as const) {
        expect(find(mounts[network].container, 'share-image')).not.toBeNull();
        expect(mounts[network].container.textContent).toContain(card.title);
      }
      // Mastodon unfurls the page's description like Bluesky; Facebook and Threads name the page only.
      expect(mounts.mastodon.container.textContent).toContain(card.description);
      expect(mounts.facebook.container.textContent).not.toContain(card.description);
      // Instagram draws no link card: a caption link is plain text there, and the preview says so.
      expect(find(mounts.instagram.container, 'share-image')).toBeNull();
      expect(find(mounts.instagram.container, 'share-untappable')?.textContent).toBe(
        'Links in captions can’t be tapped on Instagram.',
      );
    } finally {
      for (const mount of Object.values(mounts)) mount.unmount();
    }
  });
});

describe('media in each network frame', () => {
  it('sets Instagram media square by default and honours an explicit Reel frame', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom' }}
        network="instagram"
        parts={[
          { text: 'Carousel', media: [{ name: 'slide-1.png', kind: 'image' }] },
          { text: 'Explicit Reel', media: [{ name: 'reel.mp4', kind: 'video', frame: 'reel' }] },
          { text: 'Video', media: [{ name: 'clip.mp4', kind: 'video' }] },
          { text: 'Square video', media: [{ name: 'square.mp4', kind: 'video', frame: 'square' }] },
        ]}
        testID="ig"
      />,
    );
    const landscape = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom' }}
        parts={[{ text: 'Post', media: [{ name: 'hero.png', kind: 'image' }] }]}
        testID="x"
      />,
    );
    try {
      expect(find(mount.container, 'ig-part-0-media-0')?.getAttribute('data-frame')).toBe('square');
      expect(find(mount.container, 'ig-part-1-media-0')?.getAttribute('data-frame')).toBe('reel');
      expect(find(mount.container, 'ig-part-2-media-0')?.getAttribute('data-frame')).toBe('reel');
      expect(find(mount.container, 'ig-part-3-media-0')?.getAttribute('data-frame')).toBe('square');
      expect(find(landscape.container, 'x-part-0-media-0')?.getAttribute('data-frame')).toBe('landscape');
    } finally {
      mount.unmount();
      landscape.unmount();
    }
  });
  it('pages a mixed Instagram post and reads the alt text of the active attachment', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview theme={theme} author={{ name: 'Fathom' }} network="instagram" testID="ig"
        parts={[{ text: 'At the shore', media: [
          { name: 'shore.jpg', kind: 'image', altText: 'A rocky shore' },
          { name: 'waves.mp4', kind: 'video', altText: 'Waves rolling in' },
        ] }]} />,
    );
    try {
      const part = find(mount.container, 'ig-part-0-attachments')!;
      expect(part.getAttribute('data-layout')).toBe('paged');
      expect(part.textContent).toContain('A rocky shore');
      expect(part.textContent).not.toContain('Waves rolling in');
      act(() => part.querySelector<HTMLElement>('[aria-label="Next"]')!.click());
      expect(part.textContent).toContain('Waves rolling in');
      expect(part.textContent).not.toContain('A rocky shore');
      expect(find(mount.container, 'ig-part-0-media-1')?.getAttribute('data-frame')).toBe('portrait');
      act(() => part.querySelector<HTMLElement>('[aria-label="Previous"]')!.click());
      expect(part.textContent).toContain('A rocky shore');
    } finally { mount.unmount(); }
  });
});

describe('a thread as it goes out', () => {
  const parts = [
    {
      text: 'Fathom 1.42 is out. Search that understands your codebase.',
      media: [
        {
          name: 'demo-1.42.mp4',
          kind: 'video' as const,
          duration: '0:24',
          altText: 'Screen recording of a search',
        },
      ],
    },
    {
      text: 'x'.repeat(260),
      media: [{ name: 'hero-1.42.png', kind: 'image' as const }],
    },
    {
      text: 'Read the notes: https://fathom.dev/changelog/1-42',
      card: (
        <HappierSocialCardPreview
          theme={theme}
          card={card}
          form="rich"
          testID="link"
        />
      ),
    },
  ];

  it('joins parts on one spine and counts each in the network unit', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom', handle: '@fathomdev' }}
        parts={parts}
        length={{ max: 280, measure: weighted }}
        testID="thread"
      />,
    );
    try {
      expect(find(mount.container, 'thread-part-0-spine')).not.toBeNull();
      expect(find(mount.container, 'thread-part-1-spine')).not.toBeNull();
      expect(find(mount.container, 'thread-part-2-spine')).toBeNull();
      expect(
        find(mount.container, 'thread-part-0-count')?.getAttribute(
          'aria-label',
        ),
      ).toBe('58 of 280');
      // A link counts 23 weighted characters whatever its length.
      expect(find(mount.container, 'thread-part-2-count')?.textContent).toBe(
        '39/280',
      );
      expect(mount.container.textContent).toContain('3/3');
    } finally {
      mount.unmount();
    }
  });

  it('turns a counter amber near the limit and rose past it', () => {
    const near = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom' }}
        parts={[{ text: 'x'.repeat(260) }]}
        length={{ max: 280, measure: (text: string) => text.length }}
        testID="near"
      />,
    );
    const over = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom' }}
        parts={[{ text: 'x'.repeat(290) }]}
        length={{ max: 280, measure: (text: string) => text.length }}
        testID="over"
      />,
    );
    try {
      const ink = (root: HTMLElement, id: string) =>
        find(root, id)!.querySelector<HTMLElement>('[dir], div:last-child')!
          .style.color ||
        getComputedStyle(find(root, id)!.lastElementChild!).color;
      expect(ink(near.container, 'near-part-0-count')).toBe('rgb(148, 82, 0)');
      expect(ink(over.container, 'over-part-0-count')).toBe('rgb(255, 59, 48)');
      // One post is not a thread: no "1/1".
      expect(near.container.textContent).not.toContain('1/1');
    } finally {
      near.unmount();
      over.unmount();
    }
  });

  it('marks alt text present or missing and gives a video its duration', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSocialThreadPreview
        theme={theme}
        author={{ name: 'Fathom' }}
        parts={parts}
        testID="thread"
      />,
    );
    try {
      expect(
        find(mount.container, 'thread-part-0-alt-0-described'),
      ).not.toBeNull();
      expect(
        find(mount.container, 'thread-part-1-alt-0-missing'),
      ).not.toBeNull();
      expect(
        find(mount.container, 'thread-part-1-alt-0')?.textContent,
      ).toContain('No alt text');
      expect(
        find(mount.container, 'thread-part-0-media-0-duration')?.textContent,
      ).toBe('0:24');
      expect(
        find(mount.container, 'thread-part-1-media-0-duration'),
      ).toBeNull();
      expect(find(mount.container, 'link-image')).not.toBeNull();
      // Without a length contract, no counter is invented.
      expect(find(mount.container, 'thread-part-0-count')).toBeNull();
    } finally {
      mount.unmount();
    }
  });
});
