import { expect, it, onTestFinished } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { saveDesignImprovementRound } from '../ui/designImproveResults.js';
import { DesignPanelImproveEvaluationSchema, projectDesignImprovementFacts } from '../workflows/designPanelResults.js';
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
            if (opened.artifactId === 'missing') throw new PluginError({ code: 'not_found' });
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

it.each([
    { manual: false, alreadyInstalled: false, dependency: 'font' },
    { manual: false, alreadyInstalled: true, dependency: 'font' },
    { manual: true, alreadyInstalled: false, dependency: 'font' },
    { manual: false, alreadyInstalled: false, dependency: 'picture' },
    { manual: true, alreadyInstalled: false, dependency: 'picture' },
    { manual: false, alreadyInstalled: false, dependency: 'alternate appearance font' },
    { manual: true, alreadyInstalled: false, dependency: 'alternate appearance font' },
])('reopens the chosen draft with its $dependency after Undo (manual=$manual, already installed=$alreadyInstalled)', async ({ manual, alreadyInstalled, dependency }) => {
    const picture = dependency === 'picture';
    const alternate = dependency === 'alternate appearance font';
    const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 1));
    const siblingFont = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 2));
    const spareFont = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 3));
    const unusedFont = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 4));
    const face = { assetId: font.assetId, family: 'Brand Face' };
    const siblingFace = { assetId: siblingFont.assetId, family: 'Sibling Face' };
    const spareFace = { assetId: spareFont.assetId, family: 'Brand Face', style: 'italic' };
    const unusedFace = { assetId: unusedFont.assetId, family: 'Unused Face' };
    const home = await createDesignMixFixture({
        pictures: [font, siblingFont, spareFont, unusedFont, image], fontFaces: [face, siblingFace, spareFace, unusedFace],
    });
    onTestFinished(home.dispose);
    const { ref } = pinned('destination');
    const before = home.rows.get(ref.artifactId)!;
    before.frames[frameId]!.viewportId = 'mobile';
    before.frames[frameId]!.modeId = 'dark';
    before.viewports = [{ id: 'mobile', name: 'Mobile', width: manual ? 412 : 390, height: 844 }];
    before.themeModes = [{ id: 'dark', name: 'Dark', kind: 'dark', tokens: {
        '--sc-font': alternate ? 'Arial' : '"Brand Face"', '--sc-background': manual ? '#ffaa00' : '#141a17',
    } }];
    if (alternate) before.themeModes.push({ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-font': '"Brand Face"' } });
    before.assets = [siblingFont.assetId, spareFont.assetId, ...(alreadyInstalled ? [font.assetId] : [])];
    before.roots.push('other');
    before.nodes.other = { kind: 'frame', title: 'Unrelated', children: [] };
    before.frames.other = { ...structuredClone(before.frames[frameId]!), frameId: 'other', styles: { 'font-family': 'Sibling Face' } };
    const beforeRevision = home.revisions.get(ref.artifactId)!;
    const seed = structuredClone(before);
    seed.viewports[0]!.width = 390;
    seed.themeModes[0]!.tokens['--sc-background'] = '#141a17';
    seed.assets = [font.assetId, unusedFont.assetId, ...(picture ? [image.assetId] : [])];
    if (picture) seed.frames[frameId]!.layerTree = importDesignHtml(
        `<section>Old copy<img data-design-asset-id="${image.assetId}" alt="Team"></section>`,
        { repo: { issue: () => undefined } },
    );
    home.advance(ref.artifactId, seed);
    const seedRevision = home.revisions.get(ref.artifactId)!;
    await home.invoke(DESIGN_ACTION_IDS.restore, { ref, expectedRevision: seedRevision, bodyVersion: beforeRevision.bodyVersion });

    const source = { ref, revision: seedRevision, frameId, rounds: 2 };
    const { best, saveRevision } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed }) as {
        best: { ref: typeof ref; revision: typeof seedRevision; scene: typeof seed };
        saveRevision: typeof seedRevision;
    };
    const html = picture ? `<section>New copy<img data-design-asset-id="${image.assetId}" alt="Team"></section>`
        : '<section style="font-family:var(--sc-font)">New copy</section>';
    const { draft } = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, {
        source, best, draft: { title: 'Reviewed', html, hypothesis: 'Clearer.' },
    }) as { draft: typeof seed };
    const draftImage = { ...ref, artifactId: 'image-of-draft', revision: seedRevision };
    const { best: evaluated, ...review } = DesignPanelImproveEvaluationSchema.parse(await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source, bestRef: best.ref, bestRevision: best.revision, saveRevision, draft, title: 'Reviewed', draftImage,
        decision: { consumedImageCount: 1, value: { decision: 'continue', better: !manual, reason: 'Easier to scan.', notes: [] } },
    }));
    let chosen = evaluated;
    if (manual) {
        expect(home.revisions.get(ref.artifactId)).toEqual(saveRevision);
        const rounds = projectDesignImprovementFacts(seedRevision, [
            { kind: 'draft', round: 1, draft }, { kind: 'evaluated', round: 1, best: evaluated, review },
        ]);
        const rejected = rounds.rounds.find(({ round }) => round === 1);
        if (rejected?.status !== 'rejected') throw new Error('Expected the projected rejected draft');
        const revision = await saveDesignImprovementRound(home.invoke, source, rejected, rounds.saveRevision, 'Reviewed', new AbortController().signal);
        chosen = { ref, revision };
    }

    const { bytes } = home.storedBodyAt(ref.artifactId, chosen.revision);
    const reopened = decodeDesignPackageV1(bytes!);
    expect(reopened.fontFaces).toHaveLength(picture ? 2 : 3);
    expect(reopened.fontFaces).toEqual(expect.arrayContaining([siblingFace, spareFace, ...(picture ? [] : [face])]));
    if (picture) expect(reopened.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    else expect(reopened.assets.get(font.assetId)?.bytes).toEqual(font.bytes);
    expect(reopened.assets.get(siblingFont.assetId)?.bytes).toEqual(siblingFont.bytes);
    expect(reopened.assets.get(spareFont.assetId)?.bytes).toEqual(spareFont.bytes);
    expect(reopened.assets.has(unusedFont.assetId)).toBe(false);
    const savedWork = home.rows.get(ref.artifactId)!;
    expect(savedWork.frames.other!.layerTree).toEqual(before.frames.other!.layerTree);
    const next = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed, best: chosen });
    expect(next).toMatchObject({ best: {
        ...(manual ? {} : { image: draftImage }),
        scene: { viewports: before.viewports, themeModes: before.themeModes, frames: {
            [frameId]: { layerTree: draft.frames[frameId]!.layerTree },
        } },
    } });
});
