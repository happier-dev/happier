import { describe, expect, it } from 'vitest';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { createDesignMixFixture } from '../../../testkit/designMixFixture.js';
import { DesignProposalDiscussionReceiptSchema } from '../../actions/designProposalContracts.js';
import { DesignLayerEditBatchV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../../artifacts/designWorkV1.js';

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

    it.each([['f2', 'f3'], ['f3', 'f2']] as const)('mixes both plan cards from %s and %s into the header variant', async (first, second) => {
        const { designMixApplyInput } = await import('./designNavigation.js');
        const hero = createPricingHeroResult();
        const fixture = await createDesignMixFixture({ team: true });
        try {
            const artifactId = 'destination';
            fixture.rows.set(artifactId, hero);
            const pinned = { ref: { serverId: 'home', artifactId }, revision: fixture.revisions.get(artifactId)! };
            const header = designMixPart(hero, 'f1', layerIdByName(hero, 'f1', 'Header'), 1);
            const cards = [first, second].map((id, index) => designMixPart(hero, id, layerIdByName(hero, id, 'PlanCard'), index + 2));
            const input = designMixApplyInput(hero, pinned, [header, ...cards], '');
            expect(input?.destination.frameId).toBe('f1');
            const proposal = await fixture.invoke(DESIGN_ACTION_IDS.mixApply, { ...input, proposal: { localId: 'mix-preview' } });
            if (typeof proposal !== 'object' || proposal === null || !('result' in proposal)) throw new Error('Expected a Mix proposal receipt');
            const receipt = DesignProposalDiscussionReceiptSchema.parse(proposal.result);
            if (!('firstMessage' in receipt) || receipt.firstMessage.content?.kind !== 'canvas_edit_proposal') throw new Error('Expected a Mix proposal');
            const { target, operations } = receipt.firstMessage.content.proposal;
            const preview = editDesignWorkLayers(hero, target.frameId, DesignLayerEditBatchV1Schema.parse(operations), target.frameRevision + 1).work;
            const result = await fixture.invoke(DESIGN_ACTION_IDS.mixApply, input);
            expect(result).toMatchObject({ kind: 'applied', mappings: cards.map(card => ({ nodeId: card.layerId })) });
            const tree = fixture.rows.get(artifactId)!.frames.f1!.layerTree;
            expect(Object.values(tree.nodes).filter(node => node.kind === 'element' && node.attributes['data-component'] === 'PlanCard')).toHaveLength(2);
            expect(tree.nodes[header.layerId]).toBeDefined();
            expect(preview.frames.f1!.layerTree).toEqual(tree);
        } finally { await fixture.dispose(); }
    });

    it.each([false, true])('inserts a part when the first container with the same key is protected (second container picked: %s)', async pickSecond => {
        const { designMixApplyInput } = await import('./designNavigation.js');
        const hero = createPricingHeroResult();
        const destination = importDesignHtml('<header>Pricing</header><section data-component="tier"><h2>First title</h2></section><section data-component="tier"><h2>Second title</h2></section>');
        const source = importDesignHtml('<section data-component="tier"><h2>Alternate title</h2></section>');
        hero.frames.f1!.layerTree = destination;
        hero.frames.f2!.layerTree = source;
        const [headerId, firstTierId, secondTierId] = destination.roots;
        const firstTier = destination.nodes[firstTierId!];
        if (firstTier?.kind !== 'element') throw new Error('Expected the first tier container');
        const firstTitleId = firstTier.children[0]!;
        const fixture = await createDesignMixFixture({ team: true });
        try {
            const artifactId = 'destination';
            fixture.rows.set(artifactId, hero);
            const pinned = { ref: { serverId: 'home', artifactId }, revision: fixture.revisions.get(artifactId)! };
            const input = designMixApplyInput(hero, pinned, [
                designMixPart(hero, 'f1', firstTitleId, 1),
                designMixPart(hero, 'f1', (pickSecond ? secondTierId : headerId)!, 1),
                designMixPart(hero, 'f2', source.roots[0]!, 2),
            ], '');
            expect(await fixture.invoke(DESIGN_ACTION_IDS.mixApply, input)).toMatchObject({ kind: 'applied' });
            const saved = fixture.rows.get(artifactId)!.frames.f1!.layerTree;
            expect(saved.nodes[firstTitleId]).toEqual(destination.nodes[firstTitleId]);
            expect(saved.nodes[secondTierId!]).toEqual(destination.nodes[secondTierId!]);
            expect(saved.roots).toEqual([...destination.roots, expect.any(String)]);
        } finally { await fixture.dispose(); }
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
