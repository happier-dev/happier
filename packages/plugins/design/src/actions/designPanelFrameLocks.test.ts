import { expect, it, onTestFinished } from 'vitest';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { inlineDesignCascade } from '../artifacts/designCode.js';
import { DesignProposalDiscussionReceiptSchema } from './designProposalContracts.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { designLockEdits } from '../ui/editor/designLayerCommands.js';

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

const mediaQuery = '@media (min-width: 600px)';
const containerQuery = '@container (min-width: 300px)';
const cssConditions = ['', mediaQuery, containerQuery, `nested ${mediaQuery}`, `nested ${containerQuery}`, 'selector'] as const;
function conditionalCss(condition: typeof cssConditions[number], rules: string) {
    if (condition.startsWith('nested ')) {
        const open = rules.indexOf('{');
        return `${rules.slice(0, open + 1)} ${condition.slice(7)} { ${rules.slice(open + 1, -1)} } }`;
    }
    if (condition === 'selector') return `.wrap { & ${rules} }`;
    return condition ? `${condition} { ${rules} }` : rules;
}

it.each(cssConditions)('refuses to promote an older winner that rolls back locked CSS (%s)', async condition => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    const original = work('Original copy');
    const originalFrame = original.frames[frameId]!;
    const card = originalFrame.layerTree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card element');
    card.attributes.class = 'brand';
    card.attributes['data-design-lock'] = 'full';
    if (condition === 'selector') {
        originalFrame.layerTree.nodes.wrap = {
            kind: 'element', namespace: 'html', tag: 'main', children: ['card'], attributes: { class: 'wrap' }, styles: {},
        };
        originalFrame.layerTree.roots = ['wrap'];
    }
    originalFrame.stylesheet = conditionalCss(condition, '.brand { padding: 41px; color: red }');
    home.rows.set(ref.artifactId, original);
    const editLock = (lock: 'full' | null) => home.invoke(DESIGN_ACTION_IDS.edit, {
        ref, expectedRevision: home.revisions.get(ref.artifactId)!, frameId,
        expectedFrameRevision: home.rows.get(ref.artifactId)!.frames[frameId]!.frameRevision,
        mutationId: lock === null ? 'unlock-card' : 'lock-card',
        operations: designLockEdits(['card'], lock), ...(lock === null ? { allowLocked: true } : {}),
    });
    await editLock(null);
    const { frameRevision: _frameRevision, ...unlockedFrame } = home.rows.get(ref.artifactId)!.frames[frameId]!;
    await home.invoke(DESIGN_ACTION_IDS.frame, {
        ref, expectedRevision: home.revisions.get(ref.artifactId)!, title: 'Main',
        frame: { ...unlockedFrame, stylesheet: conditionalCss(condition, '.brand { padding: 77px; color: red }') },
    });
    await editLock('full');

    const headRevision = home.revisions.get(ref.artifactId)!;
    expect(headRevision.bodyVersion).toBe(4);
    const source = { ref, revision, frameId, rounds: 2 };
    const { work: seed } = await home.invoke(DESIGN_ACTION_IDS.read, {
        ref, revision, renderTarget: { frameId },
    }) as { work: typeof original };
    const selected = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed }) as {
        best: { ref: typeof ref; revision: typeof revision; scene: typeof original }; saveRevision: typeof revision;
    };
    expect(selected).toMatchObject({ best: { ref, revision }, saveRevision: headRevision });
    const { layerIdAttribute: id, repoFrameAttribute, repoTextPrefix } = designRepoMarkup;
    const cardHtml = `<section ${id}="card" class="brand" data-design-lock="full" style="font-size:20px"><!--${repoTextPrefix}"copy"-->Original copy</section>`;
    const draftContent = condition === 'selector' ? `<main ${id}="wrap" class="wrap">${cardHtml}</main>` : cardHtml;
    const { draft } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source, best: selected.best,
        draft: { title: 'Reviewed', hypothesis: 'Add help beside the header.',
            html: `<div ${repoFrameAttribute}="">${draftContent}<footer>New help</footer></div>` },
    }) as { draft: typeof original };
    const saving = home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source, bestRef: selected.best.ref, bestRevision: selected.best.revision, saveRevision: selected.saveRevision,
        draft, title: 'Reviewed', decision: { consumedImageCount: 0,
            value: { decision: 'continue', better: true, reason: 'Easier to scan.', notes: [] } },
    });
    await expect.soft(saving).rejects.toMatchObject({ code: 'design_layer_locked', details: { nodeId: 'card' } });

    const currentRevision = home.revisions.get(ref.artifactId)!;
    const { work: current } = await home.invoke(DESIGN_ACTION_IDS.read, {
        ref, revision: currentRevision, renderTarget: { frameId },
    }) as { work: typeof original };
    const { best } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source: { ...source, revision: currentRevision }, seed: current,
    }) as typeof selected;
    const currentFrame = best.scene.frames[frameId]!;
    expect.soft(currentFrame.stylesheet).toContain('77px');
    expect.soft(inlineDesignCascade(currentFrame).get('card')?.padding).toBe(condition && condition !== 'selector' ? undefined : '77px');
    expect(currentRevision).toEqual(headRevision);
});

it.each([
    ['replacement', ''],
    ['replacement', '@media (min-width: 600px)'],
    ['stylesheet edit', ''],
    ['stylesheet edit', containerQuery],
    ['replacement', `nested ${mediaQuery}`],
    ['stylesheet edit', `nested ${containerQuery}`],
    ['replacement', 'selector'],
    ['stylesheet edit', 'selector'],
] as const)('protects locked authored CSS during a %s (%s)', async (route, condition) => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref } = pinned('destination');
    const original = work('Original copy');
    const { frameRevision: _frameRevision, ...frame } = original.frames[frameId]!;
    const card = frame.layerTree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card element');
    card.attributes = { class: 'brand', 'data-design-lock': 'content' };
    if (condition === 'selector') {
        frame.layerTree.nodes.wrap = {
            kind: 'element', namespace: 'html', tag: 'main', children: ['card'], attributes: { class: 'wrap' }, styles: {},
        };
        frame.layerTree.roots = ['wrap'];
        original.frames[frameId]!.layerTree.roots = frame.layerTree.roots;
    }
    frame.layerTree.roots.push('footer');
    frame.layerTree.nodes.footer = { kind: 'element', namespace: 'html', tag: 'footer', children: [], attributes: {}, styles: {} };
    original.frames[frameId]!.stylesheet = conditionalCss(condition, '.brand { padding: 77px; color: var(--sc-brand) }') + ' footer { color: red }';
    original.themeModes = [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-brand': '#141a17' } }];
    home.rows.set(ref.artifactId, original);

    const put = (stylesheet: string) => {
        const expectedRevision = home.revisions.get(ref.artifactId)!;
        if (route === 'replacement') return home.invoke(DESIGN_ACTION_IDS.frame, {
            ref, expectedRevision, title: 'Main', frame: { ...frame, stylesheet },
        });
        return home.invoke(DESIGN_ACTION_IDS.edit, {
            ref, expectedRevision, frameId, expectedFrameRevision: home.rows.get(ref.artifactId)!.frames[frameId]!.frameRevision,
            mutationId: `stylesheet-${expectedRevision.bodyVersion}`, operations: [{ op: 'set_stylesheet', stylesheet }],
        });
    };
    const rescope = conditionalCss(condition, 'section.brand { padding: 77px; color: var(--sc-brand) }') + ' footer { color: blue }';
    await put(rescope);
    const tokens = { '--sc-brand': '#ffaa00' };
    await home.invoke(DESIGN_ACTION_IDS.setTokens, {
        ref, expectedRevision: home.revisions.get(ref.artifactId)!, modeId: 'light', tokens,
    });
    const current = home.rows.get(ref.artifactId)!;
    expect(current.themeModes[0]!.tokens).toEqual(tokens);
    const styles = inlineDesignCascade(current.frames[frameId]!);
    if (condition && condition !== 'selector') expect(styles.get('card')).toEqual({ 'font-size': '20px' });
    else expect(styles.get('card')).toMatchObject({ padding: '77px', color: 'var(--sc-brand)' });
    expect(styles.get('footer')).toMatchObject({ color: 'blue' });

    const headRevision = home.revisions.get(ref.artifactId)!;
    await expect(put(rescope.replace('77px', '41px')))
        .rejects.toMatchObject({ code: 'design_layer_locked', details: { nodeId: 'card' } });
    expect(home.revisions.get(ref.artifactId)).toEqual(headRevision);
});

it.each(['Keep improving', 'layer edit'] as const)('protects a locked card when %s changes only an unlocked ancestor class', async route => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    const original = work('Original copy');
    const frame = original.frames[frameId]!;
    const card = frame.layerTree.nodes.card!;
    if (card.kind !== 'element') throw new Error('Expected the card element');
    card.attributes = { class: 'brand', 'data-design-lock': 'full' };
    frame.layerTree.nodes.wrap = {
        kind: 'element', namespace: 'html', tag: 'main', children: ['card'], attributes: { class: 'wrap' }, styles: {},
    };
    frame.layerTree.roots = ['wrap'];
    frame.stylesheet = '.wrap .brand { padding: 77px; color: red }';
    home.rows.set(ref.artifactId, original);
    const { layerIdAttribute: id, repoFrameAttribute, repoTextPrefix } = designRepoMarkup;
    const source = { ref, revision, frameId, rounds: 2 };
    const prepare = async (scene: typeof original, bestRevision: typeof revision, ancestorClass: string) => {
        const { draft } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
            source, best: { ref, revision: bestRevision, scene }, draft: {
                title: 'Reviewed', hypothesis: 'Add help beside the header.',
                html: `<div ${repoFrameAttribute}=""><main ${id}="wrap" class="${ancestorClass}"><section ${id}="card" class="brand" data-design-lock="full" style="font-size:20px"><!--${repoTextPrefix}"copy"-->Original copy</section></main><footer ${id}="help">New help</footer></div>`,
            },
        }) as { draft: typeof original };
        return draft;
    };
    const save = (bestRevision: typeof revision, draft: typeof original) => home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source, bestRef: ref, bestRevision, saveRevision: bestRevision, draft, title: 'Reviewed',
        decision: { consumedImageCount: 0, value: { decision: 'continue', better: true, reason: 'Easier to scan.', notes: [] } },
    });
    await save(revision, await prepare(original, revision, 'wrap'));
    const headRevision = home.revisions.get(ref.artifactId)!;
    const head = home.rows.get(ref.artifactId)!;
    const headFrame = head.frames[frameId]!;
    expect(headFrame.layerTree.nodes.help).toBeDefined();
    expect(inlineDesignCascade(headFrame).get('card')).toMatchObject({ padding: '77px' });

    const editClass = (nodeId: string, value: string) => home.invoke(DESIGN_ACTION_IDS.edit, {
        ref, expectedRevision: headRevision, frameId, expectedFrameRevision: headFrame.frameRevision,
        mutationId: `class-${nodeId}`, operations: [{ op: 'set_attributes', nodeId, attributes: { class: value } }],
    });
    let mutation;
    if (route === 'Keep improving') {
        const draft = await prepare(head, headRevision, 'other');
        expect(draft.frames[frameId]!.stylesheet).toEqual(headFrame.stylesheet);
        mutation = save(headRevision, draft);
    } else {
        mutation = editClass('wrap', 'other');
    }
    await expect(mutation).rejects.toMatchObject({ code: 'design_layer_locked', details: { nodeId: 'card' } });
    expect(home.revisions.get(ref.artifactId)).toEqual(headRevision);
    expect(home.rows.get(ref.artifactId)).toEqual(head);
});
