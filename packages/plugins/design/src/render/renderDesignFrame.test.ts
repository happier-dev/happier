// @vitest-environment jsdom
import { createElement, type CSSProperties } from 'react';
import type { ArtifactReviewAnchorsV1 } from '@happier-dev/plugin-sdk/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { exportDesignCode } from '../artifacts/designExport.js';
import { createDesignMediaSourceAsset } from '../artifacts/designMediaImport.js';
import { DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, writeDesignUnsplashPhoto } from '../artifacts/designUnsplashPhoto.js';
import { DesignWorkV1Schema, editLayers } from '../artifacts/designWorkV1.js';
import { designShapeLayer } from '../ui/editor/designLayerCommands.js';
import { compileDesignRenderDocument, compileDesignRenderSvg } from './compileDesignRenderDocument.js';
import designPreviewBrowser from './designPreviewBrowser.js';

import {
  DesignLayerTreeV1Schema,
  type DesignLayerTreeV1,
  type DesignLayerV1,
} from '../artifacts/designMarkup.js';
import type { DesignFrameV1 } from '../artifacts/designWorkV1.js';
import {
  attachDesignFrameRenderer,
  type DesignFontFace,
  type DesignRenderInput,
} from './renderDesignFrame.js';

type Element_ = Extract<DesignLayerV1, { kind: 'element' }>;
const el = (
  tag: string,
  children: string[] = [],
  extra: Partial<Element_> = {},
): Element_ => ({
  kind: 'element',
  namespace: 'html',
  tag,
  attributes: {},
  styles: {},
  children,
  ...extra,
});
const text = (value: string): DesignLayerV1 => ({ kind: 'text', text: value });

function pricingTree(): DesignLayerTreeV1 {
  return DesignLayerTreeV1Schema.parse({
    roots: ['hero', 'tiers'],
    nodes: {
      hero: el('section', ['headline', 'subhead'], {
        styles: { padding: '32px' },
      }),
      headline: el('h1', ['headline-text'], {
        styles: { 'font-size': '28px', color: 'var(--sc-primary)' },
      }),
      'headline-text': text('Plans that grow with your agents'),
      subhead: el('p', ['subhead-text']),
      'subhead-text': text('Start free on your own machines.'),
      tiers: el('div', ['free', 'pro', 'team'], {
        attributes: { class: 'tiers' },
      }),
      free: el('article', ['free-text']),
      'free-text': text('Free'),
      pro: el('article', ['pro-text']),
      'pro-text': text('Pro'),
      team: el('article', ['team-text', 'team-photo']),
      'team-text': text('Team'),
      'team-photo': el('img', [], {
        attributes: { alt: 'Team' },
        assetId: 'photo',
      }),
    },
  });
}

function frame(
  layerTree = pricingTree(),
  overrides: Partial<DesignFrameV1> = {},
): DesignFrameV1 {
  return {
    frameId: 'desktop',
    frameRevision: 1,
    layerTree,
    stylesheet: '.tiers { display: flex }',
    styles: { background: 'var(--sc-background)' },
    ...overrides,
  };
}

function input(
  design = frame(),
  overrides: Partial<DesignRenderInput> = {},
): DesignRenderInput {
  return {
    frame: design,
    width: 1440,
    height: 900,
    tokens: { '--sc-primary': '#2D4A3E', '--sc-background': '#FAF7F2' },
    ...overrides,
  };
}

/** The tree after one edit, as the reducer produces it: every node a fresh object (structured clone). */
function edited(
  tree: DesignLayerTreeV1,
  edit: (nodes: Record<string, DesignLayerV1>, roots: string[]) => void,
): DesignLayerTreeV1 {
  const next = structuredClone(tree);
  edit(next.nodes, next.roots);
  return next;
}

it('exports a padded Stack with border-box sizing and respects authored sizing', () => {
  const { layerTree, layerId } = designShapeLayer('stack', { x: 0, y: 0 });
  const stack = layerTree.nodes[layerId]!;
  if (stack.kind !== 'element') throw new Error('Expected the Stack element');
  stack.attributes.class = 'stack';
  const base = { viewport: { width: 250, height: 120 }, tokens: {} };
  const host = document.createElement('div');
  const unrelated = document.createElement('div');
  document.body.append(host, unrelated);
  try {
    host.innerHTML = exportDesignCode('html-css', { ...base, frame: frame(layerTree, { stylesheet: '' }) }).code;
    const exported = host.querySelector<HTMLElement>('.stack')!;
    const size = getComputedStyle(exported);
    expect(size.width).toBe('240px');
    expect(size.minHeight).toBe('96px');
    expect(size.padding).toBe('16px');
    expect(size.boxSizing).toBe('border-box');
    expect(getComputedStyle(unrelated).boxSizing).not.toBe('border-box');

    host.innerHTML = exportDesignCode('html-css', {
      ...base, frame: frame(layerTree, { stylesheet: '.stack { box-sizing: content-box }' }),
    }).code;
    expect(getComputedStyle(host.querySelector<HTMLElement>('.stack')!).boxSizing).toBe('content-box');
  } finally {
    host.remove();
    unrelated.remove();
  }
});

it('only loads linked photos on a standalone frozen preview with network access', () => {
  const img = createDesignPackageAssetV1('image/gif', Uint8Array.of(71, 73, 70, 56, 57, 97));
  const imageUrl = 'https://images.unsplash.com/frozen-preview';
  const tree = DesignLayerTreeV1Schema.parse({
    roots: ['photo'],
    nodes: { photo: el('img', [], { assetId: img.assetId, attributes: {
      [DESIGN_UNSPLASH_PHOTO_ATTRIBUTE]: writeDesignUnsplashPhoto({
        imageUrl, credit: { text: 'Photographer', url: 'https://unsplash.com/@photographer', providerUrl: 'https://unsplash.com/' },
      }, img.assetId),
    } }) },
  });
  const scene = DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['desktop'],
    nodes: { desktop: { kind: 'frame', title: 'Review', children: [] } },
    frames: { desktop: frame(tree) }, viewports: [], assets: [img.assetId],
    themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }],
  });
  const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(scene), assets: [img], fontFaces: [] });
  // jsdom provides the DOM. These browser-only capabilities do not run layout in the harness.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  try {
    for (const [mode, standalone, networkOff, linked] of [
      [undefined, true, false, false],
      ['embedded', true, false, false],
      ['linked_unsplash', true, false, true],
      ['linked_unsplash', true, true, false],
      ['linked_unsplash', false, false, false],
    ] as const) {
      const root = document.createElement('div');
      const headerSlot = document.createElement('div');
      const dispose = designPreviewBrowser.mount(root, {
        title: 'Review', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, unsplashPhotoDelivery: mode },
        body: { kind: 'binary', bytes, mime: DESIGN_PACKAGE_MIME_V1 }, signal: new AbortController().signal,
        networkOff, ...(standalone ? { page: { headerSlot } } : {}),
      });
      const photo = root.querySelector('.design-preview__frame')?.shadowRoot?.querySelector('img');
      expect(photo).not.toBeNull();
      if (linked) {
        expect(photo?.getAttribute('src')).toBe(imageUrl);
        expect(photo?.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(headerSlot.textContent).toContain('Unsplash');
      } else {
        expect(photo?.getAttribute('src')).toMatch(/^data:image\/gif;base64,/);
        expect(headerSlot.textContent).toBe('');
      }
      dispose?.();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

const hosts: HTMLElement[] = [];
function mountHost(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  return host;
}
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

function layer(host: HTMLElement, id: string): HTMLElement {
  const found = host.shadowRoot?.querySelector<HTMLElement>(
    `[data-sc-layer="${id}"]`,
  );
  if (!found) throw new Error(`layer ${id} is not rendered`);
  return found;
}

it('opens each shared frame in its own saved mode until the guest picks an appearance', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = document.createElement('main');
  document.body.append(root);
  const saved = (frameId: string, modeId?: string) => ({ ...frame(DesignLayerTreeV1Schema.parse({ roots: ['root'], nodes: { root: el('p', []) } })), frameId, ...(modeId ? { modeId } : {}) });
  const work = DesignWorkV1Schema.parse({ v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: [], themeModes: [],
    nodes: { day: { kind: 'frame', title: 'Day', children: [] }, night: { kind: 'frame', title: 'Night', children: [] },
      plain: { kind: 'frame', title: 'Plain', children: [] } },
    roots: ['day', 'night', 'plain'],
    frames: { day: saved('day', 'light'), night: saved('night', 'dark'), plain: saved('plain') },
    viewports: [{ id: 'desktop', name: 'Desktop', width: 640, height: 480 }],
    themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }, { id: 'dark', name: 'Dark', kind: 'dark', tokens: {} }],
  });
  const dispose = designPreviewBrowser.mount(root, {
    title: 'Two moods', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 },
    body: { kind: 'binary', bytes: encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] }), mime: DESIGN_PACKAGE_MIME_V1 },
    signal: new AbortController().signal,
  });
  try {
    // jsdom has no scrolling.
    Object.assign(root.querySelector('.design-preview__stage')!, { scrollTo: () => {} });
    const shown = () => root.querySelector('[aria-label="Appearance"] [aria-pressed="true"]')?.getAttribute('aria-label');
    const open = (frameId: string) => {
      const picker = root.querySelector<HTMLSelectElement>('select[aria-label="Frame"]')!;
      picker.value = frameId;
      picker.dispatchEvent(new Event('change'));
    };
    expect(shown()).toBe('Light');
    open('night');
    expect(shown()).toBe('Dark');
    open('plain');
    expect(shown()).toBe('Light');
    root.querySelectorAll<HTMLButtonElement>('[aria-label="Appearance"] button')[1]!.click();
    open('day');
    expect(shown()).toBe('Dark');
  } finally {
    dispose?.();
    root.remove();
    vi.unstubAllGlobals();
  }
});

it.each([[1100, 'compare', 'Desktop'], [390, 'compare', 'Mobile'], [1100, undefined, 'Mobile']] as const)(
  'opens at %i wide in mode %s on %s', (width, mode, expected) => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('innerWidth', width);
    const root = document.createElement('main');
    document.body.append(root);
    const work = DesignWorkV1Schema.parse({ v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: [], themeModes: [],
      nodes: { page: { kind: 'frame', title: 'Pricing', children: [] } }, roots: ['page'],
      frames: { page: { ...frame(DesignLayerTreeV1Schema.parse({ roots: ['root'], nodes: { root: el('p', []) } })), frameId: 'page' } },
      viewports: [{ id: 'desktop', name: 'Desktop', width: 1440, height: 900 }, { id: 'mobile', name: 'Mobile', width: 390, height: 844 }],
    });
    const dispose = designPreviewBrowser.mount(root, { ...(mode ? { mode } : {}), title: 'Pricing',
      header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body: { kind: 'text', text: JSON.stringify(work) }, signal: new AbortController().signal });
    try {
      expect(root.querySelector('.design-preview__label')?.textContent).toContain(expected);
    } finally {
      dispose?.();
      root.remove();
      vi.unstubAllGlobals();
    }
  });

it('opens a review pin on a mouse press and leaves background drag available', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const host = mountHost();
  const work = DesignWorkV1Schema.parse({ v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: ['photo'], viewports: [], themeModes: [],
    roots: ['desktop'], nodes: { desktop: { kind: 'frame', title: 'Board', children: [] } }, frames: { desktop: frame() },
  });
  const selectPin = vi.fn();
  const dispose = designPreviewBrowser.mount(host, {
    title: 'Board', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 },
    body: { kind: 'text', text: JSON.stringify(work) }, networkOff: true, signal: new AbortController().signal,
    review: {
      observePins(listener) {
        listener([{ id: 'discussion', label: '1', selected: false,
          anchor: { frameId: 'desktop', nodeId: 'hero', x: 0.5, y: 0.5 } }]);
        return () => {};
      },
      connect() {}, pick() {}, selectPin,
    },
  });
  try {
    const stage = host.querySelector<HTMLElement>('.design-preview__stage')!;
    const pin = host.querySelector<HTMLButtonElement>('.design-preview__pin')!;
    // jsdom provides bubbling but does not implement pointer capture or scrolling.
    const capture = vi.fn();
    const scrollTo = vi.fn();
    Object.assign(stage, { setPointerCapture: capture, scrollTo });
    const pointer = (kind: string, target: HTMLElement, clientX: number) => {
      const event = new MouseEvent(kind, { bubbles: true, composed: true, button: 0, clientX });
      Object.assign(event, { pointerId: 1, pointerType: 'mouse' });
      target.dispatchEvent(event);
    };
    pointer('pointerdown', pin, 20);
    expect(capture).not.toHaveBeenCalled();
    pointer('pointerup', pin, 20);
    pin.click();
    expect(selectPin).toHaveBeenCalledWith('discussion', { frameId: 'desktop', nodeId: 'hero', x: 0.5, y: 0.5 });
    pointer('pointerdown', stage, 20);
    pointer('pointermove', stage, 10);
    expect(capture).toHaveBeenCalledWith(1);
    expect(scrollTo).toHaveBeenCalledWith(10, 0);
  } finally { if (typeof dispose === 'function') dispose(); vi.unstubAllGlobals(); }
});

describe('attachDesignFrameRenderer', () => {
  it('credits a copied image while its source bytes are selected, including after Undo', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host, { resolveAsset: id => `blob:https://app/${id}` });
    const { layerTree } = createDesignMediaSourceAsset({
      mime: 'image/gif', bytes: Uint8Array.of(71, 73, 70, 56, 57, 97), label: 'A boat',
      credit: { text: 'Ada', url: 'https://example.com/ada' }, rights: { label: 'CC BY 4.0' },
    }, () => 'media');
    const original = layerTree.nodes.media!;
    if (original.kind !== 'element') throw new Error('Expected copied image');
    const originalFrame = frame(layerTree);
    const caption = () => host.shadowRoot?.querySelector('figcaption');
    renderer.render(input(originalFrame));
    expect(caption()?.querySelector('a')?.href).toBe('https://example.com/ada');
    expect(caption()?.textContent).toBe('Ada · CC BY 4.0');

    renderer.render(input(frame({ ...layerTree, nodes: { media: { ...original, assetId: 'other-asset' } } })));
    expect(layer(host, 'media').getAttribute('src')).toBe('blob:https://app/other-asset');
    expect(caption()).toBeNull();

    renderer.render(input(originalFrame));
    expect(caption()?.textContent).toBe('Ada · CC BY 4.0');
  });

  it('carries copied image and editable SVG credits into the compiled renderers', () => {
    const copied = createDesignMediaSourceAsset({
      mime: 'image/gif', bytes: Uint8Array.of(71, 73, 70, 56, 57, 97), label: 'A boat',
      credit: { text: 'Ada', url: 'https://example.com/ada' }, rights: { label: 'CC BY 4.0' },
    }, () => 'media');
    const vector = el('svg', ['shape'], { namespace: 'svg', attributes: { 'data-design-rights': 'CC0' } });
    const layerTree = DesignLayerTreeV1Schema.parse({ roots: ['media', 'vector'], nodes: {
      ...copied.layerTree.nodes, vector, shape: el('rect', [], { namespace: 'svg', attributes: { width: '2', height: '2' } }),
    } });
    const renderInput = { frame: frame(layerTree), viewport: { width: 320, height: 240 }, tokens: {},
      assets: new Map([[copied.asset.assetId, copied.asset]]) };
    const parser = new DOMParser();
    const markup = parser.parseFromString(compileDesignRenderDocument(renderInput), 'text/html');
    const printFrame = markup.querySelector('template')!.content;
    const raster = parser.parseFromString(compileDesignRenderSvg(renderInput), 'image/svg+xml');
    expect(raster.querySelector('parsererror')).toBeNull();
    for (const root of [printFrame, raster]) {
      const captions = root.querySelectorAll('figcaption');
      expect([...captions].map(caption => caption.textContent)).toEqual(['Ada · CC BY 4.0']);
      expect(captions[0]?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/ada');
      expect(root.querySelector('svg[data-design-rights="CC0"]')).not.toBeNull();
    }
  });

  it('leaves the mounted frame unchanged when a mode updates only a token overridden by the frame', () => {
    const renderer = attachDesignFrameRenderer(mountHost());
    const design = frame(pricingTree(), { styles: { '--sc-primary': '#123' } });
    renderer.render(input(design));
    const root = renderer.frameRoot();
    const observer = new MutationObserver(() => {});
    observer.observe(root, { attributes: true, attributeFilter: ['style'] });

    renderer.render(input(design, { tokens: { '--sc-primary': '#abc', '--sc-background': '#FAF7F2' } }));
    expect(observer.takeRecords()).toHaveLength(0);
    expect(root.style.getPropertyValue('--sc-primary')).toBe('#123');

    renderer.render(input({ ...design, styles: {} }, { tokens: { '--sc-primary': '#abc', '--sc-background': '#FAF7F2' } }));
    expect(observer.takeRecords()).toHaveLength(1);
    expect(root.style.getPropertyValue('--sc-primary')).toBe('#abc');
    observer.disconnect();
    renderer.dispose();
  });

  it('draws the frame inside an isolated open shadow root sized to its viewport, with the mode tokens and frame styles on its root', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host, {
      resolveAsset: (assetId) =>
        assetId === 'photo' ? 'blob:https://app/photo' : null,
    });
    renderer.render(input());

    const shadow = host.shadowRoot;
    expect(shadow?.mode).toBe('open');
    const decodeLinkCss = (el: Element | null | undefined) => {
      const href = el?.getAttribute('href') ?? '';
      expect(href.startsWith('data:text/css;charset=utf-8,')).toBe(true);
      return decodeURIComponent(href.slice('data:text/css;charset=utf-8,'.length));
    };
    expect(shadow?.querySelectorAll('style').length).toBe(0);
    const isolation = decodeLinkCss(shadow?.querySelector('link[rel="stylesheet"][data-sc-isolation]'));
    for (const rule of [
      'all: initial',
      'color-scheme: light',
      'contain: strict',
      'overflow: clip',
      'container-type: size',
    ])
      expect(isolation).toContain(rule);
    expect(decodeLinkCss(shadow?.querySelector('link[rel="stylesheet"][data-sc-frame-css]'))).toBe(
      '.tiers { display: flex }',
    );

    const root = renderer.frameRoot();
    expect(root.style.width).toBe('1440px');
    expect(root.style.height).toBe('900px');
    expect(root.style.getPropertyValue('--sc-primary')).toBe('#2D4A3E');
    expect(root.style.background).toBe('var(--sc-background)');

    expect(layer(host, 'headline').tagName).toBe('H1');
    expect(layer(host, 'headline').textContent).toBe(
      'Plans that grow with your agents',
    );
    expect(layer(host, 'headline').style.fontSize).toBe('28px');
    expect(layer(host, 'tiers').getAttribute('class')).toBe('tiers');
    expect(layer(host, 'team-photo').getAttribute('src')).toBe(
      'blob:https://app/photo',
    );
    expect(
      [...root.children].map((child) => child.getAttribute('data-sc-layer')),
    ).toEqual(['hero', 'tiers']);
    expect(renderer.layerElement('team')).toBe(layer(host, 'team'));
  });

  it.each([
    [{ padding: '8px', 'padding-left': '24px' }, ['24px', '24px', '24px', '24px']],
    [{ 'padding-left': '24px', padding: '8px' }, ['8px', '16px', '8px', '16px']],
  ] as const)('keeps declaration order on a live frame and layer across edit, undo and redo', (styles, expected) => {
    const host = mountHost();
    const live = attachDesignFrameRenderer(host);
    const design = frame(DesignLayerTreeV1Schema.parse({ roots: ['box'], nodes: { box: el('div', [], { attributes: { class: 'box' }, styles }) } }),
      { styles, stylesheet: '.box { padding-left: 32px }' });
    const updated = editLayers(design, [
      { op: 'set_frame_styles', styles: { padding: '16px' } },
      { op: 'set_styles', nodeId: 'box', styles: { padding: '16px' } },
    ], 2);
    const undone = editLayers(updated.frame, updated.inverse, 3);
    const redone = editLayers(undone.frame, undone.inverse, 4);
    try {
      [design, updated.frame, undone.frame, redone.frame].forEach((current, index) => {
        live.render(input(current));
        // Recreate the CSSOM from the saved scene at each step.
        const reopened = attachDesignFrameRenderer(mountHost());
        try {
          reopened.render(input(current));
          expect.soft(live.frameRoot().style.paddingLeft).toBe(reopened.frameRoot().style.paddingLeft);
          expect.soft(layer(host, 'box').style.paddingLeft).toBe(reopened.layerElement('box')?.style.paddingLeft);
          expect.soft(live.frameRoot().style.paddingLeft).toBe(expected[index]);
          expect.soft(layer(host, 'box').style.paddingLeft).toBe(expected[index]);
        } finally { reopened.dispose(); }
      });
    } finally { live.dispose(); }
  });

  it('patches only the layers whose content changed, even when the reducer returns every node as a fresh object', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = pricingTree();
    renderer.render(input(frame(tree)));
    const ids = ['hero', 'headline', 'subhead', 'tiers', 'free', 'pro', 'team'];
    const before = new Map(ids.map((id) => [id, layer(host, id)]));
    const headlineText = layer(host, 'headline').firstChild;

    const observer = new MutationObserver(() => undefined);
    observer.observe(host.shadowRoot as ShadowRoot, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    renderer.render(
      input(
        frame(
          edited(tree, (nodes) => {
            nodes['headline-text'] = text('Plans for every team');
          }),
          { frameRevision: 2 },
        ),
      ),
    );
    const records = observer.takeRecords();
    observer.disconnect();

    expect(records.map((record) => record.target)).toEqual([headlineText]);
    for (const [id, node] of before) expect(layer(host, id)).toBe(node);
    expect(layer(host, 'headline').textContent).toBe('Plans for every team');
  });

  it('keeps size ranges relative to the frame in canvas and capture stylesheets', () => {
    const tree = DesignLayerTreeV1Schema.parse({
      roots: ['tiers'], nodes: { tiers: el('div', [], { attributes: { class: 'tiers' } }) },
    });
    const work = DesignWorkV1Schema.parse({
      v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: [], viewports: [], themeModes: [],
      roots: ['desktop'], nodes: { desktop: { kind: 'frame', title: 'Board', children: [] } },
      frames: { desktop: frame(tree, {
        stylesheet: '@media screen and (400px < width < 800px) and (height <= 900px) { .tiers { display: grid } }\n'
          + '@media (200px <= height) { .tiers { padding: 8px } }\n'
          + '@media print { .tiers { display: block } }\n'
          + '@media (prefers-color-scheme: dark) { .tiers { color: white } }',
      }) },
    });
    const scene = work.frames.desktop!;
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    try {
      renderer.render(input(scene, { width: 600, height: 400 }));
      const link = host.shadowRoot?.querySelector<HTMLLinkElement>('link[data-sc-frame-css]');
      const liveCss = decodeURIComponent(link!.href.split(',')[1]!);
      const capture = compileDesignRenderDocument({ frame: scene, viewport: { width: 600, height: 400 }, tokens: {} });
      for (const css of [liveCss, capture.replaceAll('&lt;', '<')]) {
        expect.soft(css).toContain('@container (400px < width < 800px) and (height <= 900px)');
        expect.soft(css).toContain('@container (200px <= height)');
        expect(css).toContain('@media print');
        expect(css).toContain('@media (prefers-color-scheme: dark)');
      }
    } finally { renderer.dispose(); }
  });

  it('moves reordered layers without recreating them, re-parents moved layers and forgets removed ones', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = pricingTree();
    renderer.render(input(frame(tree)));
    const team = layer(host, 'team');
    const free = layer(host, 'free');

    renderer.render(
      input(
        frame(
          edited(tree, (nodes) => {
            (nodes.tiers as Element_).children = ['team', 'free'];
            delete nodes.pro;
            delete nodes['pro-text'];
            (nodes.hero as Element_).children = ['headline', 'subhead', 'cta'];
            nodes.cta = el('button', ['cta-text']);
            nodes['cta-text'] = text('Start a Team');
          }),
        ),
      ),
    );

    expect(
      [...layer(host, 'tiers').children].map((child) =>
        child.getAttribute('data-sc-layer'),
      ),
    ).toEqual(['team', 'free']);
    expect(layer(host, 'team')).toBe(team);
    expect(layer(host, 'free')).toBe(free);
    expect(renderer.layerElement('pro')).toBeNull();
    expect(host.shadowRoot?.querySelector('[data-sc-layer="pro"]')).toBeNull();
    expect(layer(host, 'cta').parentElement).toBe(layer(host, 'hero'));

    renderer.render(
      input(
        frame(
          edited(tree, (nodes) => {
            (nodes.tiers as Element_).children = ['free', 'pro'];
            (nodes.hero as Element_).children = ['headline', 'subhead', 'team'];
          }),
        ),
      ),
    );
    expect(layer(host, 'team').parentElement).toBe(layer(host, 'hero'));
    expect(layer(host, 'team').textContent).toBe('Team');
  });

  it('moves a layer inside a new container drawn before it while later siblings keep their place', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = pricingTree();
    renderer.render(input(frame(tree)));
    const team = layer(host, 'team');

    // Use as mask's shape: a new wrapper takes `free`'s place and `free` moves inside it; `pro` and `team` follow.
    renderer.render(input(frame(edited(tree, (nodes) => {
      (nodes.tiers as Element_).children = ['wrap', 'pro', 'team'];
      nodes.wrap = el('div', ['free']);
    }))));

    const order = (id: string) => [...layer(host, id).children].map((child) => child.getAttribute('data-sc-layer'));
    expect(order('tiers')).toEqual(['wrap', 'pro', 'team']);
    expect(order('wrap')).toEqual(['free']);
    expect(layer(host, 'team')).toBe(team);
  });

  it('draws one namespaced id per referenced definition so two copies of a block keep their own masks', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const svg = (tag: string, children: string[] = [], attributes: Record<string, string> = {}): Element_ =>
      el(tag, children, { namespace: 'svg', attributes });
    const copy = (n: string) => ({
      [`art${n}`]: svg('svg', [`defs${n}`, `shape${n}`]),
      [`defs${n}`]: svg('defs', [`mask${n}`]),
      [`mask${n}`]: svg('mask', [], { id: 'm' }),
      [`shape${n}`]: svg('rect', [], { mask: 'url(#m)' }),
    });
    renderer.render(input(frame(DesignLayerTreeV1Schema.parse({ roots: ['art1', 'art2'], nodes: { ...copy('1'), ...copy('2') } }))));
    const ids = ['mask1', 'mask2'].map((id) => layer(host, id).getAttribute('id'));
    expect(new Set(ids).size).toBe(2);
    expect(layer(host, 'shape1').getAttribute('mask')).toBe(`url(#${ids[0]})`);
    expect(layer(host, 'shape2').getAttribute('mask')).toBe(`url(#${ids[1]})`);
  });

  it('draws SVG layers in the SVG namespace and removes attributes and styles an edit took away', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = DesignLayerTreeV1Schema.parse({
      roots: ['icon'],
      nodes: {
        icon: {
          kind: 'element',
          namespace: 'svg',
          tag: 'svg',
          attributes: { viewBox: '0 0 24 24' },
          styles: { color: 'red' },
          children: ['check'],
        },
        check: {
          kind: 'element',
          namespace: 'svg',
          tag: 'path',
          attributes: { d: 'M4 12l5 5L20 6', stroke: 'currentColor' },
          styles: {},
          children: [],
        },
      },
    });
    renderer.render(input(frame(tree)));
    expect(layer(host, 'check').namespaceURI).toBe(
      'http://www.w3.org/2000/svg',
    );
    expect(layer(host, 'icon').getAttribute('viewBox')).toBe('0 0 24 24');

    renderer.render(
      input(
        frame(
          edited(tree, (nodes) => {
            (nodes.icon as Element_).styles = {};
            (nodes.check as Element_).attributes = { d: 'M4 12l5 5L20 6' };
          }),
        ),
      ),
    );
    expect(layer(host, 'icon').style.color).toBe('');
    expect(layer(host, 'check').getAttribute('stroke')).toBeNull();
  });

  it('leaves the layer being edited inline untouched until the edit ends, then draws its newest content', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = pricingTree();
    renderer.render(input(frame(tree)));
    const headline = layer(host, 'headline');
    headline.textContent = 'Plans that grow wi';

    const agentEdit = input(
      frame(
        edited(tree, (nodes) => {
          nodes['headline-text'] = text('Agent wrote this');
          (nodes.headline as Element_).styles = { 'font-size': '30px' };
          nodes['subhead-text'] = text('Agent subhead');
        }),
      ),
    );
    renderer.render(agentEdit, { skipLayerId: 'headline' });
    expect(layer(host, 'headline')).toBe(headline);
    expect(headline.textContent).toBe('Plans that grow wi');
    expect(headline.style.fontSize).toBe('28px');
    expect(layer(host, 'subhead').textContent).toBe('Agent subhead');

    renderer.render(agentEdit);
    expect(headline.textContent).toBe('Agent wrote this');
    expect(headline.style.fontSize).toBe('30px');
  });

  it('keeps a promoted layer indexed when its former parent moves beneath it', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = DesignLayerTreeV1Schema.parse({ roots: ['parent'], nodes: {
      parent: el('div', ['child']), child: el('div', []),
    } });
    const scene = frame(tree);
    renderer.render(input(scene), { skipLayerId: 'parent' });
    const moved = editLayers(scene, [
      { op: 'move', nodeId: 'child', parentId: null },
      { op: 'move', nodeId: 'parent', parentId: 'child' },
    ], scene.frameRevision + 1).frame;
    renderer.render(input(moved));

    const promoted = layer(host, 'child');
    expect(layer(host, 'parent').parentElement).toBe(promoted);
    expect(renderer.layerElement('child')).toBe(promoted);
    let hit: string | null = null;
    host.addEventListener('pointerdown', event => { hit = renderer.layerIdAt(event); });
    promoted.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(hit).toBe('child');
  });

  it('finds the innermost drawn layer on an event path through the shadow root', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    renderer.render(input());
    let hit: string | null = null;
    host.addEventListener('pointerdown', (event) => {
      hit = renderer.layerIdAt(event);
    });
    layer(host, 'team-photo').dispatchEvent(
      new Event('pointerdown', { bubbles: true, composed: true }),
    );
    expect(hit).toBe('team-photo');
    renderer
      .frameRoot()
      .dispatchEvent(
        new Event('pointerdown', { bubbles: true, composed: true }),
      );
    expect(hit).toBeNull();
  });

  it('resolves a nested click only to an existing prototype frame', () => {
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host);
    const tree = { roots: ['button'], nodes: {
      button: el('button', ['label'], { attributes: { 'data-design-target': 'details' } }),
      label: el('span'),
    } };
    renderer.render(input(frame(tree)));
    const label = layer(host, 'label');
    let destination: string | null | undefined;
    label.addEventListener('click', event => {
      destination = renderer.prototypeTargetAt(event, { details: frame(undefined, { frameId: 'details' }) });
    });
    label.click();
    expect(destination).toBe('details');

    renderer.render(input(frame(edited(tree, nodes => {
      nodes.button = el('button', ['label'], { attributes: { 'data-design-target': 'missing' } });
    }))));
    label.click();
    expect(destination).toBeNull();
    renderer.dispose();
  });

  it('registers each offline font face once with the document and removes only its own faces on dispose', () => {
    const added: FontFace[] = [];
    const fontSet = {
      add: (face: FontFace) => {
        added.push(face);
        return fontSet as unknown as FontFaceSet;
      },
      delete: (face: FontFace) =>
        added.splice(added.indexOf(face), 1).length > 0,
    };
    const created: Array<{ family: string; descriptors: unknown }> = [];
    class FakeFontFace {
      constructor(
        readonly family: string,
        _source: unknown,
        descriptors: unknown,
      ) {
        created.push({ family, descriptors });
      }
      load() {
        return Promise.resolve(this);
      }
    }
    const host = mountHost();
    const renderer = attachDesignFrameRenderer(host, {
      fonts: {
        set: fontSet,
        FontFace: FakeFontFace as unknown as typeof FontFace,
      },
    });
    const twinHost = mountHost();
    const twin = attachDesignFrameRenderer(twinHost, {
      fonts: { set: fontSet, FontFace: FakeFontFace as unknown as typeof FontFace },
    });
    const serif: DesignFontFace = {
      family: 'Instrument Serif',
      weight: '400',
      style: 'normal',
      bytes: Uint8Array.of(119, 79, 70, 50),
    };
    const fonts = [serif];
    renderer.render(input(frame(), { fonts }));
    twin.render(input(frame(), { width: 390, fonts }));
    renderer.render(
      input(frame(undefined, { frameRevision: 2 }), {
        fonts: [{ ...serif, bytes: Uint8Array.of(119, 79, 70, 50) }],
      }),
    );
    expect(created).toEqual([
      {
        family: 'Instrument Serif',
        descriptors: { weight: '400', style: 'normal' },
      },
    ]);
    expect(added).toHaveLength(1);

    renderer.render(input());
    expect(added).toHaveLength(1);
    twin.dispose();
    expect(added).toHaveLength(0);
    renderer.dispose();
    expect(host.shadowRoot?.childNodes.length ?? 0).toBe(0);
    expect(twinHost.shadowRoot?.childNodes.length ?? 0).toBe(0);
  });
});

it.each(['ISC', 'MIT', 'CC0', 'Not stated'])('retains %s icon attribution without changing its layout with a caption', rights => {
  const tree = DesignLayerTreeV1Schema.parse({ roots: ['icon'], nodes: {
    icon: el('svg', [], { namespace: 'svg', attributes: { 'data-design-credit': 'Icon Author', 'data-design-rights': rights } }),
  } });
  const code = compileDesignRenderDocument({ frame: frame(tree), viewport: { width: 48, height: 48 }, tokens: {} });
  expect(code).toContain('data-design-credit="Icon Author"');
  expect(code).not.toContain('<figcaption');
});
describe.each(['react-inline', 'react-tailwind'] as const)('%s export', format => {
  it.each([
    ['source order', '.card { padding-left: 4px; padding: 8px; padding-left: 24px; }'],
    ['selector specificity', '#hero { padding-left: 24px; } .card { padding: 8px; }'],
  ])('renders the winning left inset by %s', (_reason, stylesheet) => {
    const tree = DesignLayerTreeV1Schema.parse({ roots: ['card'], nodes: {
      card: el('section', [], { attributes: { class: 'card', id: 'hero' } }),
    } });
    const { code } = exportDesignCode(format, {
      frame: frame(tree, { stylesheet }), viewport: { width: 120, height: 80 }, tokens: {},
    });
    const style = /<section[^>]*\bstyle=\{(\{[^}]*\}) as CSSProperties\}/u.exec(code)?.[1];
    if (!style) throw new Error('Expected the exported section styles');
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(createElement('section', { style: JSON.parse(style) as CSSProperties }));
    expect(container.querySelector('section')?.style.paddingLeft).toBe('24px');
    expect(container.querySelector('section')?.style.paddingRight).toBe('8px');
  });
});

it('includes required vector credits in SVG-only exports through the HTML branch', () => {
  const tree = DesignLayerTreeV1Schema.parse({ roots: ['icon'], nodes: {
    icon: el('svg', [], { namespace: 'svg', attributes: { 'data-design-credit': 'Icon Author', 'data-design-rights': 'CC-BY 4.0' } }),
  } });
  const code = exportDesignCode('svg', { frame: frame(tree), viewport: { width: 48, height: 48 }, tokens: {} }).code;
  expect(code).toContain('<foreignObject');
  expect(code).toContain('<figcaption>Icon Author · CC-BY 4.0</figcaption>');
});

it('reports album photos in frame order and draws an individual photo using its frame renderer', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = mountHost();
  const photoHost = mountHost();
  const image = createDesignPackageAssetV1('image/gif', Uint8Array.of(71, 73, 70, 56, 57, 97));
  const tree = DesignLayerTreeV1Schema.parse({ roots: ['photo'], nodes: { photo: el('img', [], { assetId: image.assetId }) } });
  const work = DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: [image.assetId], themeModes: [],
    nodes: { first: { kind: 'frame', title: 'First', children: [] }, second: { kind: 'frame', title: 'Second', children: [] } },
    roots: ['second', 'first'],
    frames: { first: { ...frame(tree), frameId: 'first' }, second: { ...frame(tree), frameId: 'second' } },
    viewports: [{ id: 'desktop', name: 'Desktop', width: 640, height: 480 }],
  });
  const connect = vi.fn<(anchors: ArtifactReviewAnchorsV1) => void>();
  const dispose = designPreviewBrowser.mount(root, {
    title: 'Album', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 },
    body: { kind: 'binary', bytes: encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image], fontFaces: [] }), mime: DESIGN_PACKAGE_MIME_V1 },
    networkOff: true, signal: new AbortController().signal,
    review: { connect, observePins: () => () => {}, selectPin: () => {} },
  });
  try {
    const album = connect.mock.calls[0]?.[0].album;
    expect(album?.map(({ frameId, nodeId, title }) => [frameId, nodeId, title])).toEqual([
      ['second', 'photo', 'Second'], ['first', 'photo', 'First'],
    ]);
    // The whole photo carries its name once and the zoom, no tools for looking through a design.
    expect(root.querySelector('.design-preview__label')?.textContent).toBe('Second640 × 480');
    expect([...root.querySelectorAll('[role=toolbar] :is(button, select)')].map(control => control.getAttribute('aria-label')))
      .toEqual(['Zoom out', 'Fit to screen', 'Zoom in']);
    const unmountPhoto = album?.[0]?.mount(photoHost);
    expect(layer(photoHost.firstElementChild as HTMLElement, 'photo').getAttribute('src')).toMatch(/^data:image\/gif;base64,/);
    unmountPhoto?.();
    expect(photoHost.childElementCount).toBe(0);
  } finally {
    dispose?.();
    vi.unstubAllGlobals();
  }
});

it('opens a set of photos on its first photo, without the empty frame it started with', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = mountHost();
  const image = createDesignPackageAssetV1('image/gif', Uint8Array.of(71, 73, 70, 56, 57, 97));
  const photo = DesignLayerTreeV1Schema.parse({ roots: ['photo'], nodes: { photo: el('img', [], { assetId: image.assetId }) } });
  const starter = { ...frame(DesignLayerTreeV1Schema.parse({ roots: [], nodes: {} })), frameId: 'frame-1', frameRevision: 1 };
  const work = DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, assets: [image.assetId], themeModes: [],
    nodes: { 'frame-1': { kind: 'frame', title: 'Frame 1', children: [] },
      first: { kind: 'frame', title: 'First', children: [] }, second: { kind: 'frame', title: 'Second', children: [] } },
    roots: ['frame-1', 'first', 'second'],
    frames: { 'frame-1': starter, first: { ...frame(photo), frameId: 'first', viewportId: 'small' }, second: { ...frame(photo), frameId: 'second', viewportId: 'large' } },
    viewports: [{ id: 'desktop', name: 'Desktop', width: 640, height: 480 },
      { id: 'small', name: 'First', width: 320, height: 320 }, { id: 'large', name: 'Second', width: 960, height: 480 }],
  });
  const dispose = designPreviewBrowser.mount(root, {
    title: 'Album', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 },
    body: { kind: 'binary', bytes: encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image], fontFaces: [] }), mime: DESIGN_PACKAGE_MIME_V1 },
    networkOff: true, signal: new AbortController().signal,
  });
  try {
    expect(root.querySelector('.design-preview__label')?.textContent).toBe('First320 × 320');
    expect([...root.querySelectorAll('select option')].map(option => option.textContent)).toEqual(['First', 'Second']);
  } finally {
    dispose?.();
    vi.unstubAllGlobals();
  }
});
