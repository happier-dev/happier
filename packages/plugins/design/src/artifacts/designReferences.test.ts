import { describe, expect, it } from 'vitest';
import {
  DesignLayerTreeV1Schema,
  importDesignHtml,
  isDesignCssValue,
} from './designMarkup.js';
import { projectDesignReferences } from './designReferences.js';
import { generateDesignCode, projectDesignFrameReferences, serializeDesignMarkup } from './designCode.js';
import type { DesignFrameV1 } from './designWorkV1.js';

describe('SEC D16: same-document references only', () => {
  it.each([
    'url(#fade)',
    'url("#fade")',
    "url('#fade')",
    'url( #fade )',
    'url(#a_b-1)',
  ])('accepts the fragment reference %s', (value) => {
    expect(isDesignCssValue(value)).toBe(true);
  });

  it.each([
    'url(https://example.com/x.svg#m)',
    'url(//example.com/m)',
    'url(data:image/svg+xml,<svg/>)',
    'url("data:image/png;base64,AAAA")',
    'url(#1bad)',
    'url(#)',
    'url(fade)',
    'url(\\23 fade)',
    'url(#\\66 ade)',
    'url("#fa\\de")',
    'url(#a) url(#b',
    'URL(https://x)',
    'url(javascript:alert(1))',
    'url(#a b)',
    'image-set(url(#a) 1x)',
    'src(#a)',
  ])('refuses %s', (value) => {
    expect(isDesignCssValue(value)).toBe(false);
  });

  it('routes SVG mask, filter and clip-path attributes through the same rule', () => {
    const ok = importDesignHtml(
      '<svg><g mask="url(#m)" filter="url(#f)" clip-path="url(#c)"><rect width="4" height="4"/></g></svg>',
    );
    const group = Object.values(ok.nodes).find(
      (node) => node.kind === 'element' && node.tag === 'g',
    );
    expect(group).toMatchObject({
      attributes: {
        mask: 'url(#m)',
        filter: 'url(#f)',
        'clip-path': 'url(#c)',
      },
    });
    expect(() =>
      importDesignHtml(
        '<svg><g mask="url(https://example.com/m.svg#m)"></g></svg>',
        { rejectUnsafe: true },
      ),
    ).toThrow();
    expect(() =>
      importDesignHtml(
        '<svg><g filter="url(data:image/svg+xml,x)"></g></svg>',
        { rejectUnsafe: true },
      ),
    ).toThrow();
    const dropped = importDesignHtml(
      '<svg><g clip-path="url(//evil/c)"></g></svg>',
    );
    expect(
      Object.values(dropped.nodes).find(
        (node) => node.kind === 'element' && node.tag === 'g',
      ),
    ).toMatchObject({ attributes: {} });
  });

  it('does not admit feImage or href on any new tag', () => {
    expect(() =>
      importDesignHtml(
        '<svg><filter id="f"><feImage href="https://evil/x.png"/></filter></svg>',
        { rejectUnsafe: true },
      ),
    ).toThrow();
    expect(() =>
      importDesignHtml('<svg><mask id="m"><use href="#x"/></mask></svg>', {
        rejectUnsafe: true,
      }),
    ).toThrow();
    expect(() =>
      importDesignHtml(
        '<svg><filter id="f"><feColorMatrix xlink:href="#x"/></filter></svg>',
        { rejectUnsafe: true },
      ),
    ).toThrow();
    const tree = importDesignHtml(
      '<svg><filter id="f"><feImage href="https://evil/x.png"/><feGaussianBlur stdDeviation="2"/></filter></svg>',
    );
    const tags = Object.values(tree.nodes).flatMap((node) =>
      node.kind === 'element' ? [node.tag] : [],
    );
    expect(tags).toEqual(['svg', 'filter', 'feGaussianBlur']);
    expect(
      DesignLayerTreeV1Schema.safeParse({
        roots: ['a'],
        nodes: {
          a: {
            kind: 'element',
            namespace: 'svg',
            tag: 'feImage',
            attributes: {},
            styles: {},
            children: [],
          },
        },
      }).success,
    ).toBe(false);
  });

  it('applies the rule to CSS mask, filter and clip-path declarations', () => {
    const tree = importDesignHtml(
      '<div style="mask-image: url(#fade); filter: url(&quot;#grade&quot;); clip-path: url(#c)">x</div>',
    );
    expect(tree.nodes[tree.roots[0]!]).toMatchObject({
      styles: {
        'mask-image': 'url(#fade)',
        filter: 'url("#grade")',
        'clip-path': 'url(#c)',
      },
    });
    expect(() =>
      importDesignHtml(
        '<div style="mask-image: url(https://evil/m.png)">x</div>',
        { rejectUnsafe: true },
      ),
    ).toThrow();
  });
});

/** One block, inserted twice into one frame: each copy carries the same authored mask and gradient ids. */
function twoCopiesFrame(): DesignFrameV1['layerTree'] {
  const copy = (n: string) => ({
    [`svg${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'svg',
      attributes: { 'data-design-block-id': 'card', viewBox: '0 0 10 10' },
      styles: {},
      children: [`defs${n}`, `art${n}`],
    },
    [`defs${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'defs',
      attributes: {},
      styles: {},
      children: [`mask${n}`, `grad${n}`],
    },
    [`mask${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'mask',
      attributes: { id: 'm' },
      styles: {},
      children: [`blob${n}`],
    },
    [`blob${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'circle',
      attributes: { r: '4', fill: 'white' },
      styles: {},
      children: [],
    },
    [`grad${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'linearGradient',
      attributes: { id: 'g' },
      styles: {},
      children: [],
    },
    [`art${n}`]: {
      kind: 'element',
      namespace: 'svg',
      tag: 'rect',
      attributes: {
        mask: 'url(#m)',
        fill: 'url("#g")',
        width: '10',
        height: '10',
      },
      styles: { filter: 'url(#m)' },
      children: [],
    },
  });
  return DesignLayerTreeV1Schema.parse({
    roots: ['svg1', 'svg2'],
    nodes: { ...copy('1'), ...copy('2') },
  });
}

const idsOf = (markup: string) =>
  // Markup writes ` id="x"`; React writes ` id={"x"}`.
  [...markup.matchAll(/\sid=\{?"([^"]+)"/gu)].map((match) => match[1]);
const refsOf = (markup: string) =>
  [...markup.matchAll(/url\((?:&quot;|\\"|")?#([\w-]+)/gu)].map(
    (match) => match[1],
  );

describe('one shared reference projection', () => {
  it('resolves a shared stylesheet against each copy and keeps that reference in a selection', () => {
    const layerTree = twoCopiesFrame();
    const frame: DesignFrameV1 = {
      frameId: 'cards', frameRevision: 1, layerTree, styles: {},
      stylesheet: 'rect:hover { clip-path: url(#m) }',
    };
    const projected = projectDesignFrameReferences(frame, 'cards');
    const variable = /var\((--sc-[\w-]+),/u.exec(projected.stylesheet)?.[1];
    expect(variable).toBeDefined();
    const localClip = (id: string) => {
      const layer = projected.layerTree.nodes[id];
      return layer?.kind === 'element' ? layer.styles[variable!] : undefined;
    };
    expect(localClip('svg1')).toBe('url(#sc-cards-mask1)');
    expect(localClip('svg2')).toBe('url(#sc-cards-mask2)');

    const selection = projectDesignFrameReferences(frame, 'cards', 'art2');
    expect(selection.layerTree.nodes.art2).toMatchObject({ styles: { [variable!]: 'url(#sc-cards-mask2)' } });
    expect(selection.layerTree.nodes.mask2).toMatchObject({ attributes: { id: 'sc-cards-mask2' } });
  });

  it('gives two copies of the same block distinct ids, each resolving to its own definitions', () => {
    const projected = projectDesignReferences(twoCopiesFrame(), 'frame.a');
    const ids = ['mask1', 'grad1', 'mask2', 'grad2'].map(
      (id) =>
        (projected.nodes[id] as { attributes: Record<string, string> })
          .attributes.id,
    );
    expect(new Set(ids).size).toBe(4);
    const art1 = projected.nodes.art1 as {
      attributes: Record<string, string>;
      styles: Record<string, string>;
    };
    const art2 = projected.nodes.art2 as {
      attributes: Record<string, string>;
      styles: Record<string, string>;
    };
    expect(art1.attributes.mask).toBe(`url(#${ids[0]})`);
    expect(art1.attributes.fill).toBe(`url("#${ids[1]}")`);
    expect(art1.styles.filter).toBe(`url(#${ids[0]})`);
    expect(art2.attributes.mask).toBe(`url(#${ids[2]})`);
    for (const id of ids) expect(isDesignCssValue(`url(#${id})`)).toBe(true);
  });

  it('namespaces each frame and each export so two frames never collide', () => {
    const a = projectDesignReferences(twoCopiesFrame(), 'frame-a');
    const b = projectDesignReferences(twoCopiesFrame(), 'frame-b');
    const idsA = Object.values(a.nodes).flatMap((node) =>
      node.kind === 'element' && node.attributes.id ? [node.attributes.id] : [],
    );
    const idsB = Object.values(b.nodes).flatMap((node) =>
      node.kind === 'element' && node.attributes.id ? [node.attributes.id] : [],
    );
    expect(idsA.filter((id) => idsB.includes(id))).toEqual([]);
  });

  it('keeps unreferenced ids and untouched layers as they are (structural sharing)', () => {
    const tree = DesignLayerTreeV1Schema.parse({
      roots: ['h'],
      nodes: {
        h: {
          kind: 'element',
          namespace: 'html',
          tag: 'h1',
          attributes: { id: 'hero' },
          styles: {},
          children: [],
        },
      },
    });
    expect(projectDesignReferences(tree, 'f')).toBe(tree);
    const two = twoCopiesFrame();
    const projected = projectDesignReferences(two, 'f');
    expect(projected.nodes.blob1).toBe(two.nodes.blob1);
  });

  it('every serializer writes the projected ids: HTML markup, standalone SVG and React', () => {
    const layerTree = twoCopiesFrame();
    const frame = {
      layerTree,
      styles: {},
      stylesheet: '',
    } as unknown as DesignFrameV1;
    for (const markup of [
      serializeDesignMarkup(layerTree, { referenceScope: 'f1' }),
      serializeDesignMarkup(layerTree, { referenceScope: 'f1', syntax: 'xml' }),
      generateDesignCode(
        frame,
        'react-inline',
        {},
        { referenceScope: 'f1', viewport: { width: 10, height: 10 } },
      ),
      generateDesignCode(
        frame,
        'react-tailwind',
        {},
        { referenceScope: 'f1', viewport: { width: 10, height: 10 } },
      ),
    ]) {
      const ids = idsOf(markup);
      expect(ids).toHaveLength(4);
      expect(new Set(ids).size).toBe(4);
      const refs = refsOf(markup);
      // Two copies × (mask attribute, fill attribute, filter style).
      expect(refs).toHaveLength(6);
      for (const ref of refs) expect(ids).toContain(ref);
    }
  });
});
