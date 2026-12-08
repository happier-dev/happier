import { describe, expect, it } from 'vitest';
import {
  DesignWorkV1Schema,
  editDesignWorkLayers,
  type DesignLayerTreeV1,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { exportDesignCode } from '../../artifacts/designExport.js';
import { duplicateDesignLayers } from './designLayerCommands.js';
import {
  addDesignGrading,
  designGradingOf,
  removeDesignGrading,
  setDesignGrading,
  DESIGN_NEUTRAL_LEVELS,
} from './designGrading.js';

/** A card with a photo (an HTML image layer) and an SVG blob inside an inline svg. */
function card(photoStyles: Record<string, string> = {}): DesignWorkV1 {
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
          roots: ['hero'],
          nodes: {
            hero: {
              kind: 'element',
              namespace: 'html',
              tag: 'div',
              attributes: { 'data-name': 'Hero' },
              styles: { display: 'flex' },
              children: ['photo', 'art'],
            },
            photo: {
              kind: 'element',
              namespace: 'html',
              tag: 'img',
              attributes: { alt: 'Team at the launch', 'data-name': 'Photo' },
              styles: photoStyles,
              children: [],
            },
            art: {
              kind: 'element',
              namespace: 'svg',
              tag: 'svg',
              attributes: { viewBox: '0 0 10 10' },
              styles: {},
              children: ['blob'],
            },
            blob: {
              kind: 'element',
              namespace: 'svg',
              tag: 'circle',
              attributes: {
                cx: '5',
                cy: '5',
                r: '4',
                fill: 'tomato',
                'data-name': 'Blob',
              },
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

const ids = () => {
  let n = 0;
  return () => `g${++n}`;
};
const apply = (
  work: DesignWorkV1,
  operations: Parameters<typeof editDesignWorkLayers>[2],
  revision = 2,
) => editDesignWorkLayers(work, 'card', operations, revision);
const treeOf = (work: DesignWorkV1) => work.frames.card!.layerTree;

describe('Color grading (one atomic layers/edit batch, exact inverse)', () => {
  it.each(['photo', 'blob', 'hero'])('duplicates the grade definition with %s and isolates edits and removal', selection => {
    const work = card();
    const sourceId = selection === 'blob' ? 'blob' : 'photo';
    const graded = apply(work, addDesignGrading(treeOf(work), sourceId, DESIGN_NEUTRAL_LEVELS, ids())!).work;
    const duplicate = duplicateDesignLayers(treeOf(graded), [selection]);
    expect(duplicate.ids).toHaveLength(1);
    const copied = apply(graded, duplicate.operations, 3).work;
    const tree = treeOf(copied);
    const copiedLayer = tree.nodes[duplicate.ids[0]!]!;
    const copyId = selection === 'hero' && copiedLayer.kind === 'element'
      ? copiedLayer.children.find(id => tree.nodes[id]?.kind === 'element' && tree.nodes[id].tag === 'img')!
      : duplicate.ids[0]!;
    expect(designGradingOf(tree, copyId)).toEqual(DESIGN_NEUTRAL_LEVELS);
    const edited = apply(copied, setDesignGrading(tree, copyId, { ...DESIGN_NEUTRAL_LEVELS, exposure: 1.5 })!, 4).work;
    expect(designGradingOf(treeOf(edited), sourceId)).toEqual(DESIGN_NEUTRAL_LEVELS);
    expect(designGradingOf(treeOf(edited), copyId)).toMatchObject({ exposure: 1.5 });
    const { code } = exportDesignCode('html-css', { frame: edited.frames.card!, viewport: { width: 100, height: 100 }, tokens: {} });
    const definitions = [...code.matchAll(/<filter id="([^"]+)"/gu)].map(match => match[1]);
    const references = [...code.matchAll(/filter:url\(#([^)]+)\)/gu)].map(match => match[1]);
    expect(new Set(definitions).size).toBe(2);
    expect(new Set(references)).toEqual(new Set(definitions));
    const removed = apply(edited, removeDesignGrading(treeOf(edited), copyId)!, 5).work;
    expect(designGradingOf(treeOf(removed), copyId)).toBeUndefined();
    expect(designGradingOf(treeOf(removed), sourceId)).toEqual(DESIGN_NEUTRAL_LEVELS);
  });

  it('adds a hidden svg filter beside an image layer, points the layer at it, and the sanitizer accepts every node', () => {
    const work = card({ filter: 'brightness(110%)' });
    const before = treeOf(work);
    const operations = addDesignGrading(
      before,
      'photo',
      DESIGN_NEUTRAL_LEVELS,
      ids(),
    )!;
    expect(operations).toBeDefined();
    const graded = apply(work, operations);
    // The stored Work re-parses through the Design sanitizer (SEC D16): fe primitives, url(#id), no href.
    expect(DesignWorkV1Schema.safeParse(graded.work).success).toBe(true);
    const tree = treeOf(graded.work);
    const hero = tree.nodes.hero as Extract<
      DesignLayerTreeV1['nodes'][string],
      { kind: 'element' }
    >;
    expect(hero.children.indexOf('photo')).toBe(
      hero.children.indexOf('g1') + 1,
    );
    const photo = tree.nodes.photo as typeof hero;
    expect(photo.styles.filter).toMatch(
      /^url\(#grade-[\w-]+\) brightness\(110%\)$/u,
    );
    expect(designGradingOf(tree, 'photo')).toMatchObject(DESIGN_NEUTRAL_LEVELS);
    expect(JSON.stringify(tree)).not.toMatch(/href|feImage/u);

    // Remove is the exact inverse, and so is the batch's own inverse (one Undo).
    const removed = apply(graded.work, removeDesignGrading(tree, 'photo')!, 3);
    expect(treeOf(removed.work)).toEqual(before);
    expect(treeOf(apply(graded.work, graded.inverse, 3).work)).toEqual(before);
  });

  it('edits Levels, Exposure, Tint and Opacity in place as set_attributes, and reads them back', () => {
    const work = card();
    const graded = apply(
      work,
      addDesignGrading(treeOf(work), 'photo', DESIGN_NEUTRAL_LEVELS, ids())!,
    ).work;
    const next = {
      kind: 'levels',
      black: 26,
      mid: 1.2,
      white: 229,
      exposure: 0.5,
      tint: -20,
      opacity: 75,
    } as const;
    const operations = setDesignGrading(treeOf(graded), 'photo', next, ids())!;
    expect(
      operations.every((operation) => operation.op === 'set_attributes'),
    ).toBe(true);
    const edited = treeOf(apply(graded, operations, 3).work);
    expect(designGradingOf(edited, 'photo')).toMatchObject(next);
    // The effect's opacity blends the graded pixels over the original.
    expect(JSON.stringify(edited)).toContain('"operator":"arithmetic"');
    expect(JSON.stringify(edited)).toContain('"k2":"0.75","k3":"0.25"');
  });

  it('switches to Duotone (two tones) and back to Levels in one batch each', () => {
    const work = card();
    const graded = apply(
      work,
      addDesignGrading(treeOf(work), 'photo', DESIGN_NEUTRAL_LEVELS, ids())!,
    ).work;
    const make = ids();
    const duotone = {
      kind: 'duotone',
      shadows: '#1e3a5f',
      highlights: '#f3b48f',
      opacity: 100,
    } as const;
    const toned = apply(
      graded,
      setDesignGrading(treeOf(graded), 'photo', duotone, () => `d-${make()}`)!,
      3,
    ).work;
    expect(DesignWorkV1Schema.safeParse(toned).success).toBe(true);
    expect(designGradingOf(treeOf(toned), 'photo')).toMatchObject(duotone);
    const back = apply(
      toned,
      setDesignGrading(
        treeOf(toned),
        'photo',
        DESIGN_NEUTRAL_LEVELS,
        () => `l-${make()}`,
      )!,
      4,
    ).work;
    expect(designGradingOf(treeOf(back), 'photo')).toMatchObject(
      DESIGN_NEUTRAL_LEVELS,
    );
  });

  it('grades an SVG layer through a <defs> sibling inside its own svg', () => {
    const work = card();
    const graded = apply(
      work,
      addDesignGrading(treeOf(work), 'blob', DESIGN_NEUTRAL_LEVELS, ids())!,
    ).work;
    const tree = treeOf(graded);
    const art = tree.nodes.art as Extract<
      DesignLayerTreeV1['nodes'][string],
      { kind: 'element' }
    >;
    expect(art.children).toEqual(['g1', 'blob']);
    expect(tree.nodes.g1).toMatchObject({ tag: 'defs' });
    expect(designGradingOf(tree, 'blob')).toBeDefined();
  });

  it('two copies of a graded layer each resolve to their own filter in HTML, React and Tailwind exports', () => {
    const work = card();
    const graded = treeOf(
      apply(
        work,
        addDesignGrading(treeOf(work), 'photo', DESIGN_NEUTRAL_LEVELS, ids())!,
      ).work,
    );
    // A pasted copy of the hero keeps the authored filter id, as Duplicate and block inserts do.
    const copy = Object.fromEntries(
      Object.entries(graded.nodes).map(([id, node]) => [
        `${id}-2`,
        node.kind === 'element'
          ? { ...node, children: node.children.map((child) => `${child}-2`) }
          : node,
      ]),
    );
    const frame = {
      ...work.frames.card!,
      layerTree: {
        roots: ['hero', 'hero-2'],
        nodes: { ...graded.nodes, ...copy },
      },
    };
    for (const format of [
      'html-css',
      'react-tailwind',
      'react-inline',
    ] as const) {
      const { code } = exportDesignCode(format, {
        frame,
        viewport: { width: 400, height: 300 },
        tokens: {},
      });
      const filters = [...code.matchAll(/<filter[^>]*\sid=\{?"([^"]+)"/gu)].map(
        (match) => match[1],
      );
      const references = [
        ...code.matchAll(/url\((?:&quot;|\\"|")?#(grade-[\w-]+|sc-[\w-]+)/gu),
      ].map((match) => match[1]);
      expect(new Set(filters).size, format).toBe(2);
      expect(references, format).toEqual(filters);
    }
  });
});
