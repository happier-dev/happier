import { describe, expect, it } from 'vitest';
import {
  DesignWorkV1Schema,
  editDesignWorkLayers,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { serializeDesignMarkup } from '../../artifacts/designCode.js';
import { DESIGN_CODE_EXPORT_FORMATS, exportDesignCode } from '../../artifacts/designExport.js';
import { compileDesignRenderDocument, compileDesignRenderSvg } from '../../render/compileDesignRenderDocument.js';
import { createDesignPackageAssetV1 } from '../../artifacts/designPackageV1.js';
import { placeDesignBlock, projectDesignBlockLayer, releaseDesignBlockInstance } from '../../artifacts/designBlocks.js';
import { DesignSystemV1Schema } from '../../artifacts/designSystemV1.js';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import {
  designLayerMask,
  duplicateDesignLayers,
  releaseDesignLayerMask,
  setDesignMaskMode,
  useDesignLayerAsMask,
} from './designLayerCommands.js';

function heroArt(): DesignWorkV1 {
  return DesignWorkV1Schema.parse({
    v: 1,
    kind: 'design_work.v1',
    roots: ['card'],
    nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
    frames: {
      card: {
        frameId: 'card',
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: {
          roots: ['art', 'title'],
          nodes: {
            art: {
              kind: 'element',
              namespace: 'svg',
              tag: 'svg',
              attributes: { viewBox: '0 0 100 100', 'data-name': 'Hero art' },
              styles: {},
              children: ['blob', 'shapes'],
            },
            blob: {
              kind: 'element',
              namespace: 'svg',
              tag: 'circle',
              attributes: {
                cx: '50',
                cy: '50',
                r: '40',
                fill: 'white',
                'data-name': 'Blob',
              },
              styles: {},
              children: [],
            },
            shapes: {
              kind: 'element',
              namespace: 'svg',
              tag: 'g',
              attributes: { 'data-name': 'Brand shapes' },
              styles: {},
              children: ['square'],
            },
            square: {
              kind: 'element',
              namespace: 'svg',
              tag: 'rect',
              attributes: { width: '100', height: '100', fill: 'tomato' },
              styles: {},
              children: [],
            },
            title: {
              kind: 'element',
              namespace: 'html',
              tag: 'h1',
              attributes: {},
              styles: {},
              children: [],
            },
          },
        },
      },
    },
    viewports: [],
    themeModes: [],
    assets: [],
  });
}

describe('Use as mask / Release mask (one atomic layers/edit each)', () => {
  it('makes a shape mask its sibling through a same-document <defs><mask>, then releases it exactly', () => {
    const work = heroArt();
    const before = work.frames.card!.layerTree;
    const operations = useDesignLayerAsMask(
      before,
      'blob',
      'alpha',
      () => 'm1',
    )!;
    expect(operations).toBeDefined();
    const masked = editDesignWorkLayers(work, 'card', operations, 2);
    const tree = masked.work.frames.card!.layerTree;

    expect(designLayerMask(tree, 'blob')).toEqual({
      maskLayerId: 'm1',
      targetId: 'shapes',
      mode: 'alpha',
    });
    expect(tree.nodes.art).toMatchObject({
      children: [expect.any(String), 'shapes'],
    });
    expect(tree.nodes.shapes).toMatchObject({
      attributes: { mask: 'url(#mask-m1)' },
    });
    expect(tree.nodes.m1).toMatchObject({
      tag: 'mask',
      attributes: { id: 'mask-m1' },
      styles: { 'mask-type': 'alpha' },
      children: ['blob'],
    });

    // The served markup carries one scoped <mask> and the reference points at it.
    const markup = serializeDesignMarkup(tree, { referenceScope: 'card' });
    const id = /<mask id="([^"]+)"/u.exec(markup)?.[1];
    expect(id).toMatch(/^sc-card-/u);
    expect(markup).toContain(`mask="url(#${id})"`);

    const luminance = editDesignWorkLayers(
      masked.work,
      'card',
      setDesignMaskMode(tree, 'blob', 'luminance')!,
      3,
    );
    expect(
      designLayerMask(luminance.work.frames.card!.layerTree, 'blob')?.mode,
    ).toBe('luminance');

    const released = editDesignWorkLayers(
      masked.work,
      'card',
      releaseDesignLayerMask(tree, 'blob')!,
      3,
    );
    expect(released.work.frames.card!.layerTree).toEqual(before);
    expect(
      designLayerMask(released.work.frames.card!.layerTree, 'blob'),
    ).toBeUndefined();

    // One Undo restores the unmasked tree from the single batch's inverse.
    expect(
      editDesignWorkLayers(masked.work, 'card', masked.inverse, 3).work.frames
        .card!.layerTree,
    ).toEqual(before);
  });

  it('offers nothing for a last sibling or an unrelated layer to release', () => {
    const tree = heroArt().frames.card!.layerTree;
    expect(useDesignLayerAsMask(tree, 'title', 'alpha')).toBeUndefined();
    expect(useDesignLayerAsMask(tree, 'shapes', 'alpha')).toBeUndefined();
    expect(releaseDesignLayerMask(tree, 'blob')).toBeUndefined();
  });

  it.each(['div', 'h1', 'img', 'svg'])('uses a top-level %s element as a sibling mask and releases it exactly', tag => {
    const work = heroArt();
    const frame = work.frames.card!;
    const before = frame.layerTree;
    const id = tag === 'svg' ? 'art' : 'title';
    const target = id === 'art' ? 'title' : 'art';
    before.roots = [id, target];
    const source = before.nodes[id]!;
    if (source.kind === 'element') {
      source.tag = tag;
      source.styles = { width: '100px', height: '100px' };
      if (tag === 'h1') {
        source.children = ['glyphs'];
        before.nodes.glyphs = { kind: 'text', text: 'Masked' };
      }
    }
    const assets = new Map<string, ReturnType<typeof createDesignPackageAssetV1>>();
    if (tag === 'img' && source.kind === 'element') {
      const asset = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
      source.styles['object-fit'] = 'cover';
      source.styles['object-position'] = '100% 0%';
      source.assetId = asset.assetId;
      work.assets.push(asset.assetId);
      assets.set(asset.assetId, asset);
    }
    const operations = useDesignLayerAsMask(before, id, 'alpha', () => 'm2');
    expect(operations).toBeDefined();
    const masked = editDesignWorkLayers(work, 'card', operations!, 2);
    const tree = masked.work.frames.card!.layerTree;
    expect(designLayerMask(tree, id)).toMatchObject({ targetId: target, mode: 'alpha' });
    const markup = serializeDesignMarkup(tree, { referenceScope: 'card', assets });
    const definition = /<mask id="([^"]+)"/u.exec(markup)?.[1];
    expect(definition).toBeDefined();
    expect(markup).toContain(`url(#${definition})`);
    if (tag === 'div') expect(markup).toMatch(/<mask[^>]+><rect/u);
    if (tag === 'h1') expect(markup).toMatch(/<mask[^>]+><text[^>]+>Masked<\/text>/u);
    if (tag === 'img') {
      expect(markup).toMatch(/<mask[^>]+><image[^>]+href="data:image\/png;base64,/u);
      expect(markup).toContain('preserveAspectRatio="xMaxYMin slice"');
    }
    expect(DesignWorkV1Schema.safeParse(masked.work).success).toBe(true);
    expect(editDesignWorkLayers(masked.work, 'card', releaseDesignLayerMask(tree, id)!, 3).work.frames.card!.layerTree).toEqual(before);
  });

  it('projects authored selectors and stylesheet fragments through exports and the render compiler', () => {
    const work = heroArt();
    const original = work.frames.card!;
    const frame = editDesignWorkLayers(work, 'card', useDesignLayerAsMask(original.layerTree, 'blob', 'alpha', () => 'm1')!, 2)
      .work.frames.card!;
    frame.stylesheet = '#mask-m1 { opacity: 0.6 } .masked { mask: url("#mask-m1") }';
    const title = frame.layerTree.nodes.title!;
    if (title.kind === 'element') title.attributes.class = 'masked';
    const input = { frame, viewport: { width: 100, height: 100 }, tokens: {} };
    for (const format of DESIGN_CODE_EXPORT_FORMATS) {
      const { code } = exportDesignCode(format, input);
      expect(code).not.toContain('#mask-m1');
      const definition = /id=(?:\{)?"(sc-[\w-]+-m1)"/u.exec(code)?.[1];
      expect(definition).toBeDefined();
      expect(code).toContain(`#${definition}`);
      expect(code).toContain('0.6');
    }
    const document = compileDesignRenderDocument(input);
    expect(document).not.toContain('#mask-m1');
    expect(document).toContain('.masked { mask: url("#sc-card-m1") }');
    expect(document).toMatch(/#sc-card-m1[^{}]*\{ opacity: 0\.6 \}/u);
    expect(compileDesignRenderSvg(input)).not.toContain('#mask-m1');
  });

  it('uses paint from an authored CSS class when projecting an HTML shape into a mask', () => {
    const work = heroArt();
    const original = work.frames.card!;
    const source = original.layerTree.nodes.title!;
    if (source.kind !== 'element') throw new Error('Expected mask source');
    source.styles = { width: '100px', height: '100px' };
    source.attributes.class = 'mask-paint';
    original.layerTree.roots = ['title', 'art'];
    original.stylesheet = '.mask-paint { background-color: #676767 }';
    const masked = editDesignWorkLayers(work, 'card', useDesignLayerAsMask(original.layerTree, 'title', 'luminance', () => 'm2')!, 2);
    const frame = masked.work.frames.card!;
    const markup = compileDesignRenderDocument({ frame, viewport: { width: 100, height: 100 }, tokens: {} });
    expect(markup).toMatch(/<rect[^>]+style="[^"]*fill:#676767/u);
  });

  it('two copies of the masked art each resolve to their own mask', () => {
    const work = heroArt();
    const once = editDesignWorkLayers(
      work,
      'card',
      useDesignLayerAsMask(
        work.frames.card!.layerTree,
        'blob',
        'alpha',
        () => 'm1',
      )!,
      2,
    ).work;
    const tree = once.frames.card!.layerTree;
    // A duplicated copy keeps the authored mask id, as Duplicate and block inserts do.
    const copy = Object.fromEntries(
      Object.entries(tree.nodes)
        .filter(([id]) => id !== 'title')
        .map(([id, node]) => [
          `${id}-2`,
          node.kind === 'element'
            ? { ...node, children: node.children.map((child) => `${child}-2`) }
            : node,
        ]),
    );
    const doubled = {
      roots: ['art', 'art-2'],
      nodes: { ...tree.nodes, ...copy },
    };
    const markup = serializeDesignMarkup(doubled, { referenceScope: 'card' });
    const ids = [...markup.matchAll(/<mask id="([^"]+)"/gu)].map(
      (match) => match[1],
    );
    const refs = [...markup.matchAll(/mask="url\(#([^)]+)\)"/gu)].map(
      (match) => match[1],
    );
    expect(new Set(ids).size).toBe(2);
    expect(refs).toEqual(ids);
  });
});


function editableMaskedTarget(kind: 'HTML' | 'SVG') {
  const work = heroArt();
  const tree = work.frames.card!.layerTree;
  if (kind === 'HTML') {
    const source = tree.nodes.title!;
    if (source.kind !== 'element') throw new Error('Expected mask source');
    source.styles = { width: '60px', height: '60px', 'background-color': 'white' };
    tree.roots = ['title', 'art'];
  }
  const sourceId = kind === 'HTML' ? 'title' : 'blob';
  const targetId = kind === 'HTML' ? 'art' : 'shapes';
  const operation = useDesignLayerAsMask(tree, sourceId, 'alpha', () => 'editable-mask')!;
  return { work: editDesignWorkLayers(work, 'card', operation, 2).work, sourceId, targetId };
}

function reopenMaskWork(work: DesignWorkV1): DesignWorkV1 {
  return DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work)));
}

it.each(['HTML', 'SVG'] as const)('places a Library selection with two independent editable %s masks', kind => {
  const { work, targetId } = editableMaskedTarget(kind);
  const projection = projectDesignBlockLayer(work, work.frames.card!, targetId);
  const { tree } = releaseDesignBlockInstance(projection, undefined);
  const system = DesignSystemV1Schema.parse(JSON.parse(JSON.stringify({
    v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
    provenance: [], specimens: [], assets: [],
    blocks: [{ id: 'hero', revision: 1, title: 'Masked Hero', layerTree: tree }],
  })));
  let index = 0;
  const copies = [1, 2].map(() => placeDesignBlock(system.blocks![0]!, 'library', () => `inserted-${++index}`));
  const inserted = editDesignWorkLayers(heroArt(), 'card', copies.map(({ layerTree }) =>
    ({ op: 'insert_layers', parentId: null, layerTree })), 2);
  const reopened = reopenMaskWork(inserted.work);
  const frame = reopened.frames.card!;
  const sources = Object.keys(frame.layerTree.nodes).filter(id => designLayerMask(frame.layerTree, id));
  expect(sources).toHaveLength(2);
  const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
  const expectMasks = (code: string) => {
    const ids = [...code.matchAll(/<mask\b[^>]*id=(?:\{)?"([^"]+)"/gu)].map(match => match[1]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(code).toContain(`url(#${id})`);
  };
  for (const format of DESIGN_CODE_EXPORT_FORMATS) expectMasks(exportDesignCode(format, input).code);
  expectMasks(compileDesignRenderSvg(input));
  const released = editDesignWorkLayers(reopened, 'card', releaseDesignLayerMask(frame.layerTree, sources[0]!)!, 3);
  const releasedTree = reopenMaskWork(released.work).frames.card!.layerTree;
  expect(designLayerMask(releasedTree, sources[0]!)).toBeUndefined();
  expect(designLayerMask(releasedTree, sources[1]!)).toEqual(designLayerMask(frame.layerTree, sources[1]!));
  expect(reopenMaskWork(editDesignWorkLayers(released.work, 'card', released.inverse, 4).work).frames.card!.layerTree)
    .toEqual(frame.layerTree);
});

it.each(['HTML', 'SVG'] as const)('lets a duplicated target keep its %s mask when the original is released', kind => {
  const { work, sourceId, targetId } = editableMaskedTarget(kind);
  const duplicated = duplicateDesignLayers(work.frames.card!.layerTree, [targetId]);
  const copied = editDesignWorkLayers(work, 'card', duplicated.operations, 3);
  const copiedTree = copied.work.frames.card!.layerTree;
  const released = editDesignWorkLayers(copied.work, 'card', releaseDesignLayerMask(copiedTree, sourceId)!, 4);
  const reopened = reopenMaskWork(released.work);
  const tree = reopened.frames.card!.layerTree;
  expect(Object.keys(tree.nodes).find(id => designLayerMask(tree, id)?.targetId === duplicated.ids[0])).toBeDefined();
  expect(designLayerMask(tree, sourceId)).toBeUndefined();
  expect(reopenMaskWork(editDesignWorkLayers(released.work, 'card', released.inverse, 5).work).frames.card!.layerTree)
    .toEqual(copiedTree);
});

it('keeps the duplicate of an HTML layer masked by a CSS-sized SVG', () => {
  const work = heroArt();
  const frame = work.frames.card!;
  frame.layerTree = importDesignHtml(
    '<svg style="position:absolute;width:0;height:0"><defs><mask id="m"><rect width="80" height="60" fill="white"/></mask></defs></svg>'
    + '<div style="width:160px;height:120px;mask-image:url(#m)">Target</div>',
  );
  const [originalHolder, target] = frame.layerTree.roots;
  const duplicate = duplicateDesignLayers(frame.layerTree, [target!]);
  const copied = editDesignWorkLayers(work, 'card', [
    ...duplicate.operations,
    { op: 'delete', nodeId: originalHolder! },
    { op: 'delete', nodeId: target! },
  ], 2).work;
  const tree = reopenMaskWork(copied).frames.card!.layerTree;
  const rendered = importDesignHtml(serializeDesignMarkup(tree, { referenceScope: 'card' }));
  const mask = Object.values(rendered.nodes).find(layer => layer.kind === 'element' && layer.namespace === 'svg' && layer.tag === 'mask');
  const html = Object.values(rendered.nodes).find(layer => layer.kind === 'element' && layer.tag === 'div' && layer.styles['mask-image']);
  expect(mask).toBeDefined();
  if (mask?.kind !== 'element' || html?.kind !== 'element') throw new Error('Expected the copied SVG mask and HTML target');
  expect(html.styles['mask-image']).toBe(`url(#${mask.attributes.id})`);
  expect(mask.attributes.id).not.toBe('m');
});

describe('HTML mask paint survives export', () => {
  function maskFromHtml(html: string, mode: 'alpha' | 'luminance' = 'luminance') {
    const work = heroArt();
    const frame = work.frames.card!;
    frame.layerTree = importDesignHtml(`${html}<div style="width:200px;height:100px;background:red"></div>`);
    const sourceId = frame.layerTree.roots[0]!;
    const original = structuredClone(frame.layerTree);
    const operations = useDesignLayerAsMask(frame.layerTree, sourceId, mode, () => 'paint-mask')!;
    expect(operations).toBeDefined();
    const masked = editDesignWorkLayers(work, 'card', operations, 2);
    return { frame: masked.work.frames.card!, original, sourceId };
  }

  it('keeps four different corners in an HTML mask across save and export', () => {
    const { frame } = maskFromHtml('<div style="width:200px;height:100px;border-radius:4px 12px 20px 30px;background:white"></div>', 'alpha');
    const saved = editDesignWorkLayers({ ...heroArt(), frames: { card: frame } }, 'card',
      [{ op: 'set_frame_styles', styles: { color: 'red' } }], 3).work;
    const reopened = JSON.parse(JSON.stringify(saved)) as typeof saved;
    const input = { frame: reopened.frames.card!, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [compileDesignRenderDocument(input), compileDesignRenderSvg(input), serializeDesignMarkup(input.frame.layerTree, { referenceScope: 'card' })]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1];
      expect(mask).toMatch(/d="[^"]*A12 12 [^"]*A20 20 [^"]*A30 30 [^"]*A4 4 /u);
    }
  });

  it('keeps the authored transform and clip on a grouped mask’s paint', () => {
    const { frame } = maskFromHtml('<div style="width:200px;height:100px;transform:rotate(45deg);clip-path:ellipse(40% 30% at 50% 50%);background:linear-gradient(white, black)"></div>', 'alpha');
    const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [exportDesignCode('html-css', input).code, compileDesignRenderDocument(input), compileDesignRenderSvg(input)]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1];
      const paint = /<g\b[^>]*>[\s\S]*?<\/g>/u.exec(mask ?? '')?.[0];
      expect(paint).toBeDefined();
      expect(paint).toMatch(/rotate\(45(?:deg)?\)/u);
      expect(paint).toMatch(/ellipse\(40% 30% at 50% 50%\)/u);
      expect(paint).toMatch(/fill:url\(#/u);
    }
  });

  it('keeps nested inline text and its authored paint inside the SVG mask', () => {
    const { frame, original, sourceId } = maskFromHtml('<h1 style="width:200px;height:100px;color:white">Hello <span style="font-weight:700;color:gray">nested <em>letters</em></span>!</h1>');
    const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [compileDesignRenderDocument(input), compileDesignRenderSvg(input), serializeDesignMarkup(frame.layerTree, { referenceScope: 'card' })]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1];
      expect(mask).toBeDefined();
      expect(mask).toContain('Hello ');
      expect(mask).toContain('nested ');
      expect(mask).toContain('letters');
      expect(mask).toContain('fill:gray');
      expect(mask).not.toMatch(/<(?:span|em)\b/u);
    }
    expect(editDesignWorkLayers({ ...heroArt(), frames: { card: frame } }, 'card', releaseDesignLayerMask(frame.layerTree, sourceId)!, 3).work.frames.card!.layerTree).toEqual(original);
  });

  it.each([
    ['linear-gradient(90deg, transparent 0%, white 100%)', 'linearGradient'],
    ['radial-gradient(circle 40px at 25% 50%, transparent 0%, white 100%)', 'radialGradient'],
    ['radial-gradient(circle at center, transparent, white)', 'radialGradient'],
    ['radial-gradient(ellipse at 25% 50%, transparent, white)', 'radialGradient'],
  ])('exports %s as a referenced SVG paint server', (css, tag) => {
    const { frame } = maskFromHtml(`<div style="width:200px;height:100px;background-color:black;background-image:${css}"></div>`);
    const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [compileDesignRenderDocument(input), compileDesignRenderSvg(input), serializeDesignMarkup(frame.layerTree, { referenceScope: 'card' })]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1];
      expect(mask).toBeDefined();
      expect(mask).toContain(`<${tag}`);
      const definition = /<(?:linearGradient|radialGradient)\b[^>]*id="([^"]+)"/u.exec(mask!)?.[1];
      expect(definition).toBeDefined();
      expect(mask).toContain(`url(#${definition})`);
      expect(mask).toContain('stop-color:transparent');
      expect(mask).toContain('stop-color:white');
      expect(mask).not.toMatch(/fill:(?:linear|radial)-gradient/u);
    }
  });
  it('paints a conic shape used as a mask', () => {
    const { frame } = maskFromHtml('<div style="width:200px;height:100px;background-image:conic-gradient(from 90deg at 25% 50%, white 0% 50%, transparent 50%, black 100%)"></div>'
      .replace('white 0% 50%', 'white 0%, white 50%'));
    const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [compileDesignRenderDocument(input), compileDesignRenderSvg(input), serializeDesignMarkup(frame.layerTree, { referenceScope: 'card' })]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1] ?? '';
      // Half the turn is one colour and the other half fades in 3° sectors around the authored centre.
      expect(mask.match(/<polygon\b[^>]*points="50,50 [^"]*"[^>]*fill:white/gu)).toHaveLength(2);
      expect(mask.match(/<polygon\b[^>]*points="50,50 [^"]*"[^>]*fill:color-mix/gu)).toHaveLength(60);
      expect(mask).not.toContain('fill:transparent');
    }
  });

  it.each(['alpha', 'luminance'] as const)('clips conic mask paint to its glyphs in %s mode', mode => {
    const { frame } = maskFromHtml('<h1 style="width:200px;height:100px;background-image:conic-gradient(white 0%, white 50%, transparent 50%, transparent 100%);background-clip:text;color:transparent">Hello <span>nested</span></h1>', mode);
    const input = { frame, viewport: { width: 200, height: 100 }, tokens: {} };
    for (const code of [compileDesignRenderDocument(input), compileDesignRenderSvg(input), serializeDesignMarkup(frame.layerTree, { referenceScope: 'card' })]) {
      const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1] ?? '';
      const clip = /<clipPath\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/clipPath>/u.exec(mask);
      expect(clip?.[2]).toMatch(/<text[^>]*>Hello <tspan[^>]*>nested<\/tspan><\/text>/u);
      expect(mask).toContain(`clip-path="url(#${clip?.[1]})"`);
      expect(mask).toMatch(/<polygon\b[^>]*fill:white/u);
      expect(mask).toMatch(/<polygon\b[^>]*fill:transparent/u);
    }
  });

  it('fills nested gradient-clipped text glyphs without a rectangular mask background', () => {
    const { frame } = maskFromHtml('<h1 style="width:200px;height:100px;background-image:linear-gradient(90deg, transparent, white);background-clip:text;color:transparent">Hello <span>nested</span></h1>');
    const code = compileDesignRenderDocument({ frame, viewport: { width: 200, height: 100 }, tokens: {} });
    const mask = /<mask\b[^>]*>([\s\S]*?)<\/mask>/u.exec(code)?.[1];
    expect(mask).toContain('nested');
    expect(mask).toMatch(/<text[^>]+style="[^"]*fill:url\(#/u);
    expect(mask).not.toContain('<rect');
  });

});
