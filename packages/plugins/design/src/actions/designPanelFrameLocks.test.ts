import { expect, it, onTestFinished } from 'vitest';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { inlineDesignCascade } from '../artifacts/designCode.js';
import { DesignProposalDiscussionReceiptSchema } from './designProposalContracts.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';

it.each([true, false])('checks nested locks when Keep improving reorders sibling branches (%s)', async swap => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const source = pinned('destination');
    const selection = { ref: source.ref, revision: source.revision, frameId, rounds: 1 };
    const head = work('Original copy', source);
    const tree = head.frames[frameId]!.layerTree;
    const card = tree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card element');
    card.attributes['data-design-lock'] = 'full';
    tree.nodes.intro = { kind: 'element', namespace: 'html', tag: 'main', children: ['card'], attributes: {}, styles: {} };
    tree.nodes.closing = { kind: 'element', namespace: 'html', tag: 'aside', children: ['footer'], attributes: {}, styles: {} };
    tree.nodes.footer = { kind: 'element', namespace: 'html', tag: 'footer', children: [], attributes: { 'data-design-lock': 'content' }, styles: {} };
    tree.roots = ['intro', 'closing'];
    home.advance(source.ref.artifactId, head);
    const saveRevision = home.revisions.get(source.ref.artifactId)!;
    const id = designRepoMarkup.layerIdAttribute;
    const intro = `<main ${id}="intro"><section ${id}="card" data-design-lock="full" style="font-size:20px"><!--${designRepoMarkup.repoTextPrefix}"copy"-->Original copy</section></main>`;
    const closing = `<aside ${id}="closing"><footer ${id}="footer" data-design-lock="content"></footer></aside>`;
    const html = `<div ${designRepoMarkup.repoFrameAttribute}="">${swap ? closing : intro}<p>New help</p>${swap ? intro : closing}</div>`;
    const best = { ref: source.ref, revision: source.revision, scene: work('Original copy', source) };
    const prepared = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source: selection, best, draft: { html, title: 'Reviewed layout', hypothesis: 'Add help beside the header.' },
    }) as { draft: ReturnType<typeof work> };
    const saved = home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source: selection, bestRef: best.ref, bestRevision: best.revision, saveRevision, draft: prepared.draft, title: 'Reviewed layout',
        decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Easier to scan.', notes: [] } },
    });
    if (swap) {
        await expect(saved).rejects.toMatchObject({ code: 'design_layer_locked', details: { nodeId: 'footer' } });
        expect(home.revisions.get(source.ref.artifactId)).toEqual(saveRevision);
        expect(home.rows.get(source.ref.artifactId)).toEqual(head);
    } else {
        await expect(saved).resolves.toMatchObject({ best: { ref: source.ref } });
    }
});

it.each(['remove', 'change-copy', 'change-style', 'reorder-full', 'reorder-content', 'keep-order', 'keep', 'edit-content'] as const)(
    'checks the current Work lock when Keep improving would %s', async change => {
        const home = await createDesignMixFixture();
        onTestFinished(home.dispose);
        const source = pinned('destination');
        const selection = { ref: source.ref, revision: source.revision, frameId, rounds: 1 };
        const head = work('Original copy', source);
        const layer = head.frames[frameId]!.layerTree.nodes.card!;
        if (layer.kind !== 'element') throw new Error('Expected the header element');
        const reorder = change === 'reorder-full' || change === 'reorder-content';
        layer.attributes['data-design-lock'] = change === 'edit-content' || change === 'change-style' || change === 'reorder-content' ? 'content' : 'full';
        if (reorder || change === 'keep-order') layer.styles = { margin: '0', 'margin-top': '8px' };
        home.advance(source.ref.artifactId, head);
        const saveRevision = home.revisions.get(source.ref.artifactId)!;
        const id = designRepoMarkup.layerIdAttribute;
        const copyId = '<!--' + designRepoMarkup.repoTextPrefix + '"copy"-->';
        const styles = reorder ? 'margin-top:8px;margin:0'
            : change === 'keep-order' ? 'margin:0;margin-top:8px'
            : change === 'change-style' ? 'font-size:24px' : 'font-size:20px';
        const html = change === 'remove' ? '<article>Wholly replaced</article>'
            : `<section ${id}="card" data-design-lock="${layer.attributes['data-design-lock']}" style="${styles}">${copyId}${change === 'change-copy' || change === 'edit-content' ? 'Shorter copy' : 'Original copy'}</section><footer>Added help</footer>`;
        const best = { ref: source.ref, revision: source.revision, scene: work('Original copy', source) };
        const prepared = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
            source: selection, best, draft: { html: `<div ${designRepoMarkup.repoFrameAttribute}="">${html}</div>`, title: 'Reviewed layout', hypothesis: 'Add help beside the header.' },
        }) as { draft: ReturnType<typeof work> };
        const saved = home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
            source: selection, bestRef: best.ref, bestRevision: best.revision, saveRevision, draft: prepared.draft, title: 'Reviewed layout',
            decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Easier to scan.', notes: [] } },
        });
        if (change === 'keep' || change === 'keep-order' || change === 'edit-content') {
            await expect(saved).resolves.toMatchObject({ best: { ref: source.ref } });
            const written = home.rows.get(source.ref.artifactId)!.frames[frameId]!.layerTree.nodes;
            expect(written.card).toMatchObject({ attributes: { 'data-design-lock': layer.attributes['data-design-lock'] } });
            expect(written.copy).toMatchObject({ text: change === 'edit-content' ? 'Shorter copy' : 'Original copy' });
        } else {
            await expect(saved).rejects.toMatchObject({ code: 'design_layer_locked', details: { nodeId: expect.any(String) } });
            expect(home.revisions.get(source.ref.artifactId)).toEqual(saveRevision);
            expect(home.rows.get(source.ref.artifactId)).toEqual(head);
        }
    },
);

it.each(['full', 'content'] as const)('keeps local CSS on a %s lock without restyling the draft', async lock => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const source = pinned('destination');
    const head = work('Original copy', source);
    const frame = head.frames[frameId]!;
    const card = frame.layerTree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card element');
    card.attributes['data-design-lock'] = lock;
    card.attributes.class = 'brand';
    frame.stylesheet = '.brand { padding: 41px; color: var(--sc-brand) } footer, section { margin: 8px } footer { color: red }';
    home.advance(source.ref.artifactId, head);
    const revision = home.revisions.get(source.ref.artifactId)!;
    const selection = { ref: source.ref, revision, frameId, rounds: 1 };
    const id = designRepoMarkup.layerIdAttribute;
    const html = `<div ${designRepoMarkup.repoFrameAttribute}=""><section ${id}="card" class="brand" data-design-lock="${lock}" style="font-size:20px"><!--${designRepoMarkup.repoTextPrefix}"copy"-->Original copy</section><footer ${id}="new-footer" class="brand">New help</footer></div>`;
    const prepared = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source: selection, best: { ref: source.ref, revision, scene: head },
        draft: { html, title: 'Reviewed layout', hypothesis: 'Add help beside the header.' },
    }) as { draft: ReturnType<typeof work> };
    const check = (scene: typeof head) => {
        const styles = inlineDesignCascade(scene.frames[frameId]!);
        expect(styles.get('card')).toMatchObject({ padding: '41px', color: 'var(--sc-brand)', margin: '8px' });
        expect(styles.get('new-footer')).toEqual({});
    };
    check(prepared.draft);
    await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source: selection, bestRef: source.ref, bestRevision: revision, saveRevision: revision, draft: prepared.draft, title: 'Reviewed layout',
        decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Easier to scan.', notes: [] } },
    });
    check(home.rows.get(source.ref.artifactId)!);
});

it.each(['direct', 'proposal'] as const)('keeps CSS on the originally protected layer after a %s lock edit', async route => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref } = pinned('destination');
    const head = work('Original');
    const frame = head.frames[frameId]!;
    const card = frame.layerTree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card');
    card.attributes['data-design-lock'] = 'full';
    frame.stylesheet = 'section, footer { padding: 41px }';
    home.advance(ref.artifactId, head);
    const revision = home.revisions.get(ref.artifactId)!;
    const source = { ref, revision, frameId, rounds: 1 };
    const { layerIdAttribute: id, repoFrameAttribute, repoTextPrefix } = designRepoMarkup;
    const html = `<div ${repoFrameAttribute}=""><section ${id}="card" data-design-lock="full" style="font-size:20px"><!--${repoTextPrefix}"copy"-->Original</section><footer ${id}="new-footer">New help</footer></div>`;
    const { draft } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source, best: { ref, revision, scene: head }, draft: { title: 'Reviewed', html, hypothesis: 'Clearer.' },
    }) as { draft: typeof head };
    await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source, bestRef: ref, bestRevision: revision, draft, title: 'Reviewed',
        decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Clearer.', notes: [] } },
    });
    const check = () => inlineDesignCascade(home.rows.get(ref.artifactId)!.frames[frameId]!);
    expect(check().get('card')).toMatchObject({ padding: '41px' });
    expect(check().get('new-footer')).toEqual({});
    const edit = (nodeId: string, value: string | null) => ({
        op: 'set_attributes', nodeId, attributes: { 'data-design-lock': value },
    });
    const direct = (nodeId: string, value: string | null) => home.invoke(DESIGN_ACTION_IDS.edit, {
        ref, expectedRevision: home.revisions.get(ref.artifactId)!, frameId,
        expectedFrameRevision: home.rows.get(ref.artifactId)!.frames[frameId]!.frameRevision,
        mutationId: `lock-${nodeId}`, operations: [edit(nodeId, value)], allowLocked: true,
    });
    await direct('card', null);
    if (route === 'direct') await direct('new-footer', 'full');
    else {
        const baseRevision = home.revisions.get(ref.artifactId)!;
        const proposal = DesignProposalDiscussionReceiptSchema.parse(await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            target: { v: 1, ref, baseRevision, frameId, nodeId: 'new-footer',
                frameRevision: home.rows.get(ref.artifactId)!.frames[frameId]!.frameRevision },
            operations: [edit('new-footer', 'full')], localId: 'new-lock',
        }));
        if (!('firstMessage' in proposal)) throw new Error('Expected the new proposal');
        await home.decideProposal({ proposalRef: proposal.firstMessage.messageRef, decision: 'accept', expectedRevision: baseRevision });
    }
    expect(check().get('card')).toMatchObject({ padding: '41px' });
    expect(check().get('new-footer')).toEqual({});
});
