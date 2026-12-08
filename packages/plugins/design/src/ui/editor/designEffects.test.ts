import { describe, expect, it } from 'vitest';
import {
  DesignWorkV1Schema,
  editDesignWorkLayers,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import {
  addDesignProgressiveBlur,
  designMaskFadeOf,
  designMaskFadePatch,
  designColorAlpha,
  designEffectStyleProperties,
  designGradientTextPatch,
  designProgressiveBlurOf,
  parseDesignFilter,
  parseDesignShadows,
  removeDesignProgressiveBlur,
  serializeDesignFilter,
  serializeDesignShadows,
  setDesignFilterAmount,
  setDesignProgressiveBlur,
  withDesignColorAlpha,
} from './designEffects.js';

function card(): DesignWorkV1 {
  return DesignWorkV1Schema.parse({
    v: 1,
    kind: 'design_work.v1',
    roots: ['f'],
    nodes: { f: { kind: 'frame', title: 'Card', children: [] } },
    frames: {
      f: {
        frameId: 'f',
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: {
          roots: ['card'],
          nodes: {
            card: {
              kind: 'element',
              namespace: 'html',
              tag: 'div',
              attributes: {},
              styles: { background: '#1e3a5f' },
              children: ['title'],
            },
            title: {
              kind: 'element',
              namespace: 'html',
              tag: 'h2',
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

describe('effects model', () => {
  it('retains the additional stops in an authored fade when its direction changes', () => {
    const css = 'linear-gradient(180deg, #000 0%, color-mix(in srgb, #000, transparent 30%) 30%, transparent 100%)';
    const fade = designMaskFadeOf({ 'mask-image': css });
    expect(fade).toMatchObject({ angle: 180, from: 0, to: 100 });
    const patch = designMaskFadePatch({ ...fade!, angle: 55 });
    expect(patch['mask-image']).toBe(css.replace('180deg', '55deg'));
    expect(patch['-webkit-mask-image']).toBe(patch['mask-image']);
  });

  it('reopens glass and layer blur distinctly on an empty layer', () => {
    const work = card();
    const added = editDesignWorkLayers(work, 'f', addDesignProgressiveBlur(
      work.frames.f!.layerTree, 'title', {},
      { mode: 'glass', amount: 24, fade: { angle: 165, from: 10, to: 90 } },
      () => 'band',
    )!, 2).work;
    const reopened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(added)));
    const tree = reopened.frames.f!.layerTree;
    const glass = designProgressiveBlurOf(tree, 'title');
    expect(glass?.mode).toBe('glass');
    const layer = editDesignWorkLayers(reopened, 'f', setDesignProgressiveBlur(tree, 'title', { ...glass!, mode: 'layer' })!, 3).work;
    expect(designProgressiveBlurOf(layer.frames.f!.layerTree, 'title')?.mode).toBe('layer');
  });

  it('round-trips a stacked shadow list as written and refuses what it cannot read', () => {
    const written =
      '0 28px 48px -14px rgba(28, 27, 24, 0.45), inset 0 1px 0 var(--sc-shadow-ink)';
    expect(serializeDesignShadows(parseDesignShadows(written)!)).toBe(written);
    expect(parseDesignShadows('var(--sc-elevation)')).toBeUndefined();
  });

  it('an rgba() colour edits as its colour and opacity, and writes back as rgba()', () => {
    expect(designColorAlpha('rgba(28, 27, 24, 0.45)')).toEqual({ color: '#1c1b18', alpha: 45 });
    expect(withDesignColorAlpha('#1c1b18', 45)).toBe('rgba(28, 27, 24, 0.45)');
    expect(withDesignColorAlpha('#1c1b18', 100)).toBe('#1c1b18');
    expect(withDesignColorAlpha('var(--sc-ink)', 30)).toBe('color-mix(in srgb, var(--sc-ink) 30%, transparent)');
    expect(designColorAlpha('color-mix(in srgb, var(--sc-ink) 30%, transparent)')).toEqual({ color: 'var(--sc-ink)', alpha: 30 });
  });

  it('names the properties its controls show, leaving values they cannot show to Other styles', () => {
    expect([
      ...designEffectStyleProperties({
        rotate: '-4deg',
        filter: 'url(#grade-a) brightness(120%)',
        'backdrop-filter': 'blur(18px)',
        'mix-blend-mode': 'multiply',
        'clip-path': 'inset(8%)',
        'text-shadow': '0 3px 10px #000',
        '-webkit-text-stroke': '1px #000',
        scale: '-1 1',
      }),
    ].sort()).toEqual([
      '-webkit-text-stroke',
      'backdrop-filter',
      'box-shadow',
      'clip-path',
      'filter',
      'mix-blend-mode',
      'rotate',
      'scale',
      'text-shadow',
    ]);
    expect([
      ...designEffectStyleProperties({
        rotate: '0.25turn',
        'backdrop-filter': 'blur(18px) saturate(140%)',
        'clip-path': 'polygon(0 0, 100% 0, 50% 100%)',
        scale: '1.4',
      }),
    ]).toEqual(['box-shadow', 'filter']);
  });

  it('keeps grading first and drop shadows last when an adjustment changes', () => {
    const parts = parseDesignFilter(
      'url(#grade-a) drop-shadow(0 4px 8px #000)',
    )!;
    expect(
      serializeDesignFilter(setDesignFilterAmount(parts, 'brightness', 120)),
    ).toBe('url(#grade-a) brightness(120%) drop-shadow(0 4px 8px #000)');
    expect(
      serializeDesignFilter(
        setDesignFilterAmount(
          parseDesignFilter('brightness(1.2)')!,
          'brightness',
          100,
        ),
      ),
    ).toBeNull();
  });

  it('gradient text back to solid paints with the gradient’s first colour', () => {
    const styles = {
      'background-image': 'linear-gradient(100deg, #ffffff 0%, #f3b48f 100%)',
      'background-clip': 'text',
      color: 'transparent',
    };
    expect(designGradientTextPatch(styles, null)).toEqual({
      'background-image': null,
      'background-clip': null,
      '-webkit-background-clip': null,
      color: '#ffffff',
    });
  });

  it('progressive blur is one band: Background glass puts it under the content, Layer blur over it, removal deletes it', () => {
    const work = card();
    const tree = work.frames.f!.layerTree;
    const added = editDesignWorkLayers(
      work,
      'f',
      addDesignProgressiveBlur(
        tree,
        'card',
        {},
        { mode: 'glass', amount: 24, fade: { angle: 165, from: 10, to: 90 } },
        () => 'band',
      )!,
      2,
    );
    const glass = added.work.frames.f!.layerTree;
    expect(designProgressiveBlurOf(glass, 'card')).toEqual({
      bandId: 'band',
      mode: 'glass',
      amount: 24,
      fade: { angle: 165, from: 10, to: 90 },
    });
    expect(glass.nodes.band).toMatchObject({
      styles: {
        'mask-image': 'linear-gradient(165deg, transparent 10%, #000 90%)',
        'backdrop-filter': 'blur(24px)',
      },
    });
    const layer = editDesignWorkLayers(
      added.work,
      'f',
      setDesignProgressiveBlur(glass, 'card', {
        mode: 'layer',
        amount: 30,
        fade: { angle: 165, from: 10, to: 90 },
      })!,
      3,
    ).work;
    expect(
      designProgressiveBlurOf(layer.frames.f!.layerTree, 'card'),
    ).toMatchObject({ mode: 'layer', amount: 30 });
    const removed = editDesignWorkLayers(
      added.work,
      'f',
      removeDesignProgressiveBlur(glass, 'card')!,
      3,
    ).work;
    expect(removed.frames.f!.layerTree.nodes.card).toMatchObject({
      children: ['title'],
      styles: { position: 'relative' },
    });
    expect(
      editDesignWorkLayers(added.work, 'f', added.inverse, 3).work.frames.f!
        .layerTree,
    ).toEqual(tree);
  });
});
