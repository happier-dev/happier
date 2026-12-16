import { describe, expect, it } from 'vitest';

import { editLayers } from '../../artifacts/designWorkV1.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import { addDesignGrading, DESIGN_NEUTRAL_LEVELS } from './designGrading.js';
import {
  designAddViewportSlots,
  designFramePlacements,
  designLayerFacts,
  designLayerPath,
  designLayerRows,
  designOtherStyles,
  designPages,
  designSelectionColors,
  designTokenLabel,
  designColorLabel,
  designDefaultModeId,
  designNextViewports,
  designWorkWithEffectiveViewports,
} from './designWorkProjection.js';

describe('Design work projection', () => {
  it('keeps the active Work for an inherited breakpoint update that leaves its explicit viewports unchanged', () => {
    const work = createPricingWork();
    expect(designWorkWithEffectiveViewports(work, { breakpoints: [640, 960], personalBreakpoints: [] })).toBe(work);
    const projected = designWorkWithEffectiveViewports(work, { breakpoints: [640, 960], personalBreakpoints: [640] });
    expect(projected.viewports.map((viewport) => viewport.width)).toEqual([...work.viewports.map((viewport) => viewport.width), 640]);
  });

  it('labels a colour as hex with its opacity, uppercased, and leaves other values alone', () => {
    expect(designColorLabel('rgba(30, 43, 37, 0.10)')).toBe('#1E2B25 · 10%');
    expect(designColorLabel('rgb(45, 74, 62)')).toBe('#2D4A3E');
    expect(designColorLabel('#2d4a3e')).toBe('#2D4A3E');
    expect(designColorLabel('oklch(0.6 0.1 150)')).toBe('oklch(0.6 0.1 150)');
  });

  it('opens on the mode that matches the app appearance when the work has one', () => {
    const work = createPricingWork();
    const dark = work.themeModes.find((mode) => mode.kind === 'dark')!;
    expect(designDefaultModeId(work, 'dark')).toBe(dark.id);
    expect(designDefaultModeId(work, 'light')).toBe(work.themeModes.find((mode) => mode.kind === 'light')!.id);
    expect(designDefaultModeId({ ...work, themeModes: work.themeModes.filter((mode) => mode.kind !== 'dark') }, 'dark'))
      .toBe(work.themeModes.find((mode) => mode.kind !== 'dark')!.id);
  });

  it('adds the next common width as a viewport, keeping the widths the work is drawn at today', () => {
    const work = createPricingWork();
    const drawn = designFramePlacements(work, 'pricing').filter((p) => p.frameId === 'pricing-page').map((p) => p.viewport.width);
    const next = designNextViewports(work);
    expect(next.map((viewport) => viewport.width)).toEqual([...drawn, 768]);
    expect(next.at(-1)).toMatchObject({ name: 'Tablet', height: 1024 });
    expect(designNextViewports({ ...work, viewports: next }).at(-1)?.width).toBe(1024);
  });

  it('lists pages with their frame counts and places linked viewports side by side before the independent scene', () => {
    const work = createPricingWork();
    expect(
      designPages(work).map(({ title, frameCount }) => [title, frameCount]),
    ).toEqual([
      ['Pricing', 2],
      ['Onboarding', 2],
      ['Components', 0],
    ]);
    const placements = designFramePlacements(work, 'pricing');
    expect(
      placements.map(({ key, linked, primary, x }) => ({
        key,
        linked,
        primary,
        x,
      })),
    ).toEqual([
      { key: 'pricing-page:desktop', linked: true, primary: true, x: 0 },
      { key: 'pricing-page:mobile', linked: true, primary: false, x: 1480 },
      { key: 'checkout:mobile', linked: false, primary: true, x: 2330 },
    ]);
    // The Add viewport slot sits between the linked group and the next scene, overlapping neither.
    expect(designAddViewportSlots(placements)).toEqual([
      { frameId: 'pricing-page', x: 1910, y: 0, width: 300, height: 340 },
    ]);
  });

  it('leaves a hidden effect-definitions holder (Color grading) out of the Layers rows', () => {
    const work = createPricingWork();
    const frame = work.frames['pricing-page']!;
    const hero = layerIdByName(work, 'pricing-page', 'Hero');
    const graded = editLayers(
      frame,
      addDesignGrading(frame.layerTree, hero, DESIGN_NEUTRAL_LEVELS, (() => { let n = 0; return () => `g${++n}`; })())!,
      frame.frameRevision + 1,
    ).frame;
    expect(designLayerRows(graded, new Set()).map((row) => row.name)).toEqual([
      'Nav',
      'Hero',
      'Tiers',
    ]);
  });

  it('draws Layers rows in tree order with names, glyphs and only the expanded subtrees', () => {
    const work = createPricingWork();
    const frame = work.frames['pricing-page']!;
    const hero = layerIdByName(work, 'pricing-page', 'Hero');
    const tiers = layerIdByName(work, 'pricing-page', 'Tiers');
    const collapsed = designLayerRows(frame, new Set());
    expect(
      collapsed.map((row) => [row.name, row.glyph, row.expandable]),
    ).toEqual([
      ['Nav', 'component', true],
      ['Hero', 'autoV', true],
      ['Tiers', 'autoH', true],
    ]);
    const open = designLayerRows(frame, new Set([hero, tiers]));
    expect(open.map((row) => `${'  '.repeat(row.depth)}${row.name}`)).toEqual([
      'Nav',
      'Hero',
      '  Headline',
      '  Subhead',
      '  Billing toggle',
      'Tiers',
      '  Free card',
      '  Pro card',
      '  Team card',
    ]);
    expect(open.find((row) => row.name === 'Headline')?.glyph).toBe('text');
    const team = layerIdByName(work, 'pricing-page', 'Team card');
    const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
    expect(designLayerPath(frame, cta)).toEqual([tiers, team, cta]);
  });

  it('heads the Inspector with what a layer is and where it sits, never its tag or child count', () => {
    const work = createPricingWork();
    const frame = work.frames['pricing-page']!;
    const facts = (name: string) => designLayerFacts(frame, layerIdByName(work, 'pricing-page', name), 'Pricing');
    expect(facts('Headline')).toEqual({ glyph: 'text', text: 'Text · in Hero' });
    expect(facts('Hero')).toEqual({ glyph: 'autoV', text: 'Frame · vertical auto layout' });
    expect(facts('Tiers')?.text).toBe('Frame · horizontal auto layout');
    expect(facts('Nav')).toEqual({ glyph: 'component', text: 'Component · Pricing' });
    expect(facts('Description')?.text).toBe('Text · in Team card');
  });

  it('collects the selection colours by token, puts raw colours last for Make token, and keeps agent CSS visible', () => {
    const work = createPricingWork();
    const frameId = 'pricing-page';
    const team = layerIdByName(work, frameId, 'Team card');
    const { frame } = editLayers(
      work.frames[frameId]!,
      [
        {
          op: 'set_styles',
          nodeId: team,
          styles: {
            'background-color': 'var(--sc-card)',
            'border-color': '#3B5B4E',
            filter: 'blur(12px)',
            transform: 'translate(0px, 4px)',
          },
        },
      ],
      2,
    );
    const colors = designSelectionColors(frame, team);
    expect(colors.at(-1)).toEqual({ value: '#3B5B4E', token: null, uses: 1 });
    expect(colors[0]?.token).toBe('--sc-card');
    expect(designTokenLabel('--sc-primary-foreground')).toBe(
      '--primary-foreground',
    );
    expect(designOtherStyles(frame, team)).toEqual(
      expect.arrayContaining([
        { property: 'transform', value: 'translate(0px, 4px)' },
      ]),
    );
    expect(
      designOtherStyles(frame, team).map(({ property }) => property),
    ).not.toContain('display');
  });
});
