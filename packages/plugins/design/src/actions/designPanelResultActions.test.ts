import { expect, it, onTestFinished } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designPanelResultActions } from './designPanelResultActions.js';

it('opens each distinct same-Home judge candidate in one read wave and preserves candidate order', async () => {
    const work = createPricingWork();
    const frameId = Object.keys(work.frames)[0]!;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const candidate = (artifactId: string, serverId = 'home') => ({
        variant: { artifactId, serverId, revision }, frameIds: [frameId],
    });
    const variants = [candidate('first'), candidate('second'), candidate('first'), candidate('foreign', 'other'), candidate('missing')]
        .map((variant, index) => ({ index, status: 'completed', results: { variant } }));
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const reads: string[] = [];
    const signal = new AbortController().signal;
    const context = {
        accountScope: { serverId: 'home', accountId: 'requester' }, signal,
        services: { actions: { async execute(id: string, input: unknown) {
            expect(id).toBe('artifact.get');
            const opened = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
            expect(opened.revision).toEqual(revision);
            reads.push(opened.artifactId);
            if (opened.artifactId === 'first') await held;
            if (opened.artifactId === 'missing') throw new PluginError({ code: 'artifact_not_found' });
            return { artifact: { artifactId: opened.artifactId, revision, header: { kind: work.kind }, body: JSON.stringify(work) } };
        } } },
    } as unknown as PluginAccountActionContext;
    const pending = designPanelResultActions[DESIGN_ACTION_IDS.panelJudgeCandidates].run({ variants }, context);
    const startedWhileFirstWasHeld = [...reads];
    release();
    expect(await pending).toMatchObject({ judgeCandidates: [candidate('first'), candidate('second'), candidate('first')] });
    expect(reads).toEqual(['first', 'second', 'missing']);
    expect(startedWhileFirstWasHeld).toEqual(reads);
});

it.each([
    { base: false, draft: false, basis: 'structure' },
    { base: true, draft: false, basis: 'best-rendered' },
    { base: false, draft: true, basis: 'draft-rendered' },
    { base: true, draft: true, basis: 'rendered' },
])('labels the improvement review $basis with base=$base and draft=$draft captures', async ({ base, draft, basis }) => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    await expect(home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source: { ref, revision, frameId, rounds: 1 },
        bestRef: ref, bestRevision: revision, draft: work('Proposed copy'),
        title: 'Pricing',
        ...(base ? { bestImage: { ...ref, artifactId: 'base-capture', revision } } : {}),
        ...(draft ? { draftImage: { ...ref, artifactId: 'draft-capture', revision } } : {}),
        decision: { consumedImageCount: Number(base) + Number(draft),
            value: { decision: 'done', better: false, reason: 'Keep the earlier copy.', notes: [] } },
    })).resolves.toMatchObject({ basis });
});

it.each([false, true])('carries the judged picture only with its saved environment (new head changed: %s)', async changed => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref } = pinned('destination');
    const seed = work('Original', pinned('destination'));
    seed.frames[frameId]!.viewportId = 'mobile';
    seed.frames[frameId]!.modeId = 'dark';
    seed.viewports = [{ id: 'mobile', name: 'Mobile', width: 390, height: 844 }];
    seed.themeModes = [{ id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-background': '#141a17' } }];
    home.advance(ref.artifactId, seed);
    const revision = home.revisions.get(ref.artifactId)!;
    const source = { ref, revision, frameId, rounds: 2 };
    const head = structuredClone(seed);
    head.frames[frameId]!.frameRevision++;
    head.roots.push('other');
    head.nodes.other = { kind: 'frame', title: 'Unrelated', children: [] };
    head.frames.other = { ...structuredClone(head.frames[frameId]!), frameId: 'other' };
    if (changed) {
        head.viewports[0]!.width = 412;
        head.themeModes[0]!.tokens['--sc-background'] = '#ffaa00';
    }
    home.advance(ref.artifactId, head);
    const saveRevision = home.revisions.get(ref.artifactId)!;
    const best = { ref, revision, scene: seed };
    const { draft } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source, best, draft: { title: 'Reviewed', html: '<section style="background:var(--sc-background)">New copy</section>', hypothesis: 'Clearer.' },
    }) as { draft: typeof seed };
    const draftImage = { ...ref, artifactId: 'image-of-draft', revision };
    const pending = home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source, bestRef: ref, bestRevision: revision, saveRevision,
        bestImage: { ...draftImage, artifactId: 'image-of-best' },
        draft, title: 'Reviewed', draftImage,
        decision: { consumedImageCount: 2, value: { decision: 'continue', better: true, reason: 'Easier to scan.', notes: [] } },
    });
    if (changed) {
        await expect(pending).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(home.rows.get(ref.artifactId)).toEqual(head);
        return;
    }
    const saved = await pending as { best: { ref: typeof ref; revision: typeof revision; image: typeof draftImage } };
    const body = home.rows.get(ref.artifactId)!;
    expect(body.frames.other).toEqual(head.frames.other);
    expect(body.viewports).toEqual(draft.viewports);
    expect(body.themeModes).toEqual(draft.themeModes);
    expect(body.frames[frameId]!.layerTree).toEqual(draft.frames[frameId]!.layerTree);
    const reopened = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed, best: saved.best });
    expect(reopened).toMatchObject({ best: { image: draftImage, scene: {
        viewports: draft.viewports, themeModes: draft.themeModes, frames: { [frameId]: { layerTree: draft.frames[frameId]!.layerTree } },
    } } });
});
