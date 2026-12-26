import { expect, it, onTestFinished } from 'vitest';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';

it.each(['remove', 'change-copy', 'change-style', 'keep', 'edit-content'] as const)(
    'checks the current Work lock when Keep improving would %s', async change => {
        const home = await createDesignMixFixture();
        onTestFinished(home.dispose);
        const source = pinned('destination');
        const selection = { ref: source.ref, revision: source.revision, frameId, rounds: 1 };
        const head = work('Original copy', source);
        const layer = head.frames[frameId]!.layerTree.nodes.card!;
        if (layer.kind !== 'element') throw new Error('Expected the header element');
        layer.attributes['data-design-lock'] = change === 'edit-content' || change === 'change-style' ? 'content' : 'full';
        home.advance(source.ref.artifactId, head);
        const saveRevision = home.revisions.get(source.ref.artifactId)!;
        const id = designRepoMarkup.layerIdAttribute;
        const copyId = '<!--' + designRepoMarkup.repoTextPrefix + '"copy"-->';
        const html = change === 'remove' ? '<article>Wholly replaced</article>'
            : `<section ${id}="card" data-design-lock="${layer.attributes['data-design-lock']}" style="font-size:${change === 'change-style' ? '24px' : '20px'}">${copyId}${change === 'change-copy' || change === 'edit-content' ? 'Shorter copy' : 'Original copy'}</section><footer>Added help</footer>`;
        const best = { ref: source.ref, revision: source.revision, scene: work('Original copy', source) };
        const prepared = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
            source: selection, best, draft: { html: `<div ${designRepoMarkup.repoFrameAttribute}="">${html}</div>`, title: 'Reviewed layout', hypothesis: 'Add help beside the header.' },
        }) as { draft: ReturnType<typeof work> };
        const saved = home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
            source: selection, bestRef: best.ref, bestRevision: best.revision, saveRevision, draft: prepared.draft, title: 'Reviewed layout',
            decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Easier to scan.', notes: [] } },
        });
        if (change === 'keep' || change === 'edit-content') {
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
