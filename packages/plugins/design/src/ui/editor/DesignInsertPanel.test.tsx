// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createPricingWork } from '../../testkit/pricingWork.js';
import { createDesignMediaSourceAsset } from '../../artifacts/designMediaImport.js';
import { createDesignPackageAssetV1 } from '../../artifacts/designPackageV1.js';
import { DesignInsertPanel, type DesignInsertCategory, type DesignInsertCommands, type DesignInsertSources } from './DesignInsertPanel.js';

async function mount(category: DesignInsertCategory, commands: DesignInsertCommands, sources: DesignInsertSources = {}, extra: Partial<Parameters<typeof DesignInsertPanel>[0]> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Panel() {
    const [chosen, choose] = useState(category);
    return <DesignInsertPanel placement="dock" category={chosen} onCategory={choose} sources={sources} commands={commands}
      work={createPricingWork()} onClose={() => root.render(null)} {...extra} />;
  }
  await act(async () => root.render(<Panel />));
  onTestFinished(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  return host;
}
const button = (host: HTMLElement, name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(row => (row.getAttribute('aria-label') ?? row.textContent)?.startsWith(name))!;

it('Insert category arrows retain focus on the next tab when its search field mounts', async () => {
  const host = await mount('textures', { shape() {}, media: async () => true }, { browse: async () => ({ kind: 'sources', sources: [{ sourceId: 'local', kind: 'sticker', name: 'Stickers', delivery: 'copied', offline: true }] }) });
  const tab = host.querySelector<HTMLButtonElement>('[data-category="textures"]')!;
  tab.focus();
  await act(async () => tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(host.querySelector('[data-category="stickers"]'));
});

it('Insert does not replace an image after its panel was dismissed during acquisition', async () => {
  let finish!: (value: Awaited<ReturnType<NonNullable<DesignInsertSources['browse']>>>) => void;
  const media = vi.fn(async () => true);
  const host = await mount('photos', { shape() {}, media }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op === 'search') return { kind: 'results', items: [{ itemRef: 'one', label: 'Dunes' }] };
    return new Promise(resolve => { finish = resolve; });
  } }, { replace: { frameId: 'pricing-page', layerId: 'image', frame: 'Pricing', layer: 'Image' } });
  await act(async () => button(host, 'Dunes').click());
  await act(async () => button(host, 'Cancel replace').click());
  await act(async () => finish({ kind: 'bytes', mediaType: 'image/gif', contentBase64: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', credit: null, rights: { label: 'CC0' } }));
  expect(media).not.toHaveBeenCalled();
});

it.each([false, true])('Insert keeps existing media credit when reusing an image (replace=%s)', async replacing => {
  const asset = createDesignPackageAssetV1('image/gif', Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0)));
  const original = createDesignMediaSourceAsset({ mime: 'image/gif', bytes: asset.bytes, label: 'Dunes' }, () => 'photo');
  const source = original.layerTree.nodes.photo!;
  if (source.kind !== 'element') throw new Error('Expected the intake image');
  // A stored Work retains inert provenance on the real intake-produced image.
  const attributes = { ...source.attributes, 'data-design-credit': 'A photographer', 'data-design-media-provider': 'pack' };
  original.layerTree.nodes.photo = { ...source, attributes };
  const base = createPricingWork();
  const work = { ...base, assets: [asset.assetId], frames: { ...base.frames,
    'pricing-page': { ...base.frames['pricing-page']!, layerTree: original.layerTree },
  } };
  const placed: ReturnType<typeof createDesignMediaSourceAsset>[] = [];
  const host = await mount('uploads', { shape() {}, file: async () => true, media: async item => { placed.push(createDesignMediaSourceAsset(item, () => 'copy')); return true; } }, {}, {
    work, media: { assets: new Map([[asset.assetId, asset]]) }, ...(replacing ? { replace: { frameId: 'pricing-page', layerId: 'photo', frame: 'Pricing', layer: 'Photo' } } : {}),
  });
  await act(async () => button(host, 'Dunes').click());
  expect(placed[0]?.layerTree.nodes.copy).toMatchObject({ attributes });
});

it('Insert mounts artwork only for visible component tiles', async () => {
  const observers: { show: () => void }[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) { observers.push({ show: () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }); }
    observe() {} disconnect() {} unobserve() {}
  });
  const readPreviews = vi.fn(async () => new Map([
    ['one', <span data-artwork="one">One artwork</span>],
    ['two', <span data-artwork="two">Two artwork</span>],
  ]));
  const host = await mount('components', { shape() {}, block: async () => true }, {}, { library: {
    insert: {
      destinations: async () => ({ destinations: [{ artifactId: 'library', title: 'Library' }] }),
      open: async () => ({ blocks: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }], readPreviews }),
      onInsert: async () => [],
    },
    behind: [], onUpdate: async () => {},
  } });
  expect(readPreviews).not.toHaveBeenCalled();
  await act(async () => observers[0]!.show());
  expect(host.querySelector('[data-artwork="one"]')).not.toBeNull();
  expect(host.querySelector('[data-artwork="two"]')).toBeNull();
  await act(async () => observers[1]!.show());
  expect(host.querySelector('[data-artwork="two"]')).not.toBeNull();
});

it('Insert retries an unreadable template tile and then inserts its frames', async () => {
  let reads = 0;
  const insert = vi.fn(async () => true);
  const host = await mount('templates', { shape() {}, template: insert }, { templates: {
    list: async () => [{ id: 'template', title: 'A template', project: true }],
    read: async () => { if (++reads === 1) throw new Error('Unavailable'); return { work: createPricingWork() }; },
    insert: async () => 'pricing-page',
  } });
  expect(button(host, 'A template').getAttribute('aria-label')).toContain('Could not be read');
  await act(async () => button(host, 'A template').click());
  expect(reads).toBe(2);
  await act(async () => button(host, 'A template').click());
  // The real Pricing Work has several frames: opening it leads to its frame chooser.
  await act(async () => button(host, 'Insert all ').click());
  expect(insert).toHaveBeenCalledWith({ id: 'template', label: 'A template' });
});

it('Insert leaves a design with no frames out of Templates', async () => {
  const host = await mount('templates', { shape() {}, template: vi.fn(async () => true) }, { templates: {
    list: async () => [{ id: 'blank', title: 'Untitled design', project: false }, { id: 'kit', title: 'Social kit', project: false }],
    read: async (id: string) => ({ work: id === 'blank' ? { ...createPricingWork(), frames: {} } : createPricingWork() }),
    insert: async () => 'pricing-page',
  } });
  expect(button(host, 'Untitled design')).toBeUndefined();
  expect(button(host, 'Social kit')).toBeDefined();
  expect(host.textContent).toContain('Your templates');
});

it('Insert keeps the loaded media page visible when Show more fails and retries the failed page', async () => {
  let pagingFails = true;
  const host = await mount('photos', { shape() {}, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op === 'search') {
      if (request.cursor && pagingFails) throw new Error('Cannot load more photos');
      return request.cursor ? { kind: 'results', items: [{ itemRef: 'two', label: 'Sea' }] }
        : { kind: 'results', items: [{ itemRef: 'one', label: 'Dunes' }], nextCursor: 'next' };
    }
    throw new Error('Unexpected acquisition');
  } });
  await act(async () => button(host, 'Show more').click());
  expect(button(host, 'Dunes')).toBeDefined();
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Cannot load more photos');
  pagingFails = false;
  await act(async () => button(host, 'Try again').click());
  expect(button(host, 'Dunes')).toBeDefined();
  expect([...host.querySelectorAll('button')].map(row => row.getAttribute('aria-label')).filter(label => label === 'Sea')).toHaveLength(1);
});

it.each([
  ['unsplash_unavailable', 'Unsplash isn’t configured on this Home.', false],
  ['unsplash_provider_unavailable', 'Unsplash did not answer.', true],
])('Insert offers Try again for %s only when it can help', async (code, message, retry) => {
  const host = await mount('photos', { shape() {}, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'happier.unsplash', kind: 'photo', name: 'Unsplash', delivery: 'linked', offline: true }] };
    return { kind: 'refused', code, message };
  } });
  expect(host.querySelector('[role=alert]')?.textContent).toContain(message);
  expect(Boolean(button(host, 'Try again'))).toBe(retry);
});

it('Insert shows loading while retrying a failed first media search', async () => {
  let searches = 0;
  let resolveSearch!: (result: { kind: 'results'; items: [] }) => void;
  const host = await mount('photos', { shape() {}, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op === 'search') {
      if (++searches === 1) throw new Error('Temporarily unavailable');
      return new Promise(resolve => { resolveSearch = resolve; });
    }
    throw new Error('Unexpected acquisition');
  } });
  await act(async () => button(host, 'Try again').click());
  expect(host.querySelector('[role=status][aria-label=Loading]')).not.toBeNull();
  expect(host.textContent).not.toContain('Search Photos');
  await act(async () => resolveSearch({ kind: 'results', items: [] }));
});

it.each([true, false])('Insert retries page one after a failed photo search (paged=%s)', async paged => {
  let searchFailed = false;
  const host = await mount('photos', { shape() {}, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op !== 'search') throw new Error('Unexpected acquisition');
    if (!request.query) return { kind: 'results', items: [{ itemRef: 'one', label: 'Dunes' }], ...(paged ? { nextCursor: 'next' } : {}) };
    if (!searchFailed) {
      searchFailed = true;
      throw new Error('Search unavailable');
    }
    return { kind: 'results', items: [{ itemRef: 'two', label: request.cursor ? 'Wrong page' : 'Sea' }] };
  } });
  const input = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'sea');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const showMore = button(host, 'Show more');
  expect(button(host, 'Dunes')).toBeDefined();
  await act(async () => button(host, 'Try again').click());
  expect(button(host, 'Sea')).toBeDefined();
  expect(button(host, 'Dunes')).toBeUndefined();
  expect(showMore).toBeUndefined();
});

it('Insert retries a changed collection from page one', async () => {
  let failed = false;
  const host = await mount('photos', { shape() {}, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op !== 'search') throw new Error('Unexpected acquisition');
    if (!request.collection) return { kind: 'results', items: [{ itemRef: 'one', label: 'Dunes' }], nextCursor: 'next',
      collections: [{ id: 'shore', title: 'Shore' }, { id: 'desert', title: 'Desert' }] };
    if (!failed) {
      failed = true;
      throw new Error('Collection unavailable');
    }
    return { kind: 'results', items: [{ itemRef: 'two', label: request.cursor ? 'Wrong page' : 'Sea' }] };
  } });
  await act(async () => button(host, 'Shore').click());
  expect(button(host, 'Dunes')).toBeDefined();
  const showMore = button(host, 'Show more');
  await act(async () => button(host, 'Try again').click());
  expect(button(host, 'Sea')).toBeDefined();
  expect(button(host, 'Dunes')).toBeUndefined();
  expect(showMore).toBeUndefined();
});

it('Insert retries a pack search from page one when the previous search had more uploads', async () => {
  let searchFailed = false;
  const host = await mount('uploads', { shape() {}, file: async () => true, media: async () => true }, { browse: async request => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'local', kind: 'photo', name: 'Photos', delivery: 'copied', offline: true }] };
    if (request.op !== 'search') throw new Error('Unexpected acquisition');
    if (!request.collection) return { kind: 'results', items: [], collections: [{ id: 'my-pack', title: 'My pack', own: true }] };
    if (!request.query) return { kind: 'results', items: [{ itemRef: 'one', label: 'Dunes' }], nextCursor: 'next' };
    if (!searchFailed) {
      searchFailed = true;
      throw new Error('Pack unavailable');
    }
    return { kind: 'results', items: [{ itemRef: 'two', label: request.cursor ? 'Wrong page' : 'Sea' }] };
  } });
  const input = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'sea');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const showMore = button(host, 'Show more');
  expect(button(host, 'Dunes')).toBeDefined();
  await act(async () => button(host, 'Try again').click());
  expect(button(host, 'Sea')).toBeDefined();
  expect(button(host, 'Dunes')).toBeUndefined();
  expect(showMore).toBeUndefined();
});
