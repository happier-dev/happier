import { describe, expect, it } from 'vitest';
import { DesignWorkV1Schema } from '../../artifacts/designWorkV1.js';

import {
  createCheckoutFlowResult,
  createPricingHeroResult,
} from '../../testkit/designResults.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import {
  designFoldCrumbs,
  designFrameForLevel,
  designLevelNav,
  designMixCounts,
  designMixPart,
  designPanelCardDensity,
  toggleDesignMixPart,
} from './designNavigation.js';

describe('Design result navigation', () => {
  it('draws no bar for a single screen, one row for one axis, crumbs for two or more', () => {
    const single = createPricingHeroResult();
    const { v2: _v2, v3: _v3, f2: _f2, f3: _f3, ...nodes } = single.nodes;
    const { f2: _frame2, f3: _frame3, ...frames } = single.frames;
    const oneVariant = DesignWorkV1Schema.parse({ ...single, nodes: { ...nodes, hero: { ...single.nodes.hero!, children: ['v1'] } }, frames });
    expect(designLevelNav(oneVariant, 'f1').shape).toBe('none');
    expect(designLevelNav(createPricingWork(), 'checkout').shape).toBe('row');

    const hero = designLevelNav(createPricingHeroResult(), 'f2');
    expect(hero.shape).toBe('row');
    expect(
      hero.variants.map((variant) => `#${variant.index} ${variant.title}`),
    ).toEqual(['#1 Centered', '#2 Split', '#3 Bold band']);
    expect(hero.variantId).toBe('v2');

    const checkout = createCheckoutFlowResult();
    const declined = 'payment-error-card-declined-v1-frame';
    const nav = designLevelNav(checkout, declined);
    expect(nav.shape).toBe('crumbs');
    expect(nav.levels.map((level) => level.title)).toEqual([
      'Checkout',
      'Payment',
      'Error',
      'Card declined',
    ]);
    const state = nav.levels[2]!;
    expect(state.label).toBe('State');
    expect(state.options.map((option) => [option.title, option.cases])).toEqual(
      [
        ['Default', 0],
        ['Filled', 0],
        ['Processing', 0],
        ['Error', 4],
        ['3-D Secure', 2],
        ['Success', 0],
      ],
    );
    expect(nav.variants.map((variant) => variant.title)).toEqual([
      'Single column',
      'Summary',
    ]);
    expect(nav.position).toEqual({ index: 5, total: 13 });
  });

  it('keeps the variant position when stepping to another level, and folds outer crumbs first', () => {
    const checkout = createCheckoutFlowResult();
    const nav = designLevelNav(
      checkout,
      'payment-error-card-declined-v2-frame',
    );
    expect(designFrameForLevel(checkout, 'payment-secure', nav)).toBe(
      'payment-secure-challenge-v2-frame',
    );
    expect(designFrameForLevel(checkout, 'payment-success', nav)).toBe(
      'payment-success-v2-frame',
    );
    const { folded, visible } = designFoldCrumbs(nav.levels, 2);
    expect(folded.map((level) => level.title)).toEqual(['Checkout', 'Payment']);
    expect(visible.map((level) => level.title)).toEqual([
      'Error',
      'Card declined',
    ]);
    expect(designFoldCrumbs(nav.levels, 8).folded).toEqual([]);
  });

  it('picks Mix parts by variant and component name, toggles them, and counts per variant', () => {
    const hero = createPricingHeroResult();
    const header = designMixPart(
      hero,
      'f1',
      layerIdByName(hero, 'f1', 'Header'),
      1,
    );
    const plan = designMixPart(
      hero,
      'f2',
      layerIdByName(hero, 'f2', 'PlanCard · Team'),
      2,
    );
    expect([header.label, plan.label]).toEqual([
      '#1 · Header',
      '#2 · PlanCard · Team',
    ]);
    const card = designMixPart(
      hero,
      'f2',
      layerIdByName(hero, 'f2', 'PlanCard'),
      2,
    );
    expect(card.label).toBe('#2 · PlanCard');
    let parts = toggleDesignMixPart(toggleDesignMixPart([], header), card);
    expect(parts.map((part) => part.label)).toEqual([
      '#1 · Header',
      '#2 · PlanCard',
    ]);
    expect([...designMixCounts(parts)]).toEqual([
      [1, 1],
      [2, 1],
    ]);
    parts = toggleDesignMixPart(parts, header);
    expect(parts.map((part) => part.label)).toEqual(['#2 · PlanCard']);
  });

  it('shows the newest result as the hero and settles older or in-Details results into the strip', () => {
    expect(designPanelCardDensity({ newest: true, inDetails: false })).toBe(
      'B',
    );
    expect(designPanelCardDensity({ newest: true, inDetails: true })).toBe('A');
    expect(designPanelCardDensity({ newest: false, inDetails: false })).toBe(
      'A',
    );
  });
});

describe('Targeted Mix as mix/apply input', () => {
    it('passes exact source refs for overlapping frame IDs across Artifacts and includes the destination Team thread', async () => {
        const { designMixApplyInput } = await import('./designNavigation.js');
        const destination = createPricingHeroResult();
        const source = createPricingHeroResult();
        const pinned = { ref: { serverId: 'home', artifactId: 'destination' }, revision: { headerVersion: 1, bodyVersion: 3 } };
        const historical = { ref: { serverId: 'home', artifactId: 'variant' }, revision: { headerVersion: 2, bodyVersion: 7 } };
        const header = designMixPart(destination, 'f1', layerIdByName(destination, 'f1', 'Header'), 1, pinned);
        const plan = designMixPart(source, 'f1', layerIdByName(source, 'f1', 'PlanCard'), 2, historical);
        const proposal = { parentMessageRef: { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId: 'team-thread' }, messageId: 'root-comment' }, localId: 'mix-once' };
        const result = designMixApplyInput(destination, pinned, [header, plan], 'Keep the alternate plan', { proposal });
        expect(result).toEqual({
            destination: { ...pinned, frameId: 'f1', frameRevision: 1 },
            variants: [{ ...historical, frameId: 'f1', frameRevision: 1, selections: [
                { nodeId: plan.layerId, target: { kind: 'replace', nodeId: layerIdByName(destination, 'f1', 'PlanCard') } },
            ] }],
            instruction: 'Keep the alternate plan',
            proposal,
        });
        expect(toggleDesignMixPart([plan], designMixPart(destination, 'f1', plan.layerId, 1, pinned))).toHaveLength(2);
    });

    it('keeps the variant with most parts as destination and replaces its matching component with the other part', async () => {
        const { designMixApplyInput } = await import('./designNavigation.js');
        const hero = createPricingHeroResult();
        const pinned = { ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 3 } };
        const header = designMixPart(hero, 'f1', layerIdByName(hero, 'f1', 'Header'), 1);
        const lede = designMixPart(hero, 'f1', layerIdByName(hero, 'f1', 'Lede'), 1);
        const plans = designMixPart(hero, 'f2', layerIdByName(hero, 'f2', 'PlanCard'), 2);
        expect(designMixApplyInput(hero, pinned, [], '')).toBeNull();
        expect(designMixApplyInput(hero, pinned, [header], '')).toBeNull();
        const input = designMixApplyInput(hero, pinned, [header, plans, lede], '  Keep the header from #1 ');
        expect(input).toEqual({
            destination: { ...pinned, frameId: 'f1', frameRevision: 1 },
            variants: [{ ...pinned, frameId: 'f2', frameRevision: 1, selections: [{ nodeId: plans.layerId, target: { kind: 'replace', nodeId: layerIdByName(hero, 'f1', 'PlanCard') } }] }],
            instruction: 'Keep the header from #1',
        });
    });
});
